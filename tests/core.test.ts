import { afterEach, describe, expect, it, vi } from 'vitest';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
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
