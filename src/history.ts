import type Database from 'better-sqlite3';
import { isTimestamp } from './message.js';
import { HubError } from './types.js';

const deliveryStates = ['pending', 'sending', 'retrying', 'accepted', 'failed', 'expired'];
const messageStates = [...deliveryStates, 'partial'];

export function messageStatus(rows: { status: string }[]) {
  const states = new Set(rows.map(row => row.status));
  if (states.has('retrying')) return 'retrying';
  if (states.has('sending')) return 'sending';
  if (states.has('pending')) return 'pending';
  if (states.has('accepted')) return states.size === 1 ? 'accepted' : 'partial';
  return states.has('failed') ? 'failed' : 'expired';
}

interface ListOptions {
  source?: string;
  type?: string;
  status?: string;
  destination?: string;
  'delivery-status'?: string;
  since?: string;
  until?: string;
  limit?: string;
}

function timeBound(value: string, now: number) {
  if (isTimestamp(value)) return Date.parse(value);
  const duration = /^([1-9]\d*)([smhd])$/.exec(value);
  if (!duration) throw new HubError('invalid_list_arguments');
  const units: Record<string, number> = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  const time = now - Number(duration[1]) * units[duration[2]];
  if (!Number.isSafeInteger(time)) throw new HubError('invalid_list_arguments');
  return time;
}

export function listMessages(db: Database.Database, options: ListOptions) {
  const { source, type, status, destination, 'delivery-status': deliveryStatus, limit = '20' } = options;
  const now = Date.now();
  const since = options.since === undefined ? undefined : timeBound(options.since, now);
  const until = options.until === undefined ? undefined : timeBound(options.until, now);
  if (!/^[1-9]\d*$/.test(limit) || Number(limit) > 500 ||
      (since !== undefined && until !== undefined && since >= until) ||
      (status !== undefined && !messageStates.includes(status)) ||
      (deliveryStatus !== undefined && !deliveryStates.includes(deliveryStatus))) {
    throw new HubError('invalid_list_arguments');
  }

  const filters: string[] = [];
  const params: (string | number)[] = [];
  function filter(expression: string, value: string | number | undefined) {
    if (value !== undefined) {
      filters.push(expression);
      params.push(value);
    }
  }
  filter('source_id = ?', source);
  filter("json_extract(canonical_json, '$.type') = ?", type);
  filter('created_at >= ?', since);
  filter('created_at < ?', until);
  if (destination !== undefined || deliveryStatus !== undefined) {
    const conditions = ['message_id = messages.id'];
    if (destination !== undefined) { conditions.push('destination_id = ?'); params.push(destination); }
    if (deliveryStatus !== undefined) { conditions.push('status = ?'); params.push(deliveryStatus); }
    filters.push(`EXISTS (SELECT 1 FROM deliveries WHERE ${conditions.join(' AND ')})`);
  }
  // Aggregated state needs every target, including those outside the delivery filter.
  if (!status) params.push(Number(limit));
  const query = db.prepare<unknown[], { id: string; source: string; type: string; created_at: number }>(`
    SELECT id, source_id AS source, json_extract(canonical_json, '$.type') AS type, created_at
    FROM messages ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC ${status ? '' : 'LIMIT ?'}
  `);
  const targets = db.prepare<[string], { destination: string; status: string; last_error_code: string | null }>(`
    SELECT destination_id AS destination, status, last_error_code
    FROM deliveries WHERE message_id = ? ORDER BY destination_id
  `);
  const messages = [];
  for (const row of query.iterate(...params)) {
    const rows = targets.all(row.id);
    const state = messageStatus(rows);
    if (status && status !== state) continue;
    const deliveries = rows.map(({ destination, status, last_error_code }) =>
      ({ destination, status, ...(last_error_code ? { last_error_code } : {}) }));
    messages.push({ ...row, created_at: new Date(row.created_at).toISOString(), status: state, deliveries });
    if (messages.length === Number(limit)) break;
  }
  return { messages };
}
