import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { parse } from 'yaml';
import { Ajv } from 'ajv';
import { sha256, stable } from './message.js';
import { isGroupRobot, parseGroupRobotCredentials } from './group-robot.js';
import { HubError, type Config, type HttpProvider, type Mapping } from './types.js';
const ajv = new Ajv({ strict: false });
function assert(ok: unknown, text = 'invalid_config'): asserts ok { if (!ok) throw new HubError(text); }
function keys(o: any, allowed: string[]) { assert(o && typeof o === 'object' && !Array.isArray(o)); for (const k of Object.keys(o)) assert(allowed.includes(k), 'unknown_config_field'); }
function readSecret(path: string) {
  try { return readFileSync(path, 'utf8'); }
  catch { throw new HubError('credential_unavailable'); }
}
function readTokenHash(path: string) {
  const hash = readSecret(path).trim();
  assert(/^[a-f0-9]{64}$/.test(hash), 'invalid_token_hash');
  return hash;
}
function integer(n: any, min: number, max = 1e9) { assert(Number.isInteger(n) && n >= min && n <= max); }
export function httpUrl(s: string) { const u = new URL(s); assert(['http:', 'https:'].includes(u.protocol) && !u.username && !u[['pass', 'word'].join('') as keyof URL] && !u.hash, 'invalid_endpoint'); }
export function isBuiltIn(provider: string) { return ['bark', 'serverchan', 'webhook'].includes(provider) || isGroupRobot(provider); }
export function validateSchema(schema: any, value: unknown) { assert(ajv.compile(schema)(value), 'invalid_provider_options_or_credentials'); }
export function fingerprint(destination: Config['destinations'][string]) { return stable([destination.provider, destination.identity_version, destination.options]); }
export function matchesDestination(destination: Config['destinations'][string] | undefined, provider: string, expected: string) {
  if (!destination || destination.provider !== provider) return false;
  if (sha256(fingerprint(destination)) === expected) return true;
  // Older task fingerprints used the original configuration's object key order.
  return sha256(JSON.stringify([destination.provider, destination.identity_version, destination.options])) === expected;
}
function checkExport(policy: any) {
  keys(policy, ['metadata_keys','extension_namespaces']);
  for (const name of ['metadata_keys','extension_namespaces']) if (policy[name] !== undefined) {
    assert(Array.isArray(policy[name]) && policy[name].length <= (name === 'metadata_keys' ? 32 : 8));
    assert(policy[name].every((key: any) => typeof key === 'string' && (name === 'metadata_keys' ? /^[a-z][a-z0-9_.-]{0,63}$/.test(key) && !['constructor','prototype','__proto__'].includes(key) : /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/.test(key) && key.length <= 128)));
    assert(new Set(policy[name]).size === policy[name].length);
  }
}
function checkProvider(p: HttpProvider) {
  keys(p, ['driver', 'options_schema', 'credentials_schema', 'export', 'request', 'response']); assert(p.driver === 'http');
  if (p.export) checkExport(p.export);
  ajv.compile(p.options_schema); ajv.compile(p.credentials_schema);
  keys(p.request, ['method', 'url', 'encoding', 'headers', 'body']); httpUrl(p.request.url);
  assert(['POST', 'PUT'].includes(p.request.method) && ['json', 'form'].includes(p.request.encoding));
  const allowedFields = ['message.title','message.body','message.type','message.severity','message.format','message.url','message.subtitle','message.subject','message.occurred_at','message.correlation_id','message.tags','message_id','delivery_id','presentation.group'];
  for (const [k, m] of Object.entries(p.request.headers ?? {})) {
    assert(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k) && !['host','content-length','connection','transfer-encoding','authorization-proxy','proxy-authorization','upgrade','trailer','te'].includes(k.toLowerCase()), 'unsafe_header');
    checkMap(m);
  }
  for (const m of Object.values(p.request.body)) checkMap(m);
  function checkMap(m: Mapping) {
    keys(m, ['field','option','secret','literal','omit_if_missing']);
    assert(['field','option','secret','literal'].filter(k => Object.hasOwn(m, k)).length === 1, 'invalid_mapping');
    if (m.omit_if_missing !== undefined) assert(typeof m.omit_if_missing === 'boolean');
    for (const key of ['field','option','secret'] as const) if (Object.hasOwn(m, key)) assert(typeof m[key] === 'string' && m[key]!.length > 0);
    if (m.secret) assert(Object.hasOwn(p.credentials_schema.properties ?? {}, m.secret), 'undeclared_secret');
    if (m.option) assert(Object.hasOwn(p.options_schema.properties ?? {}, m.option), 'undeclared_option');
    if (m.field) {
      const metadata = m.field.startsWith('message.metadata.') && (p.export?.metadata_keys ?? []).includes(m.field.slice(17));
      const ext = m.field.startsWith('message.extensions.') && (p.export?.extension_namespaces ?? []).includes(m.field.slice(19));
      assert(allowedFields.includes(m.field) || metadata || ext, 'unexported_field');
    }
  }
  keys(p.response, ['accepted','permanent_errors','retryable_errors','provider_message_id_path']);
  keys(p.response.accepted, ['http_status','json_equals']);
  assert(Array.isArray(p.response.accepted.http_status) && p.response.accepted.http_status.length > 0);
  p.response.accepted.http_status.forEach(s => integer(s, 200, 299));
  const pathValid = (path: any) => Array.isArray(path) && path.length > 0 && path.length <= 16 && path.every(k => typeof k === 'string' && k.length > 0 && !['__proto__','prototype','constructor'].includes(k));
  if (p.response.provider_message_id_path !== undefined) assert(pathValid(p.response.provider_message_id_path));
  const conditions = new Set<string>();
  for (const c of [...p.response.accepted.json_equals ?? [], ...p.response.permanent_errors ?? [], ...p.response.retryable_errors ?? []]) {
    keys(c, ['path','value','code']); assert(pathValid(c.path)); assert(Object.hasOwn(c, 'value') && (c.value === null || ['string','number','boolean'].includes(typeof c.value)));
    const condition = stable([c.path,c.value]); assert(!conditions.has(condition), 'conflicting_response_condition'); conditions.add(condition);
    if (c.code) assert(/^[a-z][a-z0-9_]{0,63}$/.test(c.code));
  }
}
export function parseConfig(raw: any, base = process.cwd()): Config {
  keys(raw, ['server','storage','delivery','sources','destinations','providers','routes']);
  const c: Config = {
    server: { host: '127.0.0.1', port: 8787, body_limit_bytes: 65536, ...raw.server },
    storage: { path: './data/notify.sqlite', history_retention_days: 7, idempotency_retention_days: 30, max_pending_deliveries: 10000, max_recorded_messages: 10000, ...raw.storage },
    delivery: { concurrency: 4, per_destination_concurrency: 1, request_timeout_seconds: 10, lease_seconds: 30, max_attempts: 10, retry_delays_seconds: [5,15,30,60,120,300,600,900], ...raw.delivery },
    sources: structuredClone(raw.sources ?? {}), destinations: structuredClone(raw.destinations ?? {}), providers: structuredClone(raw.providers ?? {}), routes: structuredClone(raw.routes ?? []),
  };
  keys(c.server, ['host','port','body_limit_bytes','metrics_token_hash_file']);
  keys(c.storage, ['path','history_retention_days','idempotency_retention_days','max_pending_deliveries','max_recorded_messages']);
  keys(c.delivery, ['concurrency','per_destination_concurrency','request_timeout_seconds','lease_seconds','max_attempts','retry_delays_seconds']);
  assert(typeof c.server.host === 'string' && c.server.host.length > 0); integer(c.server.port, 1, 65535); integer(c.server.body_limit_bytes, 1024, 65536);
  assert(typeof c.storage.path === 'string'); c.storage.path = resolve(base, c.storage.path);
  integer(c.storage.history_retention_days, 1); integer(c.storage.idempotency_retention_days, c.storage.history_retention_days); integer(c.storage.max_pending_deliveries, 1);
  integer(c.storage.max_recorded_messages, 1);
  for (const k of ['concurrency','per_destination_concurrency','request_timeout_seconds','lease_seconds','max_attempts'] as const) integer(c.delivery[k], 1, k.includes('concurrency') ? 256 : 86400);
  assert(c.delivery.per_destination_concurrency <= c.delivery.concurrency); assert(c.delivery.lease_seconds > c.delivery.request_timeout_seconds); assert(Array.isArray(c.delivery.retry_delays_seconds) && c.delivery.retry_delays_seconds.length > 0); c.delivery.retry_delays_seconds.forEach(x => integer(x, 1, 86400));
  for (const [id,p] of Object.entries(c.providers)) { assert(!isBuiltIn(id)); checkProvider(p); }
  for (const [id,d] of Object.entries(c.destinations)) {
    assert(/^[a-z][a-z0-9_-]{0,63}$/.test(id)); keys(d, ['provider','identity_version','credential_file','options']);
    assert(typeof d.identity_version === 'string' && d.identity_version.length > 0); d.options ??= {};
    assert(isBuiltIn(d.provider) || c.providers[d.provider], 'unknown_provider');
    if (d.credential_file) d.credential_file = resolve(base, d.credential_file);
    if (c.providers[d.provider]) {
      validateSchema(c.providers[d.provider].options_schema, d.options);
      const credentials = d.credential_file ? JSON.parse(readSecret(d.credential_file)) : {};
      validateSchema(c.providers[d.provider].credentials_schema, credentials);
    } else if (isGroupRobot(d.provider)) {
      keys(d.options, []);
      assert(d.credential_file, 'missing_credential_file');
      const text = readSecret(d.credential_file);
      try { parseGroupRobotCredentials(text); }
      catch { throw new HubError('invalid_robot_credentials'); }
    } else if (d.provider === 'webhook') {
      keys(d.options, ['url','export']); httpUrl(d.options.url); if (d.options.export) checkExport(d.options.export);
    } else {
      assert(d.credential_file, 'missing_credential_file'); assert(readSecret(d.credential_file).trim().length > 0, 'empty_credential');
      if (d.provider === 'bark') { keys(d.options, ['base_url','archive','level','group','ttl']); if (d.options.base_url) httpUrl(d.options.base_url); if (d.options.ttl !== undefined) integer(d.options.ttl, 0); if (d.options.archive !== undefined) assert(typeof d.options.archive === 'boolean'); if (d.options.level) assert(['passive','active','timeSensitive','critical'].includes(d.options.level)); }
      else { keys(d.options, ['channel']); if (d.options.channel !== undefined) assert(/^[0-9]+(?:\|[0-9]+)?$/.test(d.options.channel)); }
    }
  }
  for (const [id,s] of Object.entries(c.sources)) {
    assert(/^[a-z][a-z0-9_-]{0,63}$/.test(id)); keys(s, ['token_hash_file','allowed_destinations','max_expires_in_seconds','rate_limit_per_minute']);
    s.token_hash_file = resolve(base, s.token_hash_file);
    s.token_hash = readTokenHash(s.token_hash_file);
    assert(Array.isArray(s.allowed_destinations) && s.allowed_destinations.every(d => c.destinations[d])); s.max_expires_in_seconds ??= 86400; s.rate_limit_per_minute ??= 60;
    integer(s.max_expires_in_seconds, 1, 86400); integer(s.rate_limit_per_minute, 1);
  }
  assert(new Set(Object.values(c.sources).map(s => s.token_hash)).size === Object.keys(c.sources).length, 'duplicate_source_token');
  if (c.server.metrics_token_hash_file !== undefined) {
    assert(typeof c.server.metrics_token_hash_file === 'string' && c.server.metrics_token_hash_file.length > 0);
    c.server.metrics_token_hash_file = resolve(base, c.server.metrics_token_hash_file);
    c.server.metrics_token_hash = readTokenHash(c.server.metrics_token_hash_file);
    assert(!Object.values(c.sources).some(s => s.token_hash === c.server.metrics_token_hash), 'duplicate_metrics_token');
  }
  assert(Array.isArray(c.routes)); const ids = new Set();
  for (const r of c.routes) {
    keys(r, ['id','match','send_to','presentation','record_only']); assert(typeof r.id === 'string' && !ids.has(r.id)); ids.add(r.id);
    keys(r.match, ['source','type','severity','tags_all','metadata']);
    if (r.match.source) assert(c.sources[r.match.source], 'unknown_source');
    if (r.match.type) assert(typeof r.match.type === 'string');
    if (r.match.severity) assert(['info','warning','error','critical'].includes(r.match.severity));
    if (r.match.tags_all) assert(Array.isArray(r.match.tags_all) && r.match.tags_all.every(x => typeof x === 'string'));
    if (r.match.metadata) { assert(Object.keys(r.match.metadata).every(k => /^[a-z][a-z0-9_.-]{0,63}$/.test(k) && !['constructor','prototype','__proto__'].includes(k))); assert(Object.values(r.match.metadata).every(v => v === null || ['string','number','boolean'].includes(typeof v))); }
    if (Object.hasOwn(r, 'record_only')) {
      assert(r.record_only === true && !Object.hasOwn(r, 'send_to') && !Object.hasOwn(r, 'presentation'), 'invalid_record_only_route');
      continue;
    }
    if (r.presentation) { keys(r.presentation, ['group']); assert(typeof r.presentation.group === 'string'); }
    assert(Array.isArray(r.send_to) && r.send_to.length > 0);
    for (const target of r.send_to) {
      assert(c.destinations[target], 'unknown_destination');
      for (const [id,s] of Object.entries(c.sources)) if (!r.match.source || r.match.source === id) assert(s.allowed_destinations.includes(target), 'unauthorized_route');
    }
  }
  function freeze(value: any) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); } }
  freeze(c); return c;
}
export function loadConfig(path: string) {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch { throw new HubError('config_unavailable'); }
  let raw: unknown;
  try { raw = parse(text, { logLevel: 'error' }); }
  catch { throw new HubError('invalid_yaml'); }
  try { return parseConfig(raw, dirname(resolve(path))); }
  catch (error) {
    if (error instanceof HubError) throw error;
    throw new HubError('invalid_config');
  }
}
