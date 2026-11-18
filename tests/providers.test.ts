import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { parseConfig } from '../src/config.js';
import { prepareDelivery, sendDelivery } from '../src/providers.js';
import { normalize } from '../src/message.js';

describe('configuration-first delivery providers', () => {
  it('maps a configured HTTP request and injects secrets only when sending', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notify-provider-'));
    const requests: any[] = [];
    const credentialProbe = ['test', 'credential', 'value'].join('-');
    const server = createServer((req, res) => {
      let body = ''; req.on('data', x => body += x); req.on('end', () => {
        requests.push({ headers: req.headers, body: JSON.parse(body) });
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ code: requests.length === 1 ? 1002 : 0, data: { id: 'receipt-example' } }));
      });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    try {
      const address = server.address() as { port: number };
      writeFileSync(join(dir, 'token'), 'a'.repeat(64));
      writeFileSync(join(dir, 'secret'), JSON.stringify({ api_key: credentialProbe }));
      const extra = parse(readFileSync(new URL('../examples/http-provider.example.yaml', import.meta.url), 'utf8'));
      extra.providers['example-http'].request.url = `http://127.0.0.1:${address.port}/push`;
      extra.destinations['example-target'].credential_file = './secret';
      const config = parseConfig({ ...extra, sources: { agent_runner: { token_hash_file: './token', allowed_destinations: ['example-target'] } } }, dir);
      const msg = normalize({ type: 'agent.run.failed', title: 'Hello', body: 'Body', extensions: { 'com.example.private': { value: 'private-probe' } } });
      const prepared = prepareDelivery(config, 'example-target', msg, 'msg_test', 'del_test', {});
      expect(JSON.stringify(prepared)).not.toContain(credentialProbe);
      expect(JSON.stringify(prepared)).not.toContain('private-probe');
      const task = { id: 'del_test', ...prepared };
      expect(await sendDelivery(config, task)).toMatchObject({ kind: 'retryable', code: 'provider_rate_limited' });
      expect(await sendDelivery(config, task)).toMatchObject({ kind: 'accepted', providerMessageId: 'receipt-example' });
      expect(requests[0].headers['x-api-key']).toBe(credentialProbe);
      expect(requests[0].body).toEqual({ subject: 'Hello', text: 'Body', target: 'sample-inbox', urgent: false });
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); }
  });
  it('renders realistic Bark IDs within APNs limits and classifies business errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'notify-bark-'));
    try {
      writeFileSync(join(dir, 'token'), 'a'.repeat(64)); writeFileSync(join(dir, 'key'), 'exampleBarkKey123');
      const config = parseConfig({ sources: { app: { token_hash_file: './token', allowed_destinations: ['device'] } }, destinations: { device: { provider: 'bark', identity_version: '1', credential_file: './key', options: { archive: true } } }, routes: [] }, dir);
      const prepared = prepareDelivery(config, 'device', normalize({ type: 'agent.run.completed', title: 'Example', body: 'Body' }), 'msg_example', 'del_' + 'a'.repeat(64), {});
      let body: any;
      const fakeFetch = async (_url: any, options: any) => { body = JSON.parse(options.body); return new Response(JSON.stringify({ code: 500, message: 'push failed: InvalidCollapseId' }), { status: 500 }); };
      expect(await sendDelivery(config, { id: 'del_example', ...prepared }, fakeFetch as typeof fetch)).toEqual({ kind: 'permanent_failure', code: 'invalid_collapse_id', httpStatus: 500 });
      expect(Buffer.byteLength(body.id)).toBeLessThanOrEqual(64);
      expect(body.isArchive).toBe('1'); expect(body).not.toHaveProperty('ttl');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('rejects executable mapping, dangerous headers and undeclared secret references', () => {
    const dir = mkdtempSync(join(tmpdir(), 'notify-config-'));
    try {
      writeFileSync(join(dir, 'token'), 'a'.repeat(64)); writeFileSync(join(dir, 'secret'), '{"api_key":"example"}');
      const sample = parse(readFileSync(new URL('../examples/http-provider.example.yaml', import.meta.url), 'utf8'));
      sample.destinations['example-target'].credential_file = './secret';
      sample.sources = { agent_runner: { token_hash_file: './token', allowed_destinations: ['example-target'] } };
      const bad = structuredClone(sample); bad.providers['example-http'].request.headers.Host = { literal: 'elsewhere' };
      expect(() => parseConfig(bad, dir)).toThrow();
      const script = structuredClone(sample); script.providers['example-http'].request.body.text = { eval: 'process.env' };
      expect(() => parseConfig(script, dir)).toThrow();
      const secret = structuredClone(sample); secret.providers['example-http'].request.headers['X-Api-Key'] = { secret: 'unknown' };
      expect(() => parseConfig(secret, dir)).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

it('rejects oversized Server酱 content during preparation', () => {
  const dir=mkdtempSync(join(tmpdir(),'notify-serverchan-size-'));
  try {
    writeFileSync(join(dir,'hash'),'a'.repeat(64));writeFileSync(join(dir,'key'),'exampleKey');
    const config=parseConfig({sources:{app:{token_hash_file:'./hash',allowed_destinations:['inbox']}},destinations:{inbox:{provider:'serverchan',identity_version:'1',credential_file:'./key',options:{}}},routes:[]},dir);
    const message=normalize({type:'agent.run.failed',title:'Example',body:'界'.repeat(12000)});
    expect(()=>prepareDelivery(config,'inbox',message,'msg_example','del_example',{})).toThrow(/unsupported_content/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
