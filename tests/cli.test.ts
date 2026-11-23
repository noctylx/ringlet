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
    writeFileSync(join(dir, 'message.json'), JSON.stringify({ type:'agent.run.completed', title:'CLI example', body:'Example body' }));

    expect((await run(['config', 'check'], dir)).code).toBe(0);
    const child = command(['serve'], dir); children.push(child); await ready(child);
    const blocked = await run(['serve'], dir); expect(blocked.code).not.toBe(0); expect(blocked.output).toContain('instance_locked');
    const sendArgs = ['send', '--url', `http://127.0.0.1:${port}`, '--token-file', 'secrets/source-token', '--file', 'message.json', '--key', 'cli-test'];
    const sent = await run(sendArgs, dir);
    expect(sent.code).toBe(0); const { id } = JSON.parse(sent.output);
    let state: any;
    for (let i=0;i<30;i++) { state = await (await fetch(`http://127.0.0.1:${port}/v1/messages/${id}`,{ headers: { authorization:`Bearer ${token}` } })).json(); if (state.status === 'accepted') break; await new Promise(r => setTimeout(r,100)); }
    expect(state.status).toBe('accepted'); expect(requests).toHaveLength(1); expect(requests[0].message_id).toBe(id);
    const inspection = await run(['inspect', id], dir); expect(inspection.code).toBe(0); expect(inspection.output).not.toContain('Example body');
    expect(JSON.parse(inspection.output).deliveries[0].status).toBe('accepted');
    const crashed = once(child,'exit'); child.kill('SIGKILL'); await crashed;
    const replacement = command(['serve'], dir); children.push(replacement); await ready(replacement);
    const replay = await run(sendArgs, dir);
    expect(JSON.parse(replay.output)).toMatchObject({ id, duplicate:true }); expect(requests).toHaveLength(1);
    const stopped = once(replacement,'exit'); replacement.kill('SIGTERM'); expect((await stopped)[0]).toBe(0);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const ended=once(child,'exit'); child.kill('SIGKILL'); await ended; }
    receiver.closeAllConnections(); await new Promise<void>(r => receiver.close(() => r())); rmSync(dir,{recursive:true,force:true});
  }
},20000);
