import { readFileSync } from 'node:fs';
import { HubError } from './types.js';
import type { Config, Json, Mapping, Message, Prepared, SendResult, Task, Condition } from './types.js';
import { fingerprint, validateSchema } from './config.js';
import { sha256, stable } from './message.js';
import { groupRobotSignature, isGroupRobot, parseGroupRobotCredentials, prepareGroupRobotMessage } from './group-robot.js';

function fieldWarnings(destination: Config['destinations'][string], custom: Config['providers'][string] | undefined,
    message: Message, presentation: Record<string, Json>, warnings: string[]) {
  const webhook = destination.provider === 'webhook';
  const fields = new Set(custom
    ? [...Object.values(custom.request.body), ...Object.values(custom.request.headers ?? {})].map(mapping => mapping.field)
    : ['message.title', 'message.body', 'message.url']);
  if (destination.provider === 'bark') {
    fields.add('message.subtitle');
    fields.add('presentation.group');
  }
  if (!webhook) {
    for (const key of ['title', 'body', 'subtitle', 'subject', 'url', 'occurred_at', 'correlation_id'] as const) {
      if (message[key] !== undefined && !fields.has(`message.${key}`)) warnings.push(`ignored_${key}`);
    }
    if (message.tags.length && !fields.has('message.tags')) warnings.push('ignored_tags');
    if (message.format === 'markdown' && fields.has('message.body') && !fields.has('message.format')) warnings.push('markdown_passthrough');
  }
  if (presentation.group && !fields.has('presentation.group')) warnings.push('ignored_group');
  for (const key of ['metadata', 'extensions'] as const) {
    const allowed = key === 'metadata' ? destination.options.export?.metadata_keys : destination.options.export?.extension_namespaces;
    if (Object.keys(message[key]).some(name => webhook ? !allowed?.includes(name) : !fields.has(`message.${key}.${name}`))) {
      warnings.push(`filtered_${key}`);
    }
  }
}

export function prepareDelivery(config: Config, destinationId: string, message: Message, messageId: string, deliveryId: string, presentation: Record<string, Json>, warnings?: string[]): Prepared {
  const d = config.destinations[destinationId];
  const custom = config.providers[d.provider];
  if (warnings) fieldWarnings(d, custom, message, presentation, warnings);
  const transport: Record<string, any> = { options: structuredClone(d.options), timeout_ms: config.delivery.request_timeout_seconds * 1000 };
  let prepared: Record<string, any>;
  if (custom) {
    transport.definition = structuredClone(custom);
    const exported: Record<string, any> = { ...message, metadata: {}, extensions: {} };
    for (const key of custom.export?.metadata_keys ?? []) if (Object.hasOwn(message.metadata, key)) exported.metadata[key] = message.metadata[key];
    for (const key of custom.export?.extension_namespaces ?? []) if (Object.hasOwn(message.extensions, key)) exported.extensions[key] = message.extensions[key];
    const values: Record<string, any> = { message_id: messageId, delivery_id: deliveryId, 'presentation.group': presentation.group };
    // Bind only referenced fields: private content never enters a configured provider's task snapshot.
    const maps = [...Object.values(custom.request.body), ...Object.values(custom.request.headers ?? {})];
    for (const m of maps) if (m.field?.startsWith('message.')) {
      const field = m.field.slice(8);
      const value = field.startsWith('metadata.') ? exported.metadata[field.slice(9)] : field.startsWith('extensions.') ? exported.extensions[field.slice(11)] : exported[field];
      if (value !== undefined) values[m.field] = value;
    }
    prepared = { values };
    for (const m of maps) {
      if (m.secret) continue;
      const value = m.field ? values[m.field] : m.option ? d.options[m.option] : m.literal;
      if (value === undefined && !m.omit_if_missing) throw new HubError('unsupported_content', 422, { reason: 'missing_mapping_value' });
    }
  } else if (d.provider === 'bark') {
    prepared = { title: message.title, body: message.body, id: 'nh:' + sha256(deliveryId).slice(0, 48),
      isArchive: d.options.archive === false ? '0' : '1', level: d.options.level ?? 'active' };
    if (message.subtitle) prepared.subtitle = message.subtitle;
    if (message.url) prepared.url = message.url;
    if (presentation.group ?? d.options.group) prepared.group = presentation.group ?? d.options.group;
    if (d.options.ttl !== undefined) prepared.ttl = d.options.ttl;
  } else if (d.provider === 'serverchan') {
    // Server酱 limits title to 32 Unicode codepoints.
    prepared = { title: [...message.title].slice(0, 32).join(''), desp: message.body + (message.url ? `\n\n${message.url}` : ''), short: [...message.body].slice(0, 64).join(''), noip: '1', channel: d.options.channel ?? '9' };
    if (prepared.title !== message.title) warnings?.push('title_truncated_32_codepoints');
    if (prepared.short !== message.body) warnings?.push('summary_truncated_64_codepoints');
    if (Buffer.byteLength(prepared.desp) > 32768) throw new HubError('unsupported_content', 422, { reason: 'serverchan_desp_over_32768_bytes' });
  } else if (isGroupRobot(d.provider)) {
    prepared = prepareGroupRobotMessage(message);
  } else {
    // Both business metadata and extensions require an explicit outbound allowlist.
    const publicMessage = { ...message, metadata: {} as Record<string, Json>, extensions: {} as Record<string, Json> };
    for (const key of d.options.export?.metadata_keys ?? []) if (Object.hasOwn(message.metadata, key)) publicMessage.metadata[key] = message.metadata[key];
    for (const key of d.options.export?.extension_namespaces ?? []) if (Object.hasOwn(message.extensions, key)) publicMessage.extensions[key] = message.extensions[key];
    prepared = { message_id: messageId, delivery_id: deliveryId, message: publicMessage };
  }
  return { destination_id: destinationId, provider: d.provider, destination_fingerprint: sha256(fingerprint(d)), prepared, transport,
    retry_policy: { max_attempts: config.delivery.max_attempts, retry_delays_seconds: [...config.delivery.retry_delays_seconds] } };
}
function at(obj: any, path: string[]) { for (const key of path) { if (obj === null || typeof obj !== 'object' || !Object.hasOwn(obj, key)) return undefined; obj = obj[key]; } return obj; }
function matches(json: any, condition: Condition) { return stable(at(json, condition.path)) === stable(condition.value); }
function mapping(m: Mapping, task: Task, secrets: Record<string, any>) {
  if (Object.hasOwn(m, 'literal')) return m.literal;
  if (m.secret) return secrets[m.secret];
  if (m.option) return task.transport.options[m.option];
  return task.prepared.values[m.field!];
}
async function readBounded(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      signal.throwIfAborted(); const { done, value } = await reader.read(); if (done) break;
      length += value.length; if (length > 65536) { await reader.cancel(); throw new Error('response_too_large'); } chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { reader.releaseLock(); }
}
export async function sendDelivery(config: Config, task: Task, fetcher: typeof fetch = fetch): Promise<SendResult> {
  const destination = config.destinations[task.destination_id];
  if (!destination || ![sha256(fingerprint(destination)), sha256(JSON.stringify([destination.provider, destination.identity_version, destination.options]))].includes(task.destination_fingerprint)) return { kind: 'permanent_failure', code: 'destination_changed' };
  let url: string; let body: Record<string, any>; let encoding = 'json'; let method = 'POST'; const headers: Record<string, string> = {};
  try {
    let secretText = '';
    if (destination.credential_file) secretText = readFileSync(destination.credential_file, 'utf8').trim();
    if (task.transport.definition) {
      const definition = task.transport.definition;
      const secrets = destination.credential_file ? JSON.parse(secretText) : {};
      validateSchema(definition.credentials_schema, secrets);
      url = definition.request.url; encoding = definition.request.encoding; method = definition.request.method; body = {};
      for (const [k, m] of Object.entries(definition.request.body) as Array<[string, Mapping]>) {
        const v = mapping(m, task, secrets);
        if (v === undefined && m.omit_if_missing) continue;
        if (v === undefined) return { kind: 'permanent_failure', code: 'missing_mapping_value' };
        if (encoding === 'form' && v !== null && typeof v === 'object') return { kind: 'permanent_failure', code: 'non_scalar_form_value' };
        body[k] = v;
      }
      for (const [k, m] of Object.entries(definition.request.headers ?? {}) as Array<[string, Mapping]>) {
        const v = mapping(m, task, secrets); if (v === undefined && m.omit_if_missing) continue;
        if (v === undefined || typeof v === 'object' || /[\r\n]/.test(String(v))) return { kind: 'permanent_failure', code: 'invalid_header_value' };
        headers[k] = String(v);
      }
    } else if (task.provider === 'bark') {
      if (!/^[A-Za-z0-9_-]+$/.test(secretText)) return { kind: 'permanent_failure', code: 'invalid_credentials' };
      url = (task.transport.options.base_url ?? 'https://api.day.app').replace(/\/$/, '') + '/' + encodeURIComponent(secretText); body = task.prepared;
    } else if (task.provider === 'serverchan') {
      if (!/^[A-Za-z0-9_-]+$/.test(secretText)) return { kind: 'permanent_failure', code: 'invalid_credentials' };
      url = 'https://sctapi.ftqq.com/' + encodeURIComponent(secretText) + '.send'; body = task.prepared; encoding = 'form';
    } else if (isGroupRobot(task.provider)) {
      const { webhookUrl, signingSecret } = parseGroupRobotCredentials(secretText);
      url = webhookUrl;
      body = signingSecret ? { ...task.prepared, ...groupRobotSignature(signingSecret) } : task.prepared;
    } else { url = task.transport.options.url; body = task.prepared; }
  } catch { return { kind: 'permanent_failure', code: 'credential_unavailable' }; }
  headers['Content-Type'] = encoding === 'json' ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), task.transport.timeout_ms);
  try {
    const response = await fetcher(url!, { method, headers, body: encoding === 'json' ? JSON.stringify(body!) : new URLSearchParams(Object.entries(body!).map(([k,v]) => [k,String(v)])).toString(), signal: controller.signal, redirect: 'manual' });
    const httpStatus = response.status;
    const retryHeader = response.headers.get('retry-after');
    const retryMs = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) * 1000 : retryHeader ? Date.parse(retryHeader) - Date.now() : NaN;
    const retryAfter = Number.isFinite(retryMs) && retryMs >= 0 ? { retryAfterMs: Math.min(retryMs, 86400000) } : {};
    const text = await readBounded(response, controller.signal); let json: any;
    try { json = JSON.parse(text); } catch { /* Webhooks may acknowledge without JSON. */ }
    if (task.provider === 'bark' && typeof json?.message === 'string' && json.message.includes('InvalidCollapseId')) return { kind: 'permanent_failure', code: 'invalid_collapse_id', httpStatus };
    if (task.transport.definition) {
      const policy = task.transport.definition.response;
      for (const c of policy.permanent_errors ?? []) if (matches(json, c)) return { kind: 'permanent_failure', code: c.code ?? 'provider_rejected', httpStatus };
      for (const c of policy.retryable_errors ?? []) if (matches(json, c)) return { kind: 'retryable', code: c.code ?? 'provider_retryable', httpStatus, ...retryAfter };
      if (policy.accepted.http_status.includes(httpStatus) && (policy.accepted.json_equals ?? []).every((c: Condition) => matches(json, c))) {
        const id = policy.provider_message_id_path ? at(json, policy.provider_message_id_path) : undefined;
        return { kind: 'accepted', ...(typeof id === 'string' || typeof id === 'number' ? { providerMessageId: String(id).slice(0, 256) } : {}), httpStatus };
      }
    } else if (response.ok) {
      if (task.provider === 'webhook' || (task.provider === 'bark' && json?.code === 200) || (task.provider === 'serverchan' && (json?.code === 0 && (json?.data?.errno === undefined || json.data.errno === 0)))) return { kind: 'accepted', httpStatus };
      if (task.provider === 'bark' && json?.code === 429) return { kind: 'retryable', code: 'provider_rate_limited', httpStatus, ...retryAfter };
      if (isGroupRobot(task.provider)) {
        const code = json?.code === undefined ? json?.StatusCode : json.code;
        if (code === 0) return { kind: 'accepted', httpStatus };
        if (code === 11232) return { kind: 'retryable', code: 'provider_rate_limited', httpStatus, ...retryAfter };
        if (code === 19021) return { kind: 'permanent_failure', code: 'invalid_credentials', httpStatus };
        if ([19022, 19024, 9499].includes(code)) return { kind: 'permanent_failure', code: 'provider_rejected', httpStatus };
      }
    }
    if (response.ok) return { kind: 'retryable', code: 'invalid_response', httpStatus };
    return { ...retryAfter, kind: httpStatus === 408 || httpStatus === 429 || httpStatus >= 500 ? 'retryable' : 'permanent_failure', code: httpStatus >= 300 && httpStatus < 400 ? 'redirect_rejected' : 'provider_rejected', httpStatus };
  } catch (error) {
    return { kind: 'retryable', code: controller.signal.aborted ? 'request_timeout' : error instanceof Error && error.message === 'response_too_large' ? 'response_too_large' : 'network_error' };
  } finally { clearTimeout(timeout); }
}
