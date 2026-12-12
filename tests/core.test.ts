import { afterEach, describe, expect, it, vi } from 'vitest';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { migration } from '../src/migration.js';
import { inspectMessage, listMessages, stats } from '../src/history.js';
import { contentHash, normalize, sha256, stable } from '../src/message.js';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { retryDelivery } from '../src/store.js';
import type { Task, SendResult } from '../src/types.js';
import { createApp } from '../src/app.js';

const token = ['test', 'source', 'token'].join('-');
const hash = createHash('sha256').update(token).digest('hex');
const event = { type: 'agent.run.failed', title: 'Example', body: 'Example body', severity: 'error', metadata: { environment: 'sandbox' } };
const temp: string[] = [];
const open: Array<ReturnType<typeof createHub>> = [];
function fixture(max = 100) {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-test-')); temp.push(dir);
  writeFileSync(join(dir, 'token'), hash);
  const raw = {
    storage: { path: join(dir, 'queue.sqlite'), max_pending_deliveries: max },
    sources: { agent_runner: { token_hash_file: './token', allowed_destinations: ['one', 'two'] } },
    destinations: {
      one: { provider: 'webhook', identity_version: '1', options: { url: 'https://one.example.com/hook' } },
      two: { provider: 'webhook', identity_version: '1', options: { url: 'https://two.example.com/hook' } },
    },
    routes: [
      { id: 'both', match: { source: 'agent_runner', metadata: { environment: 'sandbox' } }, send_to: ['one', 'two'] },
      { id: 'overlap', match: { source: 'agent_runner' }, send_to: ['one'] },
    ],
  };
  return { dir, raw, config: parseConfig(raw, dir) };
}
function hub(config: ReturnType<typeof parseConfig>, now: () => number = () => 1000, send: (task: Task) => Promise<SendResult> = async () => ({ kind: 'accepted' })) {
  const h = createHub(config, { now, send }); open.push(h); return h;
}
afterEach(() => { open.splice(0).forEach(h => h.close()); temp.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })); });

describe('durable submission and HTTP', () => {
  it('rejects ambiguous or implicit recording rules', () => {
    const f = fixture();
    for (const action of [
      {}, { send_to: [] }, { record_only: 'true' }, { record_only: false }, { record_only: null },
      { record_only: true, send_to: [] }, { record_only: true, send_to: ['one'] },
      { record_only: true, presentation: { group: 'unused' } },
    ]) {
      expect(() => parseConfig({ ...f.raw, routes: [{ id: 'bad', match: {}, ...action }] }, f.dir)).toThrow();
    }
  });

  it('bounds recorded history independently, replays across rule changes and sends mixed matches once', async () => {
    const f = fixture(1);
    const raw = {
      ...f.raw, storage: { ...f.raw.storage, max_recorded_messages: 1 },
      routes: [
        { id: 'history', match: { type: event.type }, record_only: true },
        { id: 'alert', match: { severity: 'error' }, send_to: ['one'] },
      ],
    };
    let now = 1000;
    const send = vi.fn(async (): Promise<SendResult> => ({ kind: 'accepted' }));
    const info = { ...event, severity: 'info' };
    const config = parseConfig(raw, f.dir);
    let h = hub(config, () => now, send);
    expect(() => h.submit('agent_runner', 'unmatched', { ...info, type: 'unmatched' })).toThrow('no_route');
    const alert = h.submit('agent_runner', 'alert', event);
    const first = h.submit('agent_runner', 'history', info);
    expect(h.get('agent_runner', first.id)).toMatchObject({ status: 'recorded', deliveries: [] });
    expect(h.get('other', first.id)).toBeUndefined();
    expect(h.store.db.prepare('SELECT terminal_at FROM messages WHERE id=?').get(first.id)).toEqual({ terminal_at: now });
    expect(() => h.submit('agent_runner', 'full', info)).toThrow('queue_unavailable');
    expect(h.store.db.prepare('SELECT count(*) AS n FROM idempotency').get()).toEqual({ n: 2 });
    await h.tick();
    expect(h.get('agent_runner', alert.id)?.status).toBe('accepted');
    expect(send).toHaveBeenCalledTimes(1);
    h.close();
    h = hub(f.config, () => now, send);
    expect(h.submit('agent_runner', 'history', info)).toEqual({ ...first, duplicate: true });
    now += 86400000;
    await h.tick();
    expect(h.get('agent_runner', first.id)?.status).toBe('recorded');
    expect(send).toHaveBeenCalledTimes(1);
    h.close();
    h = hub(config, () => now, send);
    now += 7 * 86400000;
    await h.tick();
    expect(h.submit('agent_runner', 'full', info).duplicate).toBe(false);
    await h.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('upgrades a populated v1 queue without rebuilding old deliveries or idempotency keys', async () => {
    const f = fixture();
    const db = new Database(f.config.storage.path);
    const message = normalize(event);
    const hash = contentHash(message);
    const original = 'msg_00000000-0000-4000-8000-000000000001';
    try {
      db.exec(migration);
      db.exec('INSERT INTO schema_migrations VALUES (1, 1000); PRAGMA user_version = 1');
      db.prepare('INSERT INTO messages (id,source_id,canonical_json,content_hash,route_revision,created_at,expires_at) VALUES (?,?,?,?,?,?,?)')
        .run(original, 'agent_runner', stable(message), hash, 'v1', 1000, 61000);
      db.prepare('INSERT INTO idempotency VALUES (?,?,?,?,?,?)').run('agent_runner', sha256('old'), original, hash, 1000, 86400000);
      db.prepare(`INSERT INTO deliveries (id,message_id,destination_id,provider,prepared_build_version,destination_fingerprint,
        payload_version,prepared_json,transport_json,retry_policy_json,created_at,deadline_at,next_attempt_at)
        VALUES ('del_old',?,'one','webhook','0.1.0','old',1,'{"original":true}','{"timeout_ms":1000}',
        '{"retry_delays_seconds":[5]}',1000,61000,1000)`).run(original);
      expect(inspectMessage(db, original).message.status).toBe('pending');
      expect(listMessages(db, {}).messages).toMatchObject([{ id: original, status: 'pending' }]);
      expect(stats(db).messages).toEqual({ count: 1 });
      expect(db.pragma('user_version', { simple: true })).toBe(1);
    } finally { db.close(); }
    const send = vi.fn(async (_task: Task): Promise<SendResult> => ({ kind: 'accepted' }));
    const config = parseConfig({ ...f.raw, routes: [{ id: 'new', match: {}, record_only: true }] }, f.dir);
    const h = hub(config, () => 2000, send);
    expect(h.store.db.pragma('user_version', { simple: true })).toBe(2);
    expect(h.submit('agent_runner', 'old', event)).toEqual({ id: original, duplicate: true });
    const fresh = h.submit('agent_runner', 'fresh', event);
    await h.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ id: 'del_old', prepared: { original: true } });
    expect(h.get('agent_runner', original)?.status).toBe('accepted');
    expect(h.get('agent_runner', fresh.id)?.status).toBe('recorded');
  });

  it('rolls back an interrupted upgrade and releases the instance lock for a retry', () => {
    const { config } = fixture();
    const db = new Database(config.storage.path);
    try {
      db.exec(migration);
      db.exec(`INSERT INTO schema_migrations VALUES (1, 1000);
        PRAGMA user_version = 1;
        CREATE TRIGGER fail_upgrade BEFORE INSERT ON schema_migrations BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
      expect(() => hub(config)).toThrow('interrupted');
      expect(db.pragma('user_version', { simple: true })).toBe(1);
      expect(db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name='record_only'").get()).toBeUndefined();
      db.exec('DROP TRIGGER fail_upgrade');
      const retry = hub(config);
      expect(retry.store.db.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all()).toEqual([1, 2]);
    } finally { db.close(); }
  });
  it('authenticates, fans out once under concurrent retries, and rejects changed content', async () => {
    const f = fixture(); const h = hub(f.config); const app = createApp(h);
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': 'event-1' };
    expect((await app.inject({ method: 'POST', url: '/v1/messages', payload: event })).statusCode).toBe(401);
    const responses = await Promise.all(Array.from({ length: 8 }, () => app.inject({ method: 'POST', url: '/v1/messages', headers, payload: event })));
    expect(responses.filter(r => r.statusCode === 202)).toHaveLength(1);
    expect(new Set(responses.map(r => r.json().id)).size).toBe(1);
    const id = responses[0].json().id;
    expect(h.get('agent_runner', id)?.deliveries).toHaveLength(2);
    expect((await app.inject({ method: 'POST', url: '/v1/messages', headers, payload: { ...event, body: 'changed' } })).statusCode).toBe(409);
    expect(h.get('other-source', id)).toBeUndefined();
    await app.close();
  });
  it('enforces atomic capacity and survives reopen with original routes', () => {
    const f = fixture(2); const h = hub(f.config);
    const first = h.submit('agent_runner', 'event-1', event);
    expect(() => h.submit('agent_runner', 'event-2', event)).toThrow(/queue_unavailable/);
    h.close();
    const config = parseConfig({ ...f.raw, routes: [] }, f.dir); const reopened = hub(config);
    expect(reopened.submit('agent_runner', 'event-1', event).id).toBe(first.id);
    expect(reopened.get('agent_runner', first.id)?.deliveries).toHaveLength(2);
  });
  it('rejects unknown config, unauthorized routes and strict metadata type mismatch', () => {
    const f = fixture();
    expect(() => parseConfig({ ...f.raw, plugins: [] }, f.dir)).toThrow();
    expect(() => parseConfig({ ...f.raw, sources: { agent_runner: { token_hash_file: './token', allowed_destinations: ['one'] } } }, f.dir)).toThrow();
    const h = hub(parseConfig({ ...f.raw, routes: [{ id: 'typed', match: { source: 'agent_runner', metadata: { attempt: 2 } }, send_to: ['one'] }] }, f.dir));
    expect(() => h.submit('agent_runner', 'typed', { ...event, metadata: { attempt: '2' } })).toThrow(/no_route/);
  });
});

describe('queue statistics', () => {
  it('separates overdue work from backoff, in-flight requests and past deadlines', () => {
    const f = fixture();
    let now = 1000;
    const h = createHub(f.config, { now: () => now, random: () => 0.5 });
    open.push(h);
    const db = h.store.db;
    h.submit('agent_runner', 'slow', event);
    const first = h.store.claim(now, ['one'], 30000)!;
    h.store.complete(first.id, first.lease_token!, { kind: 'retryable', code: 'provider_rate_limited' }, now);
    h.store.claim(now, ['two'], 30000);
    now += 1000;
    h.submit('agent_runner', 'waiting', { ...event, metadata: {} });
    h.submit('agent_runner', 'past', { ...event, metadata: {}, expires_in_seconds: 1 });
    now += 2000;
    expect(stats(db, now).queue).toEqual({
      active: 4, ready: 1, scheduled: 1, sending: 1, past_deadline: 1,
      oldest_wait_seconds: 3, oldest_due_seconds: 2,
    });
    expect(stats(db, now).failures).toEqual([]);
    h.store.maintain(now, new Set());
    expect(stats(db, now).queue).toMatchObject({ past_deadline: 0, active: 3 });
    expect(stats(db, now).failures).toEqual([{ status: 'expired', code: 'deadline_exceeded', count: 1 }]);
    expect(stats(db, 500).queue).toMatchObject({ ready: 0, scheduled: 2, oldest_wait_seconds: 0, oldest_due_seconds: 0 });
    expect(stats(db, 6000).queue).toMatchObject({ ready: 2, scheduled: 0, oldest_due_seconds: 4 });
  });

  it('counts each failed destination once across attempts and removes pruned failures', async () => {
    const f = fixture();
    let now = 1000;
    const h = hub(f.config, () => now, async task => task.attempt_count === 1
      ? { kind: 'retryable', code: 'request_timeout' }
      : { kind: 'permanent_failure', code: 'provider_rejected' });
    h.submit('agent_runner', 'both', event);
    await h.tick();
    now += 7000;
    await h.tick();
    const snapshot = stats(h.store.db, now);
    expect(snapshot.failures).toEqual([{ status: 'failed', code: 'provider_rejected', count: 2 }]);
    expect(snapshot.queue).toMatchObject({ active: 0, oldest_wait_seconds: 0, oldest_due_seconds: 0 });
    expect(JSON.stringify(snapshot)).not.toMatch(/Example|sandbox|request_timeout|agent_runner|https:/);
    h.store.prune(now + 86400000, 1000);
    expect(stats(h.store.db, now).failures).toEqual([]);
  });
});

describe('manual delivery recovery', () => {
  it('checks capacity, deadline, identity, current authorization and rollback before starting a round', async () => {
    const f = fixture(1);
    const h = hub(f.config, () => 1000, async () => ({ kind: 'permanent_failure', code: 'invalid_credentials' }));
    const single = { ...event, metadata: {} };
    const { id } = h.submit('agent_runner', 'failed', single);
    await h.tick();
    const delivery = h.get('agent_runner', id)!.deliveries[0];
    const waiting = h.submit('agent_runner', 'waiting', single);
    h.close();
    const retry = (config = f.config, now = 2000) => retryDelivery(config, delivery.id, 'credentials rotated', { now: () => now });
    expect(() => retry()).toThrow('queue_unavailable');
    const reopened = hub(f.config, () => 2000);
    await reopened.tick();
    expect(reopened.get('agent_runner', waiting.id)?.status).toBe('accepted');
    reopened.close();
    const changed = parseConfig({ ...f.raw, destinations: {
      ...f.raw.destinations, one: { ...f.raw.destinations.one, identity_version: '2' },
    } }, f.dir);
    expect(() => retry(changed)).toThrow('destination_changed');
    const removed = parseConfig({ ...f.raw, sources: {}, routes: [] }, f.dir);
    expect(() => retry(removed)).toThrow('unauthorized_route');
    expect(() => retry(f.config, Date.parse(delivery.deadline_at))).toThrow('deadline_exceeded');
    const db = new Database(f.config.storage.path);
    try {
      db.exec(`CREATE TRIGGER break_audit BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
      expect(() => retry()).toThrow('queue_unavailable');
      expect(inspectMessage(db, id)).toMatchObject({
        message: { status: 'failed', terminal_at: 1000 },
        deliveries: [{ round: 0, round_attempt_count: 1, last_error_code: 'invalid_credentials' }], admin_actions: [],
      });
      db.exec('DROP TRIGGER break_audit');
      expect(retry()).toMatchObject({ round: 1, status: 'pending' });
      expect(inspectMessage(db, id)).toMatchObject({ admin_actions: [{ reason: 'credentials rotated' }] });
    } finally { db.close(); }
  });

  it('requires an explicit decision for a lost attempt, preserves round budgets and never extends expired work', async () => {
    const f = fixture();
    const config = parseConfig({ ...f.raw, delivery: { max_attempts: 1 } }, f.dir);
    let now = 1000;
    const h = hub(config, () => now);
    const { id } = h.submit('agent_runner', 'unknown', { ...event, metadata: {} });
    const task = h.store.claim(now, ['one'], 30000)!;
    const expired = h.submit('agent_runner', 'past', { ...event, metadata: {}, expires_in_seconds: 1 });
    now += 31000;
    await h.tick();
    expect(h.get('agent_runner', id)?.status).toBe('failed');
    expect(h.metrics().attempts.unknown).toBe(1);
    const pastId = h.get('agent_runner', expired.id)!.deliveries[0].id;
    h.close();
    const options = { now: () => now, allowUnknown: true };
    expect(() => retryDelivery(config, pastId, 'late', options)).toThrow('deadline_exceeded');
    expect(() => retryDelivery(config, task.id, 'checked', { now: () => now })).toThrow('delivery_outcome_unknown');
    expect(retryDelivery(config, task.id, 'checked', options)).toMatchObject({ round: 1 });
    const recovered = hub(config, () => now, async () => ({ kind: 'retryable', code: 'request_timeout' }));
    await recovered.tick();
    expect(recovered.metrics().attempts).toEqual({ unknown: 0, accepted: 0, permanent_failure: 0, retryable: 1 });
    expect(inspectMessage(recovered.store.db, id)).toMatchObject({
      deliveries: [{ status: 'failed', round: 1, round_attempt_count: 1, attempt_count: 2 }],
      attempts: [{ outcome: 'unknown' }, { round: 1, outcome: 'retryable' }],
      admin_actions: [{ after: { allow_unknown: true } }],
    });
    recovered.close();
    expect(() => retryDelivery(config, task.id, 'again', { now: () => now })).toThrow('delivery_outcome_unknown');
  });
});

describe('independent retries and lease recovery', () => {
  it('only retries the failed target across restart and rejects stale lease completion', async () => {
    const f = fixture(); let now = 1000;
    const sent: string[] = [];
    let h = hub(f.config, () => now, async task => { sent.push(task.destination_id); return task.destination_id === 'two' ? { kind: 'retryable', code: 'network_error' } : { kind: 'accepted' }; });
    const { id } = h.submit('agent_runner', 'retry-event', event);
    await h.tick();
    expect(h.get('agent_runner', id)?.deliveries.map(d => d.status).sort()).toEqual(['accepted', 'retrying']);
    h.close(); now = 20000;
    h = hub(f.config, () => now, async task => { sent.push(task.destination_id); return { kind: 'accepted' }; });
    await h.tick();
    expect(sent.filter(x => x === 'one')).toHaveLength(1);
    expect(sent.filter(x => x === 'two')).toHaveLength(2);
    expect(h.get('agent_runner', id)?.status).toBe('accepted');
    h.submit('agent_runner', 'lease-event', event);
    const task = h.store.claim(now, ['one'], 30000)!;
    expect(h.store.complete(task.id, 'wrong-token', { kind: 'accepted' }, now)).toBe(false);
    h.close(); now += 31000;
    h = hub(f.config, () => now);
    await h.tick();
    expect(h.store.db.prepare("SELECT count(*) AS n FROM attempts WHERE outcome='unknown'").get()).toEqual({ n: 1 });
  });
  it('expires old notifications and retains tombstones after history pruning', async () => {
    const f = fixture(); let now = 1000; const h = hub(f.config, () => now);
    const { id } = h.submit('agent_runner', 'old-event', { ...event, expires_in_seconds: 1 });
    now = 2001; await h.tick(); expect(h.get('agent_runner', id)?.status).toBe('expired');
    h.store.prune(now + 8 * 86400000, 7 * 86400000);
    expect(h.get('agent_runner', id)).toBeUndefined();
    expect(() => h.submit('agent_runner', 'old-event', { ...event, expires_in_seconds: 1 })).toThrow(/message_pruned/);
  });
  it('starts another target while one target is slow and deduplicates overlapping ticks', async () => {
    const f = fixture(); let release!: () => void; let entered = 0;
    const gate = new Promise<void>(r => { release = r; });
    const h = hub(f.config, () => 1000, async task => { entered++; if (task.destination_id === 'one') await gate; return { kind: 'accepted' }; });
    h.submit('agent_runner', 'slow', event);
    const tick = h.tick();
    await new Promise(r => setTimeout(r, 20));
    expect(entered).toBe(2);
    await h.tick(); expect(entered).toBe(2);
    release(); await tick;
  });

  it('dispatches later arrivals to a free target before a slow request finishes', async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const sent: string[] = [];
    const h = hub(f.config, () => 1000, async task => {
      sent.push(task.destination_id);
      if (task.destination_id === 'one') await gate;
      return { kind: 'accepted' };
    });
    h.submit('agent_runner', 'slow', { ...event, metadata: {} });
    const tick = h.tick();
    try {
      await nextTurn();
      expect(sent).toEqual(['one']);
      const short = { ...event, expires_in_seconds: 2 };
      const first = h.submit('agent_runner', 'short', short);
      expect(h.submit('agent_runner', 'short', short).duplicate).toBe(true);
      h.submit('agent_runner', 'another', event);
      await nextTurn();
      expect(sent).toEqual(['one', 'two', 'two']);
      expect(h.get('agent_runner', first.id)?.deliveries).toEqual([
        expect.objectContaining({ destination: 'one', status: 'pending', attempts: 0 }),
        expect.objectContaining({ destination: 'two', status: 'accepted', attempts: 1 }),
      ]);
    } finally {
      h.stop();
      release();
      await tick;
    }
    expect(sent).toEqual(['one', 'two', 'two']);
  });

  it('wakes for a due retry without another submission or a free-slot event', async () => {
    const f = fixture();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = hub(f.config, () => Date.now(), async task => {
      if (task.destination_id === 'one') await gate;
      else if (task.attempt_count === 1) return { kind: 'retryable', code: 'busy', retryAfterMs: 10000 };
      return { kind: 'accepted' };
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { id } = h.submit('agent_runner', 'retry', event);
    const tick = h.tick();
    try {
      await nextTurn();
      const status = () => h.get('agent_runner', id)?.deliveries.find(d => d.destination === 'two');
      await vi.advanceTimersByTimeAsync(9999);
      expect(status()).toMatchObject({ status: 'retrying', attempts: 1 });
      await vi.advanceTimersByTimeAsync(1);
      expect(status()).toMatchObject({ status: 'accepted', attempts: 2 });
    } finally {
      h.stop();
      release();
      await tick;
      vi.useRealTimers();
    }
  });

  it('wakes an idle service, respects global capacity and drains only in-flight work on stop', async () => {
    const f = fixture();
    const config = parseConfig({ ...f.raw, delivery: { concurrency: 1 } }, f.dir);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const sent: string[] = [];
    const h = hub(config, () => 1000, async task => {
      sent.push(task.destination_id);
      await gate;
      return { kind: 'accepted' };
    });
    const running = h.run();
    try {
      h.submit('agent_runner', 'first', { ...event, metadata: {} });
      await nextTurn();
      h.submit('agent_runner', 'later', event);
      await nextTurn();
      expect(sent).toEqual(['one']);
    } finally {
      h.stop();
      release();
      await running;
    }
    expect(sent).toEqual(['one']);
    expect(h.ready()).toBe(false);
  });
});
