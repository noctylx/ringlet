import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadConfig, parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { initConfig } from '../src/init.js';
import { normalize } from '../src/message.js';
import { prepareDelivery, sendDelivery } from '../src/providers.js';

let directory: string;
let mockUrl: string;
let reply: object;
const requests: { url: string | undefined; body: unknown }[] = [];
const server = createServer((request, response) => {
  let data = '';
  request.on('data', chunk => { data += chunk; });
  request.on('end', () => {
    requests.push({ url: request.url, body: JSON.parse(data) });
    response.writeHead(200, { 'Content-Type': 'application/json', 'Retry-After': '12' });
    response.end(JSON.stringify(reply));
  });
});

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ringlet-bot-'));
  requests.length = 0;
  reply = { code: 0 };
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');
  mockUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(directory, 'hash'), 'a'.repeat(64));
});

afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

const message = { type: 'agent.run.completed', title: '文档整理完成', body: 'A synthetic event.', url: 'http://127.0.0.1:8787/example' };
const expectedBody = { msg_type: 'text', content: { text: `${message.title}\n\n${message.body}\n\n${message.url}` } };

function writeCredential(path: string, signingSecret?: string) {
  writeFileSync(join(directory, 'robot.json'), JSON.stringify({ webhook_url: `${mockUrl}/${path}`, signing_secret: signingSecret }));
}

function configFor(provider: string) {
  return {
    storage: { path: './queue.sqlite' },
    sources: { agent_runner: { token_hash_file: './hash', allowed_destinations: ['robot'] } },
    destinations: { robot: { provider, identity_version: '1', credential_file: './robot.json' } },
    routes: [{ id: 'robot', match: { source: 'agent_runner' }, send_to: ['robot'] }],
  };
}

it.each(['feishu-bot', 'lark-bot'])('sends an ordinary message through the queue to %s without snapshotting its URL', async provider => {
  const hookPath = 'synthetic-webhook-path';
  writeCredential(hookPath);
  const hub = createHub(parseConfig(configFor(provider), directory));
  try {
    const { id } = hub.submit('agent_runner', 'robot-run', { ...message, metadata: { restricted: 'local-only-metadata' } });
    const queued = JSON.stringify(hub.store.db.prepare('SELECT prepared_json, transport_json FROM deliveries').get());
    expect(queued).not.toContain(hookPath);
    expect(queued).not.toContain('local-only-metadata');
    await hub.tick();
    expect(hub.get('agent_runner', id)?.status).toBe('accepted');
    expect(requests).toEqual([{ url: `/${hookPath}`, body: expectedBody }]);
  } finally {
    hub.close();
  }
});

it('signs with each attempt’s time and re-reads rotated credentials', async () => {
  const firstSecret = 'local-fixture-signing-secret';
  writeCredential('first-hook', firstSecret);
  const config = parseConfig(configFor('lark-bot'), directory);
  const task = { id: 'del_fixture', ...prepareDelivery(config, 'robot', normalize(message), 'msg_fixture', 'del_fixture', {}) };
  expect(JSON.stringify(task)).not.toContain(firstSecret);
  expect(JSON.stringify(task)).not.toContain('first-hook');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
  reply = { code: 11232 };
  expect(await sendDelivery(config, task)).toMatchObject({ kind: 'retryable', code: 'provider_rate_limited', retryAfterMs: 12000 });
  writeCredential('rotated-hook', 'local-rotated-signing-secret');
  clock.mockReturnValue(1700000001000);
  reply = { StatusCode: 0 };
  expect(await sendDelivery(config, task)).toMatchObject({ kind: 'accepted' });
  expect(requests).toEqual([
    { url: '/first-hook', body: { ...expectedBody, timestamp: '1700000000', sign: 'C+Py+S+emirv7FNb6kTSI/DBD94xmv+6//a5sYYj+xw=' } },
    { url: '/rotated-hook', body: { ...expectedBody, timestamp: '1700000001', sign: 'YBH640a31CJ1qwvmkswCjIfSFCT1KEFa8UNSK0zfiO4=' } },
  ]);
  reply = { code: 19021, StatusCode: 0, msg: 'fixture response detail' };
  const result = await sendDelivery(config, task);
  expect(result).toEqual({ kind: 'permanent_failure', code: 'invalid_credentials', httpStatus: 200 });
  writeFileSync(join(directory, 'robot.json'), '{"webhook_url":"file:///foo"}');
  expect(await sendDelivery(config, task)).toEqual({ kind: 'permanent_failure', code: 'credential_unavailable' });
  expect(requests).toHaveLength(3);
});

it('rejects oversized rendered JSON before enqueue and malformed credentials before startup', () => {
  writeCredential('robot');
  const config = parseConfig(configFor('feishu-bot'), directory);
  const hub = createHub(config);
  try {
    const verbose = { ...message, body: '\\'.repeat(11000) };
    expect(() => hub.submit('agent_runner', 'oversized', verbose)).toThrow(/unsupported_content/);
    expect(hub.store.db.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 0 });
  } finally {
    hub.close();
  }
  for (const value of [{}, { webhook_url: `${mockUrl}/fixture#fragment` }, { webhook_url: `${mockUrl}/fixture`, signing_secret: '  ' }]) {
    writeFileSync(join(directory, 'robot.json'), JSON.stringify(value));
    expect(() => parseConfig(configFor('feishu-bot'), directory)).toThrow();
  }
});

it('delivers the three sample Agent event types with a freshly initialized config', async () => {
  const path = join(directory, 'config.local.yaml');
  initConfig(path, `${mockUrl}/webhook`, 8787);
  const hub = createHub(loadConfig(path));
  try {
    const types = ['agent.run.completed', 'agent.run.failed', 'agent.notification'];
    const ids = types.map(type => hub.submit('agent_runner', type, { ...message, type }).id);
    expect(() => hub.submit('agent_runner', 'unconfigured', { ...message, type: 'sample.other' })).toThrow(/no_route/);
    await hub.tick();
    for (const id of ids) expect(hub.get('agent_runner', id)?.status).toBe('accepted');
    expect(requests).toHaveLength(types.length);
    for (const type of types) expect(requests).toContainEqual({
      url: '/webhook', body: expect.objectContaining({ message: expect.objectContaining({ type }) }),
    });
  } finally {
    hub.close();
  }
});
