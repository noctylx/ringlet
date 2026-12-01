import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseConfig } from '../src/config.js';
import { normalize } from '../src/message.js';
import { prepareDelivery, sendDelivery } from '../src/providers.js';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const sampleToken = 'ringlet-local-test-source';
const sampleAuthorization = 'Bearer fixture-relay-token';
const text = 'Example completed';
const sampleMessage = normalize({
  type: 'agent.run.completed', title: 'Sample agent', body: text,
  extensions: { 'com.example.private': { value: 'fixture-private' } },
});
const requests: { method?: string; url?: string; headers: IncomingHttpHeaders; body: unknown }[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(body) });
    const reply: Record<string, object> = {
      '/feishu': { code: 0 }, '/dingtalk': { errcode: 0 }, '/wecom': { errcode: 0 },
      '/telegram': { ok: true, result: { message_id: 42 } }, '/ntfy': { id: 'sample-receipt' },
      '/v1/messages': { id: 'msg_sample', duplicate: false },
    };
    res.writeHead(req.url === '/discord' ? 204 : req.url === '/v1/messages' ? 202 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply[req.url ?? '']));
  });
});
const dir = mkdtempSync(join(tmpdir(), 'ringlet-example-check-'));
let baseUrl: string;
const tokenFile = join(dir, 'token');

beforeAll(async () => {
  writeFileSync(tokenFile, sampleToken);
  writeFileSync(join(dir, 'hash'), createHash('sha256').update(sampleToken).digest('hex'));
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({ authorization: sampleAuthorization }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback TCP server');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

const notifyWorkflow = parse(read('examples/integrations/github-actions/workflow.example.yml'));
const workflowNotify = notifyWorkflow.jobs.notify.steps.find(({ run }: { run?: string }) => run?.includes('/notify.sh')).run;
const claudeHooks = JSON.parse(read('examples/integrations/claude-code/settings.example.json')).hooks;
const codexHooks = JSON.parse(read('examples/integrations/codex/hooks.example.json')).hooks;
const projectDir = fileURLToPath(root);

function run(command: string, args: string[], input = '') {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(command, args, {
      cwd: projectDir, timeout: 6000,
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, RINGLET_URL: baseUrl, RINGLET_TOKEN_FILE: tokenFile, RINGLET_RUN_ID: 'sample-run', GITHUB_RUN_ID: '123' },
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin!.end(input);
  });
}

describe.sequential('copyable provider and agent examples', () => {
  const providerCases = [
    ['feishu', {}, { msg_type: 'text', content: { text } }],
    ['dingtalk', {}, { msgtype: 'text', text: { content: text } }],
    ['wecom', {}, { msgtype: 'text', text: { content: text } }],
    ['telegram', { chat_id: '12345' }, { chat_id: '12345', text }],
    ['discord', {}, { content: text, allowed_mentions: { parse: [] } }],
    ['ntfy', { topic: 'sample-events' }, { topic: 'sample-events', title: 'Sample agent', message: text }],
  ] as const;

  it.each(providerCases)('renders the %s preset and accepts its local mock response', async (id, options, expectedBody) => {
    const { providers } = parse(read(`examples/providers/${id}.yaml`));
    expect(new URL(providers[id].request.url).hostname).toBe('127.0.0.1');
    providers[id].request.url = `${baseUrl}/${id}`;
    const config = parseConfig({ providers,
      sources: { app: { token_hash_file: './hash', allowed_destinations: [id] } },
      destinations: { [id]: { provider: id, identity_version: '1', credential_file: './credentials.json', options } },
      routes: [],
    }, dir);
    const message = ['feishu', 'dingtalk', 'wecom'].includes(id)
      ? normalize({ ...sampleMessage, extensions: { ...sampleMessage.extensions, 'com.example.robot_text': id === 'feishu' ? { text } : { content: text } } })
      : sampleMessage;
    const prepared = prepareDelivery(config, id, message, 'msg_sample', 'del_sample', {});
    expect(JSON.stringify(prepared)).not.toContain(sampleAuthorization);
    expect(JSON.stringify(prepared)).not.toContain('fixture-private');
    expect(await sendDelivery(config, { id: 'del_sample', ...prepared })).toMatchObject({ kind: 'accepted' });
    expect(requests.at(-1)).toMatchObject({ method: 'POST', url: `/${id}`, headers: { authorization: sampleAuthorization }, body: expectedBody });
    expect(requests.at(-1)?.body).toEqual(expectedBody);
  });

  it('loads the documented ntfy destination without credentials and sends a local request', async () => {
    const guide = read('examples/providers/README.md');
    const destinationBlock = guide.match(/```yaml\n([\s\S]*?)\n```/)?.[1];
    expect(destinationBlock).toBeDefined();
    const { destinations } = parse(destinationBlock!);
    const { providers } = parse(read('examples/providers/ntfy.yaml'));
    providers.ntfy.request.url = `${baseUrl}/ntfy`;
    const config = parseConfig({ providers, destinations,
      sources: { app: { token_hash_file: './hash', allowed_destinations: ['local-ntfy'] } }, routes: [],
    }, dir);
    const prepared = prepareDelivery(config, 'local-ntfy', sampleMessage, 'msg_example', 'del_example', {});
    expect(await sendDelivery(config, { ...prepared, id: 'del_example' })).toMatchObject({ kind: 'accepted' });
    expect(requests.at(-1)?.headers.authorization).toBeUndefined();
    expect(requests.at(-1)?.body).toEqual({ topic: 'sample-events', title: 'Sample agent', message: text });
    providers.ntfy.credentials_schema.required = ['authorization'];
    expect(() => parseConfig({ providers, destinations, routes: [] }, dir)).toThrow('invalid_provider_options_or_credentials');
  });

  const agentCases = [
    ['Claude Stop', ['-c', claudeHooks.Stop[0].hooks[0].command], { hook_event_name: 'Stop', session_id: 'sample-session', last_assistant_message: 'private output' }],
    ['Claude Notification', ['-c', claudeHooks.Notification[0].hooks[0].command], { hook_event_name: 'Notification', session_id: 'sample-session', notification_type: 'permission_prompt', message: 'private output' }],
    ['Codex Stop', ['-c', codexHooks.Stop[0].hooks[0].command], { hook_event_name: 'Stop', session_id: 'sample-session', turn_id: 'sample-turn', last_assistant_message: 'private output' }],
    ['GitHub Actions', ['-c', workflowNotify], null],
    ['cron', ['examples/integrations/cron/notify.sh', '2026-01-01'], null],
  ] as const;

  it.each(agentCases)('sends a valid, repeatable %s request to a local mock', async (name, args, event) => {
    const first = requests.length;
    for (let attempt = 0; attempt < 2; attempt++) {
      const output = await run('sh', [...args], JSON.stringify(event));
      if (name === 'Codex Stop') expect(JSON.parse(output)).toEqual({});
    }
    const pair = requests.slice(first);
    expect(pair).toHaveLength(2);
    expect(pair[1]).toEqual(pair[0]);
    const request = pair[0];
    expect(request).toMatchObject({ method: 'POST', url: '/v1/messages', headers: { authorization: `Bearer ${sampleToken}` } });
    expect(request.headers['idempotency-key']).toMatch(/^[!-~]{1,128}$/);
    expect(normalize(request.body).type).toBe(name === 'Claude Notification' ? 'agent.notification' : 'agent.run.completed');
    expect(JSON.stringify(request)).not.toContain('private output');
  });

  it('ignores reentrant Stop hooks without posting', async () => {
    const count = requests.length;
    for (const agent of ['claude-code', 'codex']) {
      await run('node', [`examples/integrations/${agent}/hook.mjs`], JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: true, session_id: 'sample-session', turn_id: 'sample-turn' }));
    }
    expect(requests).toHaveLength(count);
  });

  it('builds and smoke-tests the Compose example on both Linux architectures', () => {
    const workflow = parse(read('.github/workflows/ci.yml'));
    expect(workflow.jobs.docker.strategy.matrix.platform).toEqual(['linux/amd64', 'linux/arm64']);
    expect(workflow.jobs.docker.steps.some((step: { run?: string }) => step.run?.includes('scripts/check-compose.sh'))).toBe(true);
    const compose = parse(read('docker-compose.example.yml'));
    expect(compose.services.ringlet.volumes).toContain('ringlet-data:/var/lib/ringlet');
    expect(read('Dockerfile')).toMatch(/^USER node$/m);
  });
});
