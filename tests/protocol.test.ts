import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { createApp } from '../src/app.js';
import responseSchema from '../schemas/responses-v1.schema.json' with { type: 'json' };
import { buildOpenApi } from '../scripts/openapi.mjs';

const closes: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });
function fixture(recordOnly = false) {
  const dir = mkdtempSync(join(tmpdir(),'ringlet-protocol-')); closes.push(() => rmSync(dir,{recursive:true,force:true}));
  const token = ['protocol','test','source'].join('-'); writeFileSync(join(dir,'hash'),createHash('sha256').update(token).digest('hex'));
  const action = recordOnly ? { record_only: true } : { send_to: ['hook'] };
  const config = parseConfig({storage:{path:'./queue.sqlite'},sources:{app:{token_hash_file:'./hash',allowed_destinations:['hook'],rate_limit_per_minute:1}},destinations:{hook:{provider:'webhook',identity_version:'1',options:{url:'https://example.com/hook'}}},routes:[{id:'all',match:{source:'app'},...action}]},dir);
  let now=1000; const hub=createHub(config,{now:()=>now}); closes.push(()=>hub.close()); const app=createApp(hub); closes.push(()=>app.close());
  return {hub,app,token,headers:{authorization:`Bearer ${token}`,'idempotency-key':'example-event'}, advance(ms:number){now+=ms;}};
}
const event={type:'agent.run.completed',title:'Example',body:'Body'};
const ajv=new Ajv({strict:false}); (addFormats as any)(ajv); ajv.addSchema(responseSchema,'responses');
function conforms(name:string,value:unknown) { const validate=ajv.compile({$ref:`responses#/definitions/${name}`}); expect(validate(value),JSON.stringify(validate.errors)).toBe(true); }

describe('HTTP v1 wire contract',()=>{
  it('keeps metrics disabled by default and rejects reuse of a source credential', async () => {
    const { app, headers } = fixture();
    const missing = await app.inject({ url: '/metrics', headers });
    expect(missing.statusCode).toBe(404);
    conforms('Error', missing.json());
    const dir = mkdtempSync(join(tmpdir(), 'ringlet-metrics-'));
    closes.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'hash'), 'a'.repeat(64));
    const server = { metrics_token_hash_file: 'hash' };
    expect(() => parseConfig({ server, sources: { app: { token_hash_file: 'hash', allowed_destinations: [] } } }, dir))
      .toThrow('duplicate_metrics_token');
    writeFileSync(join(dir, 'hash'), 'bad');
    expect(() => parseConfig({ server }, dir)).toThrow('invalid_token_hash');
  });

  it('serves low-cardinality queue, attempt and process metrics only to the dedicated token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ringlet-monitor-'));
    closes.push(() => rmSync(dir, { recursive: true, force: true }));
    const source = 'private-source';
    const monitor = 'private-monitor';
    for (const [file, token] of [['source', source], ['monitor', monitor]]) {
      writeFileSync(join(dir, file), createHash('sha256').update(token).digest('hex'));
    }
    const config = parseConfig({
      server: { metrics_token_hash_file: 'monitor' },
      storage: { max_pending_deliveries: 5 },
      sources: { personal: { token_hash_file: 'source', allowed_destinations: ['inbox'] } },
      destinations: { inbox: { provider: 'webhook', identity_version: '1', options: { url: 'https://example.com/private' } } },
      routes: [{ id: 'all', match: {}, send_to: ['inbox'] }],
    }, dir);
    let now = 1000;
    const hub = createHub(config, { now: () => now, send: async () => ({ kind: 'permanent_failure', code: 'private_error' }) });
    closes.push(() => hub.close());
    const app = createApp(hub);
    closes.push(() => app.close());
    for (const authorization of ['', 'Basic test', `Bearer ${source}`]) {
      const denied = await app.inject({ url: '/metrics', headers: { authorization } });
      expect(denied.statusCode).toBe(401);
      conforms('Error', denied.json());
    }
    const headers = { authorization: `bearer ${monitor}` };
    const { id } = hub.submit('personal', 'private-key', event);
    expect((await app.inject({ url: `/v1/messages/${id}`, headers })).statusCode).toBe(401);
    now += 3500;
    const scrape = () => app.inject({ url: '/metrics', headers });
    const before = await scrape();
    expect(before.statusCode).toBe(200);
    expect(before.headers['content-type']).toContain('text/plain; version=0.0.4');
    expect(before.headers['cache-control']).toBe('no-store');
    expect(before.body).toContain('ringlet_queue_capacity 5\n');
    expect(before.body).toContain('ringlet_queue_ready 1\n');
    expect(before.body).toContain('ringlet_queue_oldest_due_seconds 3.5\n');
    await hub.tick();
    const after = await scrape();
    expect(after.body).toContain('ringlet_queue_ready 0\n');
    expect(after.body).toContain('ringlet_delivery_attempts_total{outcome="permanent_failure"} 1\n');
    expect(after.body).toMatch(/ringlet_event_loop_delay_p99_seconds \d/);
    expect(after.body).toMatch(/ringlet_process_resident_memory_bytes [1-9]/);
    expect(after.body).toMatch(/ringlet_process_cpu_seconds_total \d/);
    expect(after.body).not.toMatch(/private|personal|inbox|msg_|del_|https:|NaN|Example|Body/);
    expect(after.body.endsWith('\n')).toBe(true);
    hub.stop();
    expect((await scrape()).body).toContain('ringlet_ready 0\n');
  });
  it('only permits empty targets for recorded messages and preserves replay, quota, conflict and pruning semantics', async () => {
    const { app, hub, headers, advance } = fixture(true);
    const request = { method: 'POST' as const, url: '/v1/messages', headers, payload: event };
    const first = await app.inject(request);
    expect(first.statusCode).toBe(202);
    const { id } = first.json();
    expect(first.json()).toMatchObject({ duplicate: false, status: 'recorded', destinations: [] });
    conforms('Submission', first.json());
    const replay = await app.inject(request);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual({ ...first.json(), duplicate: true });
    conforms('Submission', replay.json());
    const query = await app.inject({ method: 'GET', url: `/v1/messages/${id}`, headers });
    expect(query.json()).toMatchObject({ id, status: 'recorded', deliveries: [] });
    conforms('MessageStatus', query.json());
    const submission = ajv.compile({ $ref: 'responses#/definitions/Submission' });
    const status = ajv.compile({ $ref: 'responses#/definitions/MessageStatus' });
    expect(submission({ ...first.json(), status: 'queued' })).toBe(false);
    expect(submission({ ...first.json(), destinations: ['hook'] })).toBe(false);
    expect(status({ ...query.json(), status: 'accepted' })).toBe(false);
    expect((await app.inject({ ...request, headers: { ...headers, 'idempotency-key': 'another' } })).statusCode).toBe(429);
    expect((await app.inject({ ...request, payload: { ...event, body: 'changed' } })).statusCode).toBe(409);
    advance(8 * 86400000);
    await hub.tick();
    const pruned = await app.inject(request);
    expect(pruned.statusCode).toBe(410);
    expect(pruned.json().error.message_id).toBe(id);
    advance(23 * 86400000);
    await hub.tick();
    const renewed = await app.inject(request);
    expect(renewed.statusCode).toBe(202);
    expect(renewed.json().id).not.toBe(id);
  });
  it('uses server generated request IDs, no-store and one error envelope for all errors',async()=>{
    const {app,headers,token}=fixture();
    const requests=[
      {method:'POST' as const,url:'/v1/messages',payload:event},
      {method:'POST' as const,url:'/v1/messages',headers,payload:{...event,source:'spoof'}},
      {method:'POST' as const,url:'/v1/messages',headers:{...headers,'content-type':'application/json'},payload:'{'},
      {method:'GET' as const,url:'/unknown'},
      {method:'GET' as const,url:'/v1/messages/not-found',headers},
    ];
    for(const request of requests){
      const r=await app.inject({...request,headers:{...request.headers,'x-request-id':'client-input'}});
      conforms('Error',r.json()); expect(r.headers['x-request-id']).toMatch(/^req_[a-f0-9-]+$/);
      expect(r.json().request_id).toBe(r.headers['x-request-id']); expect(r.headers['cache-control']).toBe('no-store');
      expect(r.body).not.toContain(token);expect(r.body).not.toContain('spoof');expect(r.json().request_id).not.toBe('client-input');
    }
  });
  it('requires JSON, accepts case-insensitive Bearer, and advertises its challenge',async()=>{
    const {app,headers,token}=fixture();
    const plain=await app.inject({method:'POST',url:'/v1/messages',headers:{...headers,'content-type':'text/plain'},payload:JSON.stringify(event)});
    expect(plain.statusCode).toBe(415);expect(plain.json().error.code).toBe('unsupported_media_type');conforms('Error',plain.json());
    const unauthorized=await app.inject({method:'POST',url:'/v1/messages',payload:event});
    expect(unauthorized.headers['www-authenticate']).toBe('Bearer realm="ringlet"');
    const r=await app.inject({method:'POST',url:'/v1/messages',headers:{...headers,authorization:`bearer ${token}`},payload:event});
    expect(r.statusCode).toBe(202);conforms('Submission',r.json());
    expect(r.headers.location).toBe('/v1/messages/'+r.json().id);
    const query=await app.inject({method:'GET',url:r.headers.location as string,headers});expect(query.statusCode).toBe(200);conforms('MessageStatus',query.json());
  });
  it('reports the actual token refill wait, while replay bypasses the quota',async()=>{
    const f=fixture();const request={method:'POST' as const,url:'/v1/messages',headers:f.headers,payload:event};
    expect((await f.app.inject(request)).statusCode).toBe(202);
    const limited=await f.app.inject({...request,headers:{...f.headers,'idempotency-key':'second'}});
    expect(limited.statusCode).toBe(429);expect(limited.headers['retry-after']).toBe('60');
    expect((await f.app.inject(request)).statusCode).toBe(200);
    f.advance(30500);
    expect((await f.app.inject({...request,headers:{...f.headers,'idempotency-key':'second'}})).headers['retry-after']).toBe('30');
  });
  it('returns a tombstone message ID for 410 and preserves 409 for changed content',async()=>{
    const f=fixture();const result=f.hub.submit('app','old',{...event,expires_in_seconds:1}); f.advance(2000);await f.hub.tick();
    f.hub.store.prune(8*86400000,7*86400000);
    const request={method:'POST' as const,url:'/v1/messages',headers:{...f.headers,'idempotency-key':'old'},payload:{...event,expires_in_seconds:1}};
    const r=await f.app.inject(request);expect(r.statusCode).toBe(410);expect(r.json().error.message_id).toBe(result.id);conforms('Error',r.json());
    expect((await f.app.inject({...request,payload:{...event,body:'changed',expires_in_seconds:1}})).statusCode).toBe(409);
  });
  it('maps payload limits and stopping state to documented errors',async()=>{
    const f=fixture();const large=await f.app.inject({method:'POST',url:'/v1/messages',headers:f.headers,payload:{...event,body:'x'.repeat(66000)}});
    expect(large.statusCode).toBe(413);expect(large.json().error.code).toBe('payload_too_large');conforms('Error',large.json());
    f.hub.stop();const ready=await f.app.inject('/health/ready');expect(ready.statusCode).toBe(503);conforms('Health',ready.json());
    const stopped=await f.app.inject({method:'POST',url:'/v1/messages',headers:f.headers,payload:event});expect(stopped.statusCode).toBe(503);conforms('Error',stopped.json());
  });
});
it('keeps the standalone OpenAPI artifact reproducible from the runtime message and response schemas',()=>{
  const artifact=JSON.parse(readFileSync(new URL('../docs/openapi.json',import.meta.url),'utf8'));
  expect(artifact).toEqual(buildOpenApi());expect(artifact.openapi).toBe('3.1.0');
  expect(Object.keys(artifact.paths)).toEqual(['/v1/messages','/v1/messages/{id}','/health/live','/health/ready','/metrics']);
  expect(artifact.paths['/metrics'].get.security).toEqual([{ MetricsToken: [] }]);
  expect(artifact.components.schemas.MessageInput.required).toEqual(['type','title','body']);
});
