import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { createApp } from '../src/app.js';
import { normalize } from '../src/message.js';
import { prepareDelivery, sendDelivery } from '../src/providers.js';
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach(fn => fn()));
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'notify-runtime-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const token = ['local','test','source'].join('-'); writeFileSync(join(dir,'token'), createHash('sha256').update(token).digest('hex'));
  const raw = { storage: { path: './queue.sqlite' }, sources: { app: { token_hash_file: './token', allowed_destinations: ['hook'], rate_limit_per_minute: 1 } }, destinations: { hook: { provider: 'webhook', identity_version: '1', options: { url: 'https://example.com/hook' } } }, routes: [{ id: 'all', match: { source: 'app' }, send_to: ['hook'] }] };
  return { dir, token, raw, config: parseConfig(raw, dir) };
}
const event = { type: 'agent.run.completed', title: 'Example', body: 'Body' };
describe('runtime boundaries', () => {
  it('binds stable message and delivery IDs before rendering the outgoing payload', async () => {
    const f = fixture(); let payload: any;
    const h = createHub(f.config, { send: async task => { payload = task.prepared; return { kind: 'accepted' }; } }); cleanup.push(() => h.close());
    const result = h.submit('app', 'stable-ids', event); await h.tick();
    expect(payload.message_id).toBe(result.id);
    expect(payload.delivery_id).toBe(h.get('app', result.id)?.deliveries[0].id);
  });
  it('rejects a second scheduler on the same database and releases its OS lock on close', () => {
    const f = fixture(); const h = createHub(f.config); cleanup.push(() => h.close());
    expect(() => createHub(f.config)).toThrow(/instance_locked/);
    h.close(); const replacement = createHub(f.config); cleanup.push(() => replacement.close());
    expect(replacement.ready()).toBe(true);
  });
  it('limits new messages but permits a previously accepted idempotent replay', async () => {
    const f = fixture(); const h = createHub(f.config); cleanup.push(() => h.close()); const app = createApp(h); cleanup.push(() => { void app.close(); });
    const headers = { authorization: `Bearer ${f.token}`, 'idempotency-key': 'first' };
    expect((await app.inject({ method: 'POST', url: '/v1/messages', headers, payload: event })).statusCode).toBe(202);
    expect((await app.inject({ method: 'POST', url: '/v1/messages', headers, payload: event })).statusCode).toBe(200);
    const r = await app.inject({ method: 'POST', url: '/v1/messages', headers: { ...headers, 'idempotency-key': 'second' }, payload: event });
    expect(r.statusCode).toBe(429); expect(r.headers['retry-after']).toBeDefined();
    expect(r.body).not.toContain(f.token);
  });
  it('allows a same-key retry after SQLite contention even with one token per minute', async () => {
    const f = fixture();
    const h = createHub(f.config);
    cleanup.push(() => h.close());
    const app = createApp(h);
    const writer = new Database(f.config.storage.path);
    h.store.db.pragma('busy_timeout = 1');
    const post = (key: string) => app.inject({
      method: 'POST', url: '/v1/messages', payload: event,
      headers: { authorization: `Bearer ${f.token}`, 'idempotency-key': key },
    });
    try {
      writer.exec('BEGIN IMMEDIATE');
      const blocked = await post('busy');
      expect(blocked.statusCode).toBe(503);
      expect(blocked.json().error.code).toBe('queue_unavailable');
      expect(writer.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 0 });
      writer.exec('ROLLBACK');
      const retry = await post('busy');
      expect(retry.statusCode).toBe(202);
      expect((await post('busy')).json()).toMatchObject({ id: retry.json().id, duplicate: true });
      expect((await post('different')).statusCode).toBe(429);
      expect((await app.inject('/health/ready')).statusCode).toBe(200);
      expect(writer.prepare('SELECT count(*) AS n FROM deliveries').get()).toEqual({ n: 1 });
    } finally {
      writer.close();
      await app.close();
    }
  });
  it('continues scanning after a transient busy error before claiming work', async () => {
    const f = fixture();
    const h = createHub(f.config, { send: async () => ({ kind: 'accepted' }) });
    cleanup.push(() => h.close());
    const { id } = h.submit('app', 'waiting', event);
    h.store.db.pragma('busy_timeout = 1');
    const writer = new Database(f.config.storage.path);
    try {
      writer.exec('BEGIN IMMEDIATE');
      await h.tick();
      expect(h.get('app', id)?.deliveries[0]).toMatchObject({ status: 'pending', attempts: 0 });
    } finally {
      writer.close();
    }
    await h.tick();
    expect(h.get('app', id)?.deliveries[0]).toMatchObject({ status: 'accepted', attempts: 1 });
  });
  it('wakes an idle scheduler to report a non-recoverable submission error', async () => {
    const f = fixture();
    const h = createHub(f.config);
    cleanup.push(() => h.close());
    let failure: Error | undefined;
    const running = h.run().catch(error => { failure = error; });
    try {
      h.store.db.pragma('query_only = ON');
      expect(() => h.submit('app', 'read-only', event)).toThrow('queue_unavailable');
      expect(h.ready()).toBe(false);
      await nextTurn();
      expect(failure?.message).toBe('scheduler_unavailable');
    } finally {
      h.stop();
      await running;
    }
  });
  it('permanently fails a removed destination rather than leaving the queue blocked', async () => {
    const f = fixture(); let h = createHub(f.config); const { id } = h.submit('app', 'removed', event); h.close();
    const config = parseConfig({ ...f.raw, destinations: {}, sources: { app: { ...f.raw.sources.app, allowed_destinations: [] } }, routes: [] }, f.dir);
    h = createHub(config); cleanup.push(() => h.close()); await h.tick();
    expect(h.get('app', id)?.deliveries[0]).toMatchObject({ status: 'failed', last_error: { code: 'destination_changed' } });
  });
  it('honors Retry-After without retrying early', async () => {
    const f = fixture(); let now = 1000; let sends = 0;
    const h = createHub(f.config, { now: () => now, random: () => 0.5, send: async () => { sends++; return { kind: 'retryable', code: 'provider_rate_limited', retryAfterMs: 60000 }; } }); cleanup.push(() => h.close());
    h.submit('app', 'retry-after', event); await h.tick(); now += 59999; await h.tick(); expect(sends).toBe(1); now++; await h.tick(); expect(sends).toBe(2);
  });
  it('rejects endpoint credentials, invalid built-in options and unsafe nested config', () => {
    const f = fixture();
    expect(() => parseConfig({ ...f.raw, delivery: { concurrency: 1, per_destination_concurrency: 2 } }, f.dir)).toThrow();
    expect(() => parseConfig({ ...f.raw, routes: [{ ...f.raw.routes[0], match: { metadata: { constructor: 'x' } } }] }, f.dir)).toThrow();
  });
});
describe('HTTP transport failure classification', () => {
  it('extracts a bounded Retry-After and refuses redirects without following them', async () => {
    const f = fixture(); const prepared = prepareDelivery(f.config, 'hook', normalize(event), 'msg_example', 'del_example', {});
    const result = await sendDelivery(f.config, { id: 'del_example', ...prepared }, (async (_url: any, options: any) => {
      expect(options.redirect).toBe('manual'); return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
    }) as typeof fetch);
    expect(result).toMatchObject({ kind: 'retryable', retryAfterMs: 60000 });
    expect(await sendDelivery(f.config, { id: 'del_example', ...prepared }, (async () => new Response('', { status: 302 })) as typeof fetch)).toMatchObject({ kind: 'permanent_failure', code: 'redirect_rejected' });
  });
  it('limits response size and classifies malformed built-in success responses as retryable', async () => {
    const f = fixture(); writeFileSync(join(f.dir, 'bark'), 'exampleKey');
    const config = parseConfig({ ...f.raw, destinations: { hook: { provider: 'bark', identity_version: '1', credential_file: './bark', options: {} } } }, f.dir);
    const prepared = prepareDelivery(config, 'hook', normalize(event), 'msg_example', 'del_example', {});
    expect(await sendDelivery(config, { id: 'del_example', ...prepared }, (async () => new Response('bad-json', { status: 200 })) as typeof fetch)).toMatchObject({ kind: 'retryable', code: 'invalid_response' });
    expect(await sendDelivery(config, { id: 'del_example', ...prepared }, (async () => new Response('x'.repeat(65537))) as typeof fetch)).toMatchObject({ kind: 'retryable', code: 'response_too_large' });
  });
});

describe('config snapshots and built-in acknowledgements', () => {
  it('freezes loaded config so caller mutation cannot change live routing', () => {
    const f = fixture();
    expect(() => { f.config.routes.length = 0; }).toThrow();
    expect(() => { f.config.destinations.hook.options.url = 'https://elsewhere.example.com'; }).toThrow();
  });
  it('accepts Server酱 only on HTTP success and business success, without leaking response text', async () => {
    const f = fixture(); writeFileSync(join(f.dir,'channel-key'), 'exampleChannelKey');
    const config = parseConfig({ ...f.raw, destinations: { hook: { provider: 'serverchan', identity_version: '1', credential_file: './channel-key', options: { channel:'9' } } } },f.dir);
    const task = {id:'del_example',...prepareDelivery(config,'hook',normalize(event),'msg_example','del_example',{})};
    const accepted = await sendDelivery(config,task,(async (_url:any, options:any) => {
      const form = new URLSearchParams(options.body); expect(form.get('channel')).toBe('9'); expect(form.get('noip')).toBe('1');
      return new Response(JSON.stringify({code:0,data:{errno:0}}),{status:200});
    }) as typeof fetch);
    expect(accepted.kind).toBe('accepted');
    const rejected = await sendDelivery(config,task,(async () => new Response(JSON.stringify({code:40001,message:'private-provider-text',data:{errno:0}}),{status:200})) as typeof fetch);
    expect(rejected.kind).not.toBe('accepted'); expect(JSON.stringify(rejected)).not.toContain('private-provider-text');
  });
  it('does not erase a known success that completes just after the message deadline', async () => {
    const f=fixture(); let now=1000;
    const h=createHub(f.config,{now:()=>now,send:async()=>{now+=2000;return {kind:'accepted'};}});cleanup.push(()=>h.close());
    const {id}=h.submit('app','late-success',{...event,expires_in_seconds:1});await h.tick();
    expect(h.get('app',id)?.status).toBe('accepted');
  });
});
