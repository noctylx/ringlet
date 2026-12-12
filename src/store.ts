import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import packageInfo from '#package.json' with { type: 'json' };
import { migrations } from './migration.js';
import { HubError, type Config, type Message, type SendResult, type Task } from './types.js';
import { sha256, stable } from './message.js';
import { messageStatus } from './history.js';
const terminal = ['accepted','failed','expired'];
export function createStore(config: Config, random: () => number = Math.random) {
  mkdirSync(dirname(config.storage.path), { recursive: true, mode: 0o700 });
  // A separate SQLite file holds an OS-backed exclusive lock for the scheduler lifetime.
  // The kernel releases it on crash; no stale PID file deletion is necessary.
  const lock = new Database(config.storage.path + '.lock');
  try { lock.pragma('busy_timeout = 0'); lock.exec('BEGIN EXCLUSIVE'); }
  catch { lock.close(); throw new Error('instance_locked'); }
  const db: Database.Database = new Database(config.storage.path);
  db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL'); db.pragma('foreign_keys = ON'); db.pragma('busy_timeout = 250');
  const version = db.pragma('user_version', { simple: true }) as number;
  try {
    if (version < 0 || version > migrations.length) throw new HubError('unsupported_database_version');
    if (version < migrations.length) db.transaction(() => {
      for (let index = version; index < migrations.length; index++) {
        db.exec(migrations[index]);
        db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(index + 1, Date.now());
      }
      db.pragma(`user_version = ${migrations.length}`);
    }).immediate();
  } catch (error) {
    db.close();
    lock.close();
    throw error;
  }
  function isBusy(error: unknown) {
    return error instanceof Database.SqliteError && /^SQLITE_BUSY(?:_|$)/.test(error.code)
      && db.open && !db.inTransaction;
  }
  function finalize(now: number) {
    db.prepare("UPDATE messages SET terminal_at=? WHERE terminal_at IS NULL AND NOT EXISTS (SELECT 1 FROM deliveries WHERE message_id=messages.id AND status IN ('pending','retrying','sending'))").run(now);
  }
  function replay(source: string, key: string, hash: string) {
    const old = db.prepare('SELECT * FROM idempotency WHERE source_id=? AND key_hash=?').get(source, sha256(key)) as any;
    if (!old) return undefined;
    if (old.content_hash !== hash) throw new HubError('idempotency_conflict', 409);
    if (!db.prepare('SELECT 1 FROM messages WHERE id=?').get(old.message_id)) throw new HubError('message_pruned', 410, { messageId: old.message_id });
    return { id: old.message_id as string, duplicate: true };
  }
  function insert(source: string, key: string, hash: string, message: Message, now: number, plan: (messageId: string) => Task[] | 'record_only') {
    return db.transaction(() => {
      const previous = replay(source, key, hash); if (previous) return previous;
      const id = 'msg_' + randomUUID();
      const result = plan(id);
      const recorded = result === 'record_only';
      const tasks = recorded ? [] : result;
      if (recorded) {
        const count = db.prepare('SELECT count(*) FROM messages WHERE record_only = 1').pluck().get() as number;
        if (count >= config.storage.max_recorded_messages) throw new HubError('queue_unavailable', 503);
      } else {
        if (!tasks.length) throw new HubError('no_route', 422);
        const pending = db.prepare("SELECT count(*) FROM deliveries WHERE status IN ('pending','retrying','sending')").pluck().get() as number;
        if (pending + tasks.length > config.storage.max_pending_deliveries) throw new HubError('queue_unavailable', 503);
      }
      const deadline = now + message.expires_in_seconds * 1000;
      db.prepare(`INSERT INTO messages (id,source_id,canonical_json,content_hash,route_revision,created_at,expires_at,terminal_at,record_only)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, source, stable(message), hash, sha256(stable(config.routes)), now, deadline, recorded ? now : null, Number(recorded));
      db.prepare('INSERT INTO idempotency VALUES (?,?,?,?,?,?)').run(source, sha256(key), id, hash, now, now + config.storage.idempotency_retention_days * 86400000);
      if (recorded) return { id, duplicate: false };
      const statement = db.prepare(`INSERT INTO deliveries (id,message_id,destination_id,provider,prepared_build_version,destination_fingerprint,payload_version,prepared_json,transport_json,retry_policy_json,max_attempts,created_at,deadline_at,next_attempt_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const t of tasks) statement.run(t.id, id, t.destination_id, t.provider, packageInfo.version, t.destination_fingerprint, 1, JSON.stringify(t.prepared), JSON.stringify(t.transport), JSON.stringify(t.retry_policy), t.retry_policy.max_attempts, now, deadline, now);
      return { id, duplicate: false };
    }).immediate();
  }
  function get(source: string, id: string) {
    const m = db.prepare('SELECT * FROM messages WHERE id=? AND source_id=?').get(id, source) as any;
    if (!m) return undefined;
    const rows = db.prepare('SELECT * FROM deliveries WHERE message_id=? ORDER BY destination_id').all(id) as any[];
    const status = messageStatus(rows, m.record_only);
    return { id, status, created_at: new Date(m.created_at).toISOString(), expires_at: new Date(m.expires_at).toISOString(), deliveries: rows.map(d => ({ id: d.id as string, destination: d.destination_id as string, status: d.status as string, attempts: d.attempt_count as number, deadline_at: new Date(d.deadline_at).toISOString(), ...(d.next_attempt_at && ['pending','retrying'].includes(d.status) ? { next_attempt_at: new Date(d.next_attempt_at).toISOString() } : {}), ...(d.accepted_at !== null ? { accepted_at: new Date(d.accepted_at).toISOString() } : {}), ...(d.last_error_code ? { last_error: { code: d.last_error_code } } : {}) })) };
  }
  function nextDestination(now: number, busy: string[]) {
    const exclude = busy.length ? `AND destination_id NOT IN (${busy.map(() => '?').join(',')})` : '';
    return db.prepare(`
      SELECT destination_id, next_attempt_at AS due FROM deliveries
      WHERE status IN ('pending','retrying') AND deadline_at > ? ${exclude}
      ORDER BY next_attempt_at, created_at, id LIMIT 1
    `).get(now, ...busy) as { destination_id: string; due: number } | undefined;
  }
  function claim(now: number, destinations: string[], leaseMs: number): Task | undefined {
    if (!destinations.length) return;
    return db.transaction(() => {
      const row = db.prepare(`SELECT * FROM deliveries WHERE status IN ('pending','retrying') AND next_attempt_at<=? AND deadline_at>? AND destination_id IN (${destinations.map(() => '?').join(',')}) ORDER BY next_attempt_at,created_at,id LIMIT 1`).get(now, now, ...destinations) as any;
      if (!row) return undefined;
      const lease = randomUUID(); const transport = JSON.parse(row.transport_json);
      db.prepare("UPDATE deliveries SET status='sending',attempt_count=attempt_count+1,round_attempt_count=round_attempt_count+1,lease_token=?,lease_until=? WHERE id=?").run(lease, now + Math.max(leaseMs, transport.timeout_ms + 5000), row.id);
      db.prepare("INSERT INTO attempts (delivery_id,attempt_no,build_version,round,lease_token,started_at,outcome) VALUES (?,?,?,?,?,?,'started')").run(row.id, row.attempt_count + 1, packageInfo.version, row.round, lease, now);
      return { id: row.id, destination_id: row.destination_id, provider: row.provider, destination_fingerprint: row.destination_fingerprint, prepared: JSON.parse(row.prepared_json), transport, retry_policy: JSON.parse(row.retry_policy_json), lease_token: lease, attempt_count: row.attempt_count + 1 };
    }).immediate();
  }
  function finish(row: any, result: SendResult, now: number, unknown = false) {
    const policy = JSON.parse(row.retry_policy_json);
    const delay = policy.retry_delays_seconds[Math.min(row.round_attempt_count - 1, policy.retry_delays_seconds.length - 1)] * 1000 * (0.8 + Math.min(1, Math.max(0, random())) * 0.4);
    const retryAt = now + Math.ceil(Math.max(delay, result.kind === 'retryable' ? result.retryAfterMs ?? 0 : 0));
    const status = result.kind === 'accepted' ? 'accepted' : result.kind === 'permanent_failure' || row.round_attempt_count >= row.max_attempts ? 'failed' : retryAt >= row.deadline_at ? 'expired' : 'retrying';
    const code = result.kind === 'accepted' ? null : result.code;
    db.prepare('UPDATE attempts SET outcome=?,finished_at=?,safe_error_code=?,http_status=? WHERE delivery_id=? AND attempt_no=? AND lease_token=? AND outcome=\'started\'').run(unknown ? 'unknown' : result.kind, now, code, result.httpStatus ?? null, row.id, row.attempt_count, row.lease_token);
    db.prepare('UPDATE deliveries SET status=?,lease_token=NULL,lease_until=NULL,next_attempt_at=?,accepted_at=?,provider_message_id=?,last_error_code=?,finished_at=? WHERE id=?').run(status, retryAt, status === 'accepted' ? now : null, result.kind === 'accepted' ? result.providerMessageId ?? null : null, code, terminal.includes(status) ? now : null, row.id);
    finalize(now);
  }
  function complete(id: string, lease: string, result: SendResult, now: number) {
    return db.transaction(() => {
      const row = db.prepare("SELECT * FROM deliveries WHERE id=? AND status='sending' AND lease_token=?").get(id, lease) as any;
      if (!row) return false;
      finish(row, result, now); return true;
    }).immediate();
  }
  function maintain(now: number, active: Set<string>) {
    db.transaction(() => {
      const lost = db.prepare("SELECT * FROM deliveries WHERE status='sending' AND lease_until<=?").all(now) as any[];
      for (const row of lost) if (!active.has(row.id)) finish(row, { kind: 'retryable', code: 'lease_expired' }, now, true);
      db.prepare("UPDATE deliveries SET status='expired',finished_at=?,last_error_code='deadline_exceeded' WHERE status IN ('pending','retrying') AND deadline_at<=?").run(now, now);
      finalize(now);
    }).immediate();
  }
  function prune(now: number, retention: number) {
    db.transaction(() => {
      db.prepare('DELETE FROM messages WHERE terminal_at IS NOT NULL AND terminal_at<?').run(now - retention);
      db.prepare('DELETE FROM idempotency WHERE retain_until<=?').run(now);
    }).immediate();
  }
  return { db, isBusy, replay, insert, get, nextDestination, claim, complete, maintain, prune, close() { if (db.open) db.close(); if (lock.open) lock.close(); } };
}
