import { randomUUID } from 'node:crypto';
import { prepareDelivery } from './providers.js';
import { HubError, type Config, type Message, type Task } from './types.js';

type Rule = Config['routes'][number];

function resolveRoutes(config: Config, source: string, message: Message) {
  const targets = new Map<string, Rule[]>();
  let record = false;
  const rules = config.routes.map(rule => {
    const match = rule.match;
    const checks: Record<string, boolean> = {};
    if (match.source) checks.source = match.source === source;
    if (match.type) checks.type = match.type === message.type;
    if (match.severity) checks.severity = match.severity === message.severity;
    if (match.tags_all) checks.tags_all = match.tags_all.every(tag => message.tags.includes(tag));
    if (match.metadata) checks.metadata = Object.entries(match.metadata).every(([key, value]) => message.metadata[key] === value);
    const matched = Object.values(checks).every(Boolean);
    if (matched && rule.record_only) record = true;
    if (matched && !rule.record_only) {
      for (const id of new Set(rule.send_to)) {
        if (!config.sources[source].allowed_destinations.includes(id)) continue;
        const contributors = targets.get(id) ?? [];
        contributors.push(rule);
        targets.set(id, contributors);
      }
    }
    return { id: rule.id, matched, checks, ...(rule.record_only ? { record_only: true } : {}) };
  });
  let error: HubError | undefined;
  if (!targets.size && !record) error = new HubError('no_route', 422);
  if (targets.size > 32) error = new HubError('unsupported_content', 422, { reason: 'more_than_32_destinations' });
  return { rules, targets, error, recordOnly: record && targets.size === 0 };
}

export function prepareRoutes(config: Config, source: string, message: Message, messageId: string): Task[] | 'record_only' {
  const { targets, error, recordOnly } = resolveRoutes(config, source, message);
  if (error) throw error;
  if (recordOnly) return 'record_only';
  return [...targets].map(([destination, [first]]) => {
    // Allocate stable IDs before rendering so retries reuse the original payload.
    const id = 'del_' + randomUUID();
    return { id, ...prepareDelivery(config, destination, message, messageId, id, first.presentation ?? {}) };
  });
}

export function explainRoutes(config: Config, source: string, message: Message) {
  if (!Object.hasOwn(config.sources, source)) throw new HubError('unknown_source');
  if (message.expires_in_seconds > config.sources[source].max_expires_in_seconds) throw new HubError('invalid_message');
  const plan = resolveRoutes(config, source, message);
  let error = plan.error;
  const destinations = [...plan.targets].map(([destination, rules]) => {
    const first = rules[0];
    const warnings: string[] = [];
    const summary = {
      destination, provider: config.destinations[destination].provider,
      rules: rules.map(rule => rule.id), presentation_rule: first.id, warnings,
    };
    if (plan.error) return summary;
    try {
      const placeholder = '00000000-0000-4000-8000-000000000000';
      prepareDelivery(config, destination, message, `msg_${placeholder}`, `del_${placeholder}`, first.presentation ?? {}, warnings);
      return summary;
    } catch (failure) {
      if (!(failure instanceof HubError)) throw failure;
      error ??= failure;
      return { ...summary, reason: failure.details.reason ?? failure.code };
    }
  });
  return {
    source, status: error ? 'rejected' : 'matched', record_only: plan.recordOnly, rules: plan.rules, destinations,
    ...(error ? { error: { code: error.code, reason: plan.error?.details.reason } } : {}),
  };
}
