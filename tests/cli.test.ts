import { it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { createApp } from '../src/app.js';
const installedCli = process.env.RINGLET_TEST_CLI;
const sourceCli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');
const command = (args: string[], cwd: string) => spawn(
  installedCli ?? process.execPath,
  installedCli ? args : ['--import', tsx, sourceCli, ...args],
  { cwd, stdio: ['ignore', 'pipe', 'pipe'] },
);
async function run(args: string[], cwd: string) {
  const child = command(args, cwd); let output = ''; child.stdout!.on('data', b => output += b); child.stderr!.on('data', b => output += b);
  const [code] = await once(child, 'close'); return { code, output };
}
async function ready(child: ChildProcess) {
  return new Promise<void>((resolve, reject) => {
    let output = ''; const timeout = setTimeout(() => reject(new Error('CLI startup timeout: ' + output)), 5000);
    child.stdout!.on('data', b => { output += b; if (output.includes('"event":"ready"')) { clearTimeout(timeout); resolve(); } });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error('CLI exited before ready: ' + output)); });
  });
}
it('lists recent messages by source, time and type, keeping partial failures visible by destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-history-'));
  const sources = ['agent', 'nas', 'ci'];
  for (const id of sources) writeFileSync(join(dir, id), createHash('sha256').update(id).digest('hex'));
  const config = join(dir, 'config.local.yaml');
  writeFileSync(config, JSON.stringify({
    sources: Object.fromEntries(sources.map(id => [id, { token_hash_file: id, allowed_destinations: ['team', 'phone'] }])),
    destinations: Object.fromEntries(['team', 'phone'].map(id => [id, {
      provider: 'webhook', identity_version: '1', options: { url: `https://${id}.example.com` },
    }])),
    routes: [
      { id: 'personal', match: { source: 'agent' }, send_to: ['phone'] },
      { id: 'backup', match: { source: 'nas' }, send_to: ['phone', 'team'] },
      { id: 'build', match: { source: 'ci' }, send_to: ['team'] },
    ],
  }));
  let now = Date.now() - 7200000;
  const hub = createHub(loadConfig(config), {
    now: () => now,
    send: async task => task.destination_id === 'phone' ? { kind: 'accepted' } : { kind: 'permanent_failure', code: 'provider_rejected' },
  });
  const message = { title: 'private-title', body: 'private-body', metadata: { host: 'private-host' } };
  try {
    const agent = hub.submit('agent', 'same', { ...message, type: 'agent.notification' });
    await hub.tick();
    now += 7100000;
    const since = new Date(now).toISOString();
    const event = { ...message, type: 'backup.failed' };
    const backup = hub.submit('nas', 'same', event);
    expect(hub.submit('nas', 'same', event)).toEqual({ id: backup.id, duplicate: true });
    await hub.tick();
    now++;
    const ci = hub.submit('ci', 'same', { ...message, type: 'build.failed' });
    await hub.tick();
    async function list(...args: string[]) {
      const result = await run(['list', ...args], dir);
      expect(result.code, result.output).toBe(0);
      expect(result.output).not.toMatch(/private-|example\.com|same/);
      return JSON.parse(result.output).messages;
    }
    expect(await list('--limit', '1')).toEqual([expect.objectContaining({ id: ci.id, status: 'failed' })]);
    expect(await list('--since', '1h', '--source', 'nas', '--type', event.type, '--status', 'partial',
      '--destination', 'team', '--delivery-status', 'failed')).toEqual([{
      id: backup.id, source: 'nas', type: event.type, created_at: since, status: 'partial',
      deliveries: [{ destination: 'phone', status: 'accepted' }, { destination: 'team', status: 'failed', last_error_code: 'provider_rejected' }],
    }]);
    expect(await list('--destination', 'phone', '--delivery-status', 'failed')).toEqual([]);
    expect(await list('--until', since)).toEqual([expect.objectContaining({ id: agent.id })]);
    expect(await list('--since', since, '--type', 'agent.notification')).toEqual([]);
    const summary = await run(['stats'], dir);
    expect(summary.code).toBe(0);
    expect(JSON.parse(summary.output)).toMatchObject({
      messages: { count: 3 }, queue: { active: 0, oldest_wait_seconds: 0 },
      failures: [{ status: 'failed', code: 'provider_rejected', count: 2 }],
    });
    expect(summary.output).not.toMatch(/private-|example\.com|agent\.notification/);
    for (const args of [['--limit', '0'], ['--limit', '501'], ['--since', 'bad'], ['--status', 'bad'], ['--since', '1h', '--until', '2h']]) {
      expect((await run(['list', ...args], dir)).output).toContain('invalid_list_arguments');
    }
  } finally {
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
it('explains routing and provider limits without opening the queue or exposing input and credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-explain-'));
  const configPath = join(dir, 'config.local.yaml');
  writeFileSync(join(dir, 'token'), createHash('sha256').update('test').digest('hex'));
  writeFileSync(join(dir, 'key'), 'private-key');
  writeFileSync(join(dir, 'robot'), JSON.stringify({ webhook_url: 'https://example.com/private-url' }));
  const ids = ['phone', 'inbox', 'bot', 'hook'];
  writeFileSync(configPath, JSON.stringify({
    sources: { nas: { token_hash_file: 'token', allowed_destinations: ids } },
    destinations: {
      phone: { provider: 'bark', identity_version: '1', credential_file: 'key' },
      inbox: { provider: 'serverchan', identity_version: '1', credential_file: 'key' },
      bot: { provider: 'feishu-bot', identity_version: '1', credential_file: 'robot' },
      hook: { provider: 'webhook', identity_version: '1', options: { url: 'https://example.com/private-url' } },
    },
    routes: [
      { id: 'first', match: { type: 'backup.failed', tags_all: ['night'], metadata: { attempt: 2 } }, send_to: ids, presentation: { group: 'private-first' } },
      { id: 'overlap', match: { source: 'nas', severity: 'error' }, send_to: ['phone'], presentation: { group: 'private-second' } },
      { id: 'wrong', match: { type: 'backup.failed', tags_all: ['archive'], metadata: { attempt: '2' } }, send_to: ['hook'] },
    ],
  }));
  const event = { type: 'backup.failed', title: 'private-title'.repeat(4), body: 'private-body', subtitle: 'private-subtitle',
    tags: ['night'], severity: 'error', metadata: { attempt: 2, note: 'private-note' } };
  async function explain(input: unknown, code: number, ...args: string[]) {
    writeFileSync(join(dir, 'event.json'), JSON.stringify(input));
    const result = await run(['route', 'explain', '--file', 'event.json', ...args], dir);
    expect(result.code, result.output).toBe(code);
    expect(result.output).not.toMatch(/private-|example\.com|night/);
    expect(existsSync(join(dir, 'data'))).toBe(false);
    return JSON.parse(result.output);
  }
  try {
    const preview = await explain(event, 0, '--source', 'nas');
    expect(preview).toMatchObject({ source: 'nas', status: 'matched', rules: [
      { id: 'first', matched: true }, { id: 'overlap', matched: true },
      { id: 'wrong', matched: false, checks: { type: true, tags_all: false, metadata: false } },
    ] });
    expect(preview.destinations).toHaveLength(4);
    expect(preview.destinations[0]).toMatchObject({ destination: 'phone', rules: ['first', 'overlap'], presentation_rule: 'first' });
    expect(preview.destinations[1].warnings).toEqual(expect.arrayContaining(['title_truncated_32_codepoints', 'ignored_subtitle']));
    expect(preview.destinations[3].warnings).toContain('filtered_metadata');
    const oversized = { ...event, body: '中'.repeat(11000) };
    const rejected = await explain(oversized, 1);
    expect(rejected.error.code).toBe('unsupported_content');
    expect(rejected.destinations[1].reason).toBe('serverchan_desp_over_32768_bytes');
    expect(rejected.destinations[2].reason).toBe('robot_payload_over_20000_bytes');
    expect((await explain({ ...event, severity: 'info', tags: [] }, 1)).error.code).toBe('no_route');
    expect((await explain(event, 1, '--source', 'missing')).error.code).toBe('unknown_source');
    const hub = createHub(loadConfig(configPath));
    try {
      expect(() => hub.submit('nas', 'preview', oversized)).toThrow('unsupported_content');
      const { id } = hub.submit('nas', 'preview', event);
      expect(hub.get('nas', id)?.deliveries.map(d => d.destination)).toEqual(ids.slice().sort());
      expect(hub.store.claim(Date.now(), ['phone'], 30000)?.prepared.group).toBe('private-first');
    } finally { hub.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 15000);

it('validates channel templates and reports safe setup errors without leaving partial files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-template-'));
  try {
    const secret = 'private-value';
    writeFileSync(join(dir, 'bad.json'), `{"webhook_url":"${secret}"}`);
    for (const [args, code] of [
      [['--template', 'other'], 'invalid_template'],
      [['--source', 'Invalid!'], 'invalid_source'],
      [['--provider', 'bark'], 'missing_credential_file'],
      [['--provider', 'serverchan', '--credential-file', 'missing'], 'credential_unavailable'],
      [['--provider', 'feishu-bot', '--credential-file', 'bad.json'], 'invalid_robot_credentials'],
      [['--provider', 'lark-bot', '--webhook-url', 'https://example.com'], 'invalid_init_arguments'],
      [['--provider', 'webhook', '--record-only'], 'invalid_init_arguments'],
    ] as const) {
      const result = await run(['init', ...args], dir);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.output).error.code).toBe(code);
      expect(result.output).not.toContain(secret);
      expect(readdirSync(dir)).toEqual(['bad.json']);
    }
    writeFileSync(join(dir, 'config.local.yaml'), `${secret}: 1`);
    expect((await run(['config', 'check'], dir)).output).toBe('{"error":{"code":"unknown_config_field"}}\n');
    writeFileSync(join(dir, 'config.local.yaml'), `${secret}: [`);
    expect((await run(['config', 'check'], dir)).output).toBe('{"error":{"code":"invalid_yaml"}}\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);

it('tests a generic source through the running service and reports both accepted and rejected robot requests', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-test-cli-'));
  const requests: unknown[] = [];
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.end(JSON.stringify({ code: requests.length === 1 ? 0 : 19024, msg: 'private-response' }));
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = (portProbe.address() as any).port;
  await new Promise<void>(resolve => portProbe.close(() => resolve()));
  let child: ChildProcess | undefined;
  try {
    mkdirSync(join(dir, 'local'));
    const path = join(dir, 'local', 'config.yaml');
    const endpoint = `http://127.0.0.1:${(receiver.address() as any).port}/private-url`;
    writeFileSync(join(dir, 'robot.json'), JSON.stringify({ webhook_url: endpoint }));
    const options = ['--config', path];
    const init = await run(['init', ...options, '--template', 'generic', '--source', 'nas', '--port', String(port),
      '--provider', 'feishu-bot', '--credential-file', 'robot.json'], dir);
    expect(init.code, init.output).toBe(0);
    expect(init.output + readFileSync(path, 'utf8')).not.toContain(endpoint);
    expect(loadConfig(path).routes[0].match).toEqual({ source: 'nas' });
    child = command(['serve', ...options], dir);
    await ready(child);
    const test = ['test', ...options, '--key', 'test-1'];
    const sent = await run(test, dir);
    expect(sent.code, sent.output).toBe(0);
    const result = JSON.parse(sent.output);
    expect(result).toMatchObject({ status: 'accepted', deliveries: [{ destination: 'feishu-bot', attempts: 1 }] });
    expect(JSON.parse((await run(test, dir)).output)).toMatchObject({ id: result.id, duplicate: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ msg_type: 'text', content: { text: expect.stringContaining('Ringlet') } });
    const failed = await run(['test', ...options, '--type', 'backup.failed'], dir);
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.output)).toMatchObject({ status: 'failed', deliveries: [{ last_error: { code: 'provider_rejected' } }] });
    expect(sent.output + failed.output).not.toContain('private-');
    expect(requests).toHaveLength(2);
  } finally {
    if (child && child.exitCode === null) {
      const ended = once(child, 'exit');
      child.kill('SIGTERM');
      await ended;
    }
    receiver.closeAllConnections();
    await new Promise<void>(resolve => receiver.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);

it('collects a notification locally with no outbound requests or delivery attempts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-record-'));
  const config = join(dir, 'config.local.yaml');
  try {
    const init = await run(['init', '--record-only', '--source', 'nas'], dir);
    expect(init.code, init.output).toBe(0);
    expect(loadConfig(config).destinations).toEqual({});
    const input = { type: 'backup.completed', title: 'private-title', body: 'private-body' };
    writeFileSync(join(dir, 'event.json'), JSON.stringify(input));
    const preview = await run(['route', 'explain', '--file', 'event.json'], dir);
    expect(preview.code, preview.output).toBe(0);
    expect(JSON.parse(preview.output)).toMatchObject({ record_only: true, destinations: [] });
    let sent = 0;
    const hub = createHub(loadConfig(config), { send: async () => { sent++; return { kind: 'accepted' }; } });
    const app = createApp(hub);
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      writeFileSync(config, readFileSync(config, 'utf8').replace('port: 8787', `port: ${new URL(address).port}`));
      const result = await run(['test', '--type', input.type], dir);
      expect(result.code, result.output).toBe(0);
      const { id } = JSON.parse(result.output);
      await hub.tick();
      expect(sent).toBe(0);
      const history = await run(['list', '--status', 'recorded'], dir);
      expect(JSON.parse(history.output).messages).toEqual([expect.objectContaining({ id, status: 'recorded', deliveries: [] })]);
      const inspection = await run(['inspect', id], dir);
      expect(JSON.parse(inspection.output)).toMatchObject({ message: { id, status: 'recorded' }, deliveries: [], attempts: [] });
      const stats = await run(['stats'], dir);
      expect(JSON.parse(stats.output)).toMatchObject({ messages: { count: 1, recorded: 1 }, deliveries: [], queue: { active: 0 }, failures: [] });
    } finally { await app.close(); hub.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);

it('requeues only a failed delivery offline and audits its new round against the original snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ringlet-retry-'));
  const configFile = join(dir, 'config.local.yaml');
  const requests: { path: string; body: unknown }[] = [];
  let repaired = false;
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url!, body: JSON.parse(body) });
    res.writeHead(req.url === '/second' && !repaired ? 400 : 204).end();
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const base = `http://127.0.0.1:${(receiver.address() as any).port}`;
  writeFileSync(join(dir, 'hash'), createHash('sha256').update('sample').digest('hex'));
  const raw = {
    sources: { ci: { token_hash_file: 'hash', allowed_destinations: ['first', 'second'] } },
    destinations: Object.fromEntries(['first', 'second'].map(id => [id, {
      provider: 'webhook', identity_version: '1', options: { url: `${base}/${id}` },
    }])),
    routes: [{ id: 'all', match: {}, send_to: ['first', 'second'] }],
  };
  const message = { type: 'ci.failed', title: 'private-title', body: 'private-body' };
  writeFileSync(configFile, JSON.stringify(raw));
  let hub = createHub(loadConfig(configFile));
  try {
    const { id } = hub.submit('ci', 'original', message);
    await hub.tick();
    const state = hub.get('ci', id)!;
    expect(state.status).toBe('partial');
    const [accepted, failed] = state.deliveries;
    const retry = ['retry', failed.id, '--reason', 'receiver_fixed'];
    expect((await run(retry, dir)).output).toContain('instance_locked');
    hub.close();
    expect((await run(['retry', failed.id], dir)).output).toContain('retry_reason_required');
    expect((await run(['retry', accepted.id, '--reason', 'receiver_fixed'], dir)).output).toContain('delivery_not_failed');
    writeFileSync(configFile, JSON.stringify({ ...raw, routes: [] }));
    repaired = true;
    const result = await run(retry, dir);
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toMatch(/private-|http:|receiver_fixed/);
    expect(JSON.parse(result.output)).toMatchObject({
      message_id: id, delivery_id: failed.id, destination_id: 'second', status: 'pending', round: 1,
    });
    expect((await run(retry, dir)).output).toContain('delivery_not_failed');
    expect(requests).toHaveLength(2);
    const inspection = await run(['inspect', id], dir);
    expect(inspection.output).not.toMatch(/private-|http:/);
    expect(JSON.parse(inspection.output)).toMatchObject({
      message: { status: 'pending', terminal_at: null },
      admin_actions: [{
        action: 'retry', reason: 'receiver_fixed', delivery_id: failed.id,
        before: { status: 'failed', round: 0, last_error_code: 'provider_rejected' },
        after: { status: 'pending', round: 1 },
      }],
    });
    hub = createHub(loadConfig(configFile));
    expect(hub.submit('ci', 'original', message)).toEqual({ id, duplicate: true });
    await hub.tick();
    expect(requests.filter(r => r.path === '/first')).toHaveLength(1);
    const second = requests.filter(r => r.path === '/second');
    expect(second).toHaveLength(2);
    expect(second[1]).toEqual(second[0]);
    expect(hub.get('ci', id)).toMatchObject({
      status: 'accepted', expires_at: state.expires_at,
      deliveries: [{ id: accepted.id, attempts: 1 }, { id: failed.id, attempts: 2, deadline_at: failed.deadline_at }],
    });
    const final = JSON.parse((await run(['inspect', id], dir)).output);
    expect(final.message.terminal_at).toBeTypeOf('number');
    expect(final.deliveries[1]).toMatchObject({ round: 1, round_attempt_count: 1 });
    expect(final.attempts.filter((row: { delivery_id: string }) => row.delivery_id === failed.id)).toMatchObject([
      { round: 0, attempt_no: 1, outcome: 'permanent_failure' },
      { round: 1, attempt_no: 2, outcome: 'accepted' },
    ]);
    expect(JSON.parse((await run(['stats'], dir)).output).failures).toEqual([]);
  } finally {
    hub.close();
    receiver.closeAllConnections();
    await new Promise<void>(resolve => receiver.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}, 25000);

it('rejects invalid init options and preserves existing config or secrets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ringlet-init-'));
  try {
    for (const [option, value, code] of [
      ['--port', '65536', 'invalid_port'],
      ['--webhook-url', 'file:///tmp/example', 'invalid_webhook_url'],
    ]) {
      const result = await run(['init', option, value], directory);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.output).error.code).toBe(code);
    }
    expect(readdirSync(directory)).toEqual([]);

    const config = join(directory, 'config.local.yaml');
    writeFileSync(config, 'existing configuration');
    expect((await run(['init'], directory)).output).toContain('init_path_exists');
    expect(readFileSync(config, 'utf8')).toBe('existing configuration');
    expect(existsSync(join(directory, 'secrets'))).toBe(false);

    const secrets = join(directory, 'secrets');
    mkdirSync(secrets);
    writeFileSync(join(secrets, 'source-token'), 'existing token');
    expect((await run(['init', '--config', 'another.yaml'], directory)).output).toContain('init_path_exists');
    expect(readFileSync(join(secrets, 'source-token'), 'utf8')).toBe('existing token');
    expect(existsSync(join(directory, 'another.yaml'))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 10000);

it('validates direct send arguments and rejects mixing them with a file', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ringlet-send-'));
  const type = ['--type', 'agent.run.completed'];
  const title = ['--title', 'CLI example'];
  const body = ['--body', 'Example body'];
  const message = [...type, ...title, ...body];
  const token = ['--token-file', 'missing-token'];
  const cases = [
    { args: [...title, ...body, ...token], error: 'type_title_body_required' },
    { args: [...type, ...body, ...token], error: 'type_title_body_required' },
    { args: [...type, ...title, ...token], error: 'type_title_body_required' },
    { args: message, error: 'token_file_required' },
    { args: ['--type', 'Agent!', ...title, ...body, ...token], error: 'invalid_message' },
    { args: [...type, '--title', ' ', ...body, ...token], error: 'invalid_message' },
    { args: [...type, ...title, '--body', '', ...token], error: 'invalid_message' },
    { args: [...message, '--severity', 'debug', ...token], error: 'invalid_message' },
    { args: [...message, '--tag', '', ...token], error: 'invalid_message' },
    ...[type, title, body, ['--severity', 'info'], ['--tag', 'agent']].map(option => ({
      args: ['--file', 'missing-message.json', ...option, ...token],
      error: 'send_file_conflicts_with_message_options',
    })),
  ];
  try {
    for (const { args, error } of cases) {
      const result = await run(['send', '--url', 'http://127.0.0.1:0', ...args], directory);
      expect.soft(result, args.join(' ')).toEqual({ code: 1, output: `${JSON.stringify({ error: { code: error } })}\n` });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

it('initializes from an empty directory, delivers over HTTP, and recovers its process lock after crash', async () => {
  const dir = mkdtempSync(join(tmpdir(),'notify-cli-')); const children: ChildProcess[] = [];
  const requests: any[] = [];
  const receiver = createServer((req,res) => { let text = ''; req.on('data', b => text += b); req.on('end', () => { requests.push(JSON.parse(text)); res.writeHead(204).end(); }); });
  const portProbe = createServer();
  await new Promise<void>((resolve,reject) => { receiver.once('error',reject); receiver.listen(0,'127.0.0.1',resolve); });
  await new Promise<void>((resolve,reject) => { portProbe.once('error',reject); portProbe.listen(0,'127.0.0.1',resolve); });
  const port = (portProbe.address() as any).port; const receiverPort = (receiver.address() as any).port;
  await new Promise<void>(r => portProbe.close(() => r()));
  try {
    const initialized = await run(['init', '--port', String(port), '--webhook-url', `http://127.0.0.1:${receiverPort}/notify`], dir);
    expect(initialized.code, initialized.output).toBe(0);
    const { status, config, token_file, token_hash_file } = JSON.parse(initialized.output);
    expect(status).toBe('initialized');
    const token = readFileSync(token_file, 'utf8').trim();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(initialized.output).not.toContain(token);
    expect(readFileSync(token_hash_file, 'utf8').trim()).toBe(createHash('sha256').update(token).digest('hex'));
    if (process.platform !== 'win32') {
      for (const path of [config, token_file, token_hash_file]) expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'secrets')).mode & 0o777).toBe(0o700);
    }
    const message = { type: 'agent.run.completed', title: 'CLI example', body: 'Example body', severity: 'warning', tags: ['agent', 'local'] };
    writeFileSync(join(dir, 'message.json'), JSON.stringify(message));

    expect((await run(['config', 'check'], dir)).code).toBe(0);
    const child = command(['serve'], dir); children.push(child); await ready(child);
    const blocked = await run(['serve'], dir); expect(blocked.code).not.toBe(0); expect(blocked.output).toContain('instance_locked');
    const sendArgs = ['send', '--url', `http://127.0.0.1:${port}`, '--token-file', 'secrets/source-token', '--key', 'cli-test'];
    const directArgs = [...sendArgs, '--type', message.type, '--title', message.title,
      '--severity', message.severity, '--tag', 'local', '--tag', 'agent'];
    const originalArgs = [...directArgs, '--body', message.body];
    const sent = await run(originalArgs, dir);
    expect(sent.code, sent.output).toBe(0);
    const { id, duplicate } = JSON.parse(sent.output);
    expect(duplicate).toBe(false);
    let state: any;
    for (let i=0;i<30;i++) { state = await (await fetch(`http://127.0.0.1:${port}/v1/messages/${id}`,{ headers: { authorization:`Bearer ${token}` } })).json(); if (state.status === 'accepted') break; await new Promise(r => setTimeout(r,100)); }
    expect(state.status).toBe('accepted');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ message_id: id, message });
    const inspection = await run(['inspect', id], dir); expect(inspection.code).toBe(0); expect(inspection.output).not.toContain('Example body');
    expect(JSON.parse(inspection.output).deliveries[0].status).toBe('accepted');
    const crashed = once(child,'exit'); child.kill('SIGKILL'); await crashed;
    const replacement = command(['serve'], dir); children.push(replacement); await ready(replacement);
    for (const args of [originalArgs, [...sendArgs, '--file', 'message.json']]) {
      const replay = await run(args, dir);
      expect(replay.code, replay.output).toBe(0);
      expect(JSON.parse(replay.output)).toMatchObject({ id, duplicate: true });
    }
    const conflict = await run([...directArgs, '--body', 'Changed body'], dir);
    expect(conflict.code).toBe(1);
    expect(JSON.parse(conflict.output).error.code).toBe('idempotency_conflict');
    const stats = await run(['stats'], dir);
    expect(stats.code, stats.output).toBe(0);
    expect(JSON.parse(stats.output)).toMatchObject({ messages: { count: 1 }, deliveries: [{ status: 'accepted', count: 1 }], queue: { active: 0 }, failures: [] });
    expect(requests).toHaveLength(1);
    const probe = await run(['test'], dir);
    expect(probe.code, probe.output).toBe(0);
    expect(requests[1].message.type).toBe('agent.notification');
    const stopped = once(replacement,'exit'); replacement.kill('SIGTERM'); expect((await stopped)[0]).toBe(0);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const ended=once(child,'exit'); child.kill('SIGKILL'); await ended; }
    receiver.closeAllConnections(); await new Promise<void>(r => receiver.close(() => r())); rmSync(dir,{recursive:true,force:true});
  }
},20000);
