import { it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { once } from 'node:events';
const command = (args: string[]) => spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: process.cwd(), stdio: ['ignore','pipe','pipe'] });
async function run(args: string[]) {
  const child = command(args); let output = ''; child.stdout!.on('data', b => output += b); child.stderr!.on('data', b => output += b);
  const [code] = await once(child, 'exit'); return { code, output };
}
async function ready(child: ChildProcess) {
  return new Promise<void>((resolve, reject) => {
    let output = ''; const timeout = setTimeout(() => reject(new Error('CLI startup timeout: ' + output)), 5000);
    child.stdout!.on('data', b => { output += b; if (output.includes('"event":"ready"')) { clearTimeout(timeout); resolve(); } });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error('CLI exited before ready: ' + output)); });
  });
}
it('runs a real HTTP service, sends via CLI, queries results, and recovers its process lock after crash', async () => {
  const dir = mkdtempSync(join(tmpdir(),'notify-cli-')); const children: ChildProcess[] = [];
  const requests: any[] = [];
  const receiver = createServer((req,res) => { let text = ''; req.on('data', b => text += b); req.on('end', () => { requests.push(JSON.parse(text)); res.writeHead(204).end(); }); });
  const portProbe = createServer();
  await new Promise<void>((resolve,reject) => { receiver.once('error',reject); receiver.listen(0,'127.0.0.1',resolve); });
  await new Promise<void>((resolve,reject) => { portProbe.once('error',reject); portProbe.listen(0,'127.0.0.1',resolve); });
  const port = (portProbe.address() as any).port; const receiverPort = (receiver.address() as any).port;
  await new Promise<void>(r => portProbe.close(() => r()));
  const token = ['cli','source','example'].join('-');
  const configPath = join(dir,'config.yaml'); const tokenPath = join(dir,'token');
  writeFileSync(tokenPath,token); writeFileSync(join(dir,'hash'),createHash('sha256').update(token).digest('hex'));
  writeFileSync(configPath,stringify({ server: { port }, storage: { path: './queue.sqlite' }, sources: { app: { token_hash_file: './hash', allowed_destinations: ['hook'] } }, destinations: { hook: { provider: 'webhook', identity_version: '1', options: { url: `http://127.0.0.1:${receiverPort}` } } }, routes: [{ id:'all', match: { source:'app' }, send_to:['hook'] }] }));
  writeFileSync(join(dir,'message.json'), JSON.stringify({ type:'agent.run.completed', title:'CLI example', body:'Example body' }));
  try {
    expect((await run(['config','check','--config',configPath])).code).toBe(0);
    const child = command(['serve','--config',configPath]); children.push(child); await ready(child);
    const blocked = await run(['serve','--config',configPath]); expect(blocked.code).not.toBe(0); expect(blocked.output).toContain('instance_locked');
    const sent = await run(['send','--url',`http://127.0.0.1:${port}`,'--token-file',tokenPath,'--file',join(dir,'message.json'),'--key','cli-test']);
    expect(sent.code).toBe(0); const { id } = JSON.parse(sent.output);
    let state: any;
    for (let i=0;i<30;i++) { state = await (await fetch(`http://127.0.0.1:${port}/v1/messages/${id}`,{ headers: { authorization:`Bearer ${token}` } })).json(); if (state.status === 'accepted') break; await new Promise(r => setTimeout(r,100)); }
    expect(state.status).toBe('accepted'); expect(requests).toHaveLength(1); expect(requests[0].message_id).toBe(id);
    const inspection = await run(['inspect',id,'--config',configPath]); expect(inspection.code).toBe(0); expect(inspection.output).not.toContain('Example body');
    const crashed = once(child,'exit'); child.kill('SIGKILL'); await crashed;
    const replacement = command(['serve','--config',configPath]); children.push(replacement); await ready(replacement);
    const replay = await run(['send','--url',`http://127.0.0.1:${port}`,'--token-file',tokenPath,'--file',join(dir,'message.json'),'--key','cli-test']);
    expect(JSON.parse(replay.output)).toMatchObject({ id, duplicate:true }); expect(requests).toHaveLength(1);
    const stopped = once(replacement,'exit'); replacement.kill('SIGTERM'); expect((await stopped)[0]).toBe(0);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const ended=once(child,'exit'); child.kill('SIGKILL'); await ended; }
    receiver.closeAllConnections(); await new Promise<void>(r => receiver.close(() => r())); rmSync(dir,{recursive:true,force:true});
  }
},20000);
