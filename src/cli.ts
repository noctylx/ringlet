#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { loadConfig } from './config.js';
import { createHub } from './hub.js';
import { createApp } from './app.js';
import { initConfig } from './init.js';
import { HubError } from './types.js';
function print(value: unknown) { process.stdout.write(JSON.stringify(value) + '\n'); }
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    config: { type: 'string', default: './config.local.yaml' }, url: { type: 'string' },
    file: { type: 'string' }, 'token-file': { type: 'string' }, key: { type: 'string' }, help: { type: 'boolean' },
    'webhook-url': { type: 'string' }, port: { type: 'string' },
  } });
  const [command = 'serve', argument] = positionals;
  if (values.help) {
    process.stdout.write('ringlet init [--config config.local.yaml] [--webhook-url http://127.0.0.1:8788/notify] [--port 8787]\nringlet serve --config config.yaml\nringlet config check --config config.yaml\nringlet send --file message.json --token-file token --key event-id [--url http://127.0.0.1:8787]\nringlet inspect MESSAGE_ID --config config.yaml\nringlet stats --config config.yaml\n'); return;
  }
  if (command === 'init') {
    if (positionals.length > 1 || values.url !== undefined || values.file !== undefined || values['token-file'] !== undefined || values.key !== undefined) throw new HubError('invalid_init_arguments');
    print(initConfig(values.config!, values['webhook-url'] ?? 'http://127.0.0.1:8788/notify', Number(values.port ?? '8787')));
    return;
  }
  if (values.port !== undefined || values['webhook-url'] !== undefined) throw new HubError('init_options_require_init');
  if (command === 'send') {
    if (!values.file || !values['token-file']) throw new HubError('file_and_token_file_required');
    const token = readFileSync(values['token-file'], 'utf8').trim();
    const key = values.key ?? randomUUID();
    const url = new URL('/v1/messages', values.url ?? 'http://127.0.0.1:8787');
    if (!['http:','https:'].includes(url.protocol)) throw new HubError('invalid_url');
    const response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key }, body: readFileSync(values.file, 'utf8') });
    print(await response.json());
    if (!response.ok) process.exitCode = 1;
    return;
  }
  const config = loadConfig(values.config!);
  if (command === 'config' && argument === 'check') { print({ status: 'valid', sources: Object.keys(config.sources), destinations: Object.keys(config.destinations), routes: config.routes.length }); return; }
  if (command === 'inspect' || command === 'stats') {
    const db = new Database(config.storage.path, { readonly: true, fileMustExist: true });
    try {
      const result = db.transaction(() => {
        if (command === 'stats') return { messages: db.prepare('SELECT count(*) count FROM messages').get(), deliveries: db.prepare('SELECT status,count(*) count FROM deliveries GROUP BY status').all() };
        if (!argument) throw new HubError('message_id_required');
        const message = db.prepare('SELECT id,source_id,created_at,expires_at,terminal_at FROM messages WHERE id=?').get(argument);
        if (!message) throw new HubError('not_found', 404);
        return { message, deliveries: db.prepare('SELECT id,destination_id,provider,status,attempt_count,deadline_at,next_attempt_at,last_error_code FROM deliveries WHERE message_id=?').all(argument), attempts: db.prepare('SELECT a.delivery_id,a.attempt_no,a.outcome,a.safe_error_code,a.http_status,a.started_at,a.finished_at FROM attempts a JOIN deliveries d ON d.id=a.delivery_id WHERE d.message_id=? ORDER BY a.started_at,a.attempt_no').all(argument) };
      })();
      print(result);
    } finally { db.close(); }
    return;
  }
  if (command !== 'serve') throw new HubError('unknown_command');
  process.umask(0o077);
  const hub = createHub(config); const app = createApp(hub);
  let timer: ReturnType<typeof setTimeout> | undefined; let shuttingDown = false; let current: Promise<void> = Promise.resolve();
  async function shutdown(code: number) {
    if (shuttingDown) return; shuttingDown = true; hub.stop(); if (timer) clearTimeout(timer);
    const forced = setTimeout(() => { print({ event: 'shutdown_timeout' }); process.exit(1); }, 20000); forced.unref();
    try { await Promise.all([app.close(), current]); hub.close(); clearTimeout(forced); process.exitCode = code; print({ event: 'stopped' }); }
    catch { print({ event: 'shutdown_failed' }); process.exit(1); }
  }
  function schedule() {
    if (shuttingDown) return;
    current = hub.tick();
    void current.then(() => { if (!shuttingDown) timer = setTimeout(schedule, 1000); }, () => { print({ event: 'scheduler_unavailable' }); void shutdown(1); });
  }
  process.once('SIGTERM', () => { void shutdown(0); }); process.once('SIGINT', () => { void shutdown(0); });
  try {
    await app.listen({ host: config.server.host, port: config.server.port });
    print({ event: 'ready', host: config.server.host, port: config.server.port }); schedule();
  } catch (error) { await app.close(); hub.close(); throw error; }
}
try { await main(); }
catch (error) {
  // No raw config, URL, provider response, or exception stack in operational logs.
  const code = error instanceof HubError ? error.code : error instanceof Error && error.message === 'instance_locked' ? 'instance_locked' : 'startup_or_command_failed';
  process.stderr.write(JSON.stringify({ error: { code } }) + '\n'); process.exitCode = 1;
}
