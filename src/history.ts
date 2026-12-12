import type Database from 'better-sqlite3';
import { isTimestamp } from './message.js';
import { HubError } from './types.js';

const deliveryStates = ['pending', 'sending', 'retrying', 'accepted', 'failed', 'expired'];
const messageStates = [...deliveryStates, 'partial', 'recorded'];

export function messageStatus(rows: { status: string }[], recorded: number) {
  if (recorded) return 'recorded';
  const states = new Set(rows.map(row => row.status));
  if (states.has('retrying')) return 'retrying';
  if (states.has('sending')) return 'sending';
  if (states.has('pending')) return 'pending';
  if (states.has('accepted')) return states.size === 1 ? 'accepted' : 'partial';
  return states.has('failed') ? 'failed' : 'expired';
}

// Local queries may run against a v1 file before the first upgraded server start.
function recordingColumn(db: Database.Database) {
  return db.pragma('user_version', { simple: true }) === 1 ? '0' : 'record_only';
}

export function queueStats(db: Database.Database, now: number) {
  // Use the due and lease indexes so scrapes do not scan retained terminal history.
  const queue = db.prepare(`
    SELECT count(*) FILTER (WHERE deadline_at > @now AND next_attempt_at <= @now) AS ready,
           count(*) FILTER (WHERE deadline_at > @now AND next_attempt_at > @now) AS scheduled,
           count(*) FILTER (WHERE deadline_at <= @now) AS past_deadline,
           min(created_at) FILTER (WHERE deadline_at > @now) AS oldest,
           min(next_attempt_at) FILTER (WHERE deadline_at > @now AND next_attempt_at <= @now) AS due,
           (SELECT count(*) FROM deliveries WHERE status = 'sending') AS sending
    FROM deliveries WHERE status IN ('pending','retrying')
  `).get({ now }) as {
    ready: number; scheduled: number; past_deadline: number; sending: number; oldest: number | null; due: number | null;
  };
  const { ready, scheduled, past_deadline, sending, oldest, due } = queue;
  return {
    active: ready + scheduled + past_deadline + sending,
    ready, scheduled, sending, past_deadline,
    oldest_wait_seconds: Math.max(0, now - (oldest ?? now)) / 1000,
    oldest_due_seconds: Math.max(0, now - (due ?? now)) / 1000,
  };
}

export function stats(db: Database.Database, now = Date.now()) {
  const count = db.prepare('SELECT count(*) FROM messages').pluck().get();
  const recorded = db.prepare(`SELECT count(*) FROM messages WHERE ${recordingColumn(db)} = 1`).pluck().get();
  return {
    messages: { count, ...(recorded ? { recorded } : {}) },
    deliveries: db.prepare('SELECT status, count(*) count FROM deliveries GROUP BY status ORDER BY status').all(),
    queue: queueStats(db, now),
    failures: db.prepare(`
      SELECT status, coalesce(last_error_code, 'unknown') AS code, count(*) AS count
      FROM deliveries WHERE status IN ('failed','expired')
      GROUP BY status, code ORDER BY count DESC, status, code
    `).all(),
  };
}

export function inspectMessage(db: Database.Database, id: string) {
  const row = db.prepare(`SELECT id,source_id,created_at,expires_at,terminal_at,${recordingColumn(db)} AS record_only
    FROM messages WHERE id=?`).get(id) as { record_only: number } | undefined;
  if (!row) throw new HubError('not_found', 404);
  const { record_only, ...message } = row;
  const deliveries = db.prepare(`SELECT id,destination_id,provider,status,attempt_count,round,round_attempt_count,deadline_at,next_attempt_at,last_error_code
    FROM deliveries WHERE message_id=? ORDER BY destination_id`).all(id) as { status: string }[];
  const attempts = db.prepare(`SELECT a.delivery_id,a.attempt_no,a.round,a.outcome,a.safe_error_code,a.http_status,a.started_at,a.finished_at
    FROM attempts a JOIN deliveries d ON d.id=a.delivery_id WHERE d.message_id=? ORDER BY a.started_at,a.attempt_no`).all(id);
  const actions = db.prepare<[string], {
    id: string; delivery_id: string; action: string; reason: string; created_at: number; before_json: string; after_json: string;
  }>(`SELECT id,delivery_id,action,reason,created_at,before_json,after_json FROM admin_actions
      WHERE message_id=? ORDER BY created_at,rowid`).all(id);
  const admin_actions = actions.map(({ before_json, after_json, ...action }) =>
    ({ ...action, before: JSON.parse(before_json), after: JSON.parse(after_json) }));
  return { message: { ...message, status: messageStatus(deliveries, record_only) }, deliveries, attempts, admin_actions };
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
  const recording = recordingColumn(db);
  if (status === 'recorded') filters.push(`${recording} = 1`);
  if (destination !== undefined || deliveryStatus !== undefined) {
    const conditions = ['message_id = messages.id'];
    if (destination !== undefined) { conditions.push('destination_id = ?'); params.push(destination); }
    if (deliveryStatus !== undefined) { conditions.push('status = ?'); params.push(deliveryStatus); }
    filters.push(`EXISTS (SELECT 1 FROM deliveries WHERE ${conditions.join(' AND ')})`);
  }
  // Aggregated state needs every target, including those outside the delivery filter.
  if (!status) params.push(Number(limit));
  const query = db.prepare<unknown[], { id: string; source: string; type: string; created_at: number; record_only: number }>(`
    SELECT id, source_id AS source, json_extract(canonical_json, '$.type') AS type, created_at, ${recording} AS record_only
    FROM messages ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
    ORDER BY created_at DESC, id DESC ${status ? '' : 'LIMIT ?'}
  `);
  const targets = db.prepare<[string], { destination: string; status: string; last_error_code: string | null }>(`
    SELECT destination_id AS destination, status, last_error_code
    FROM deliveries WHERE message_id = ? ORDER BY destination_id
  `);
  const messages = [];
  for (const { record_only, ...row } of query.iterate(...params)) {
    const rows = targets.all(row.id);
    const state = messageStatus(rows, record_only);
    if (status && status !== state) continue;
    const deliveries = rows.map(({ destination, status, last_error_code }) =>
      ({ destination, status, ...(last_error_code ? { last_error_code } : {}) }));
    messages.push({ ...row, created_at: new Date(row.created_at).toISOString(), status: state, deliveries });
    if (messages.length === Number(limit)) break;
  }
  return { messages };
}
