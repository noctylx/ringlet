#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { loadConfig } from './config.js';
import { createHub } from './hub.js';
import { createApp } from './app.js';
import { initConfig } from './init.js';
import { listMessages } from './history.js';
import { explainRoutes } from './routing.js';
import { normalize } from './message.js';
import { HubError } from './types.js';
function print(value: unknown) { process.stdout.write(JSON.stringify(value) + '\n'); }
async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    config: { type: 'string', default: './config.local.yaml' }, url: { type: 'string' },
    file: { type: 'string' }, 'token-file': { type: 'string' }, key: { type: 'string' }, help: { type: 'boolean' },
    type: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' },
    severity: { type: 'string' }, tag: { type: 'string', multiple: true },
    'webhook-url': { type: 'string' }, port: { type: 'string' },
    source: { type: 'string' }, destination: { type: 'string' }, status: { type: 'string' },
    'delivery-status': { type: 'string' }, since: { type: 'string' }, until: { type: 'string' }, limit: { type: 'string' },
  } });
  const [command = 'serve', argument] = positionals;
  if (values.help) {
    process.stdout.write([
      'ringlet init [--config config.local.yaml] [--webhook-url http://127.0.0.1:8788/notify] [--port 8787]',
      'ringlet serve --config config.yaml',
      'ringlet config check --config config.yaml',
      'ringlet route explain --file message.json [--source ID] [--config config.yaml]',
      'ringlet send --file message.json --token-file token [--key event-id] [--url http://127.0.0.1:8787]',
      'ringlet send --type TYPE --title TITLE --body BODY [--severity info|warning|error|critical] [--tag TAG]... --token-file token [--key event-id] [--url http://127.0.0.1:8787]',
      'ringlet list [--source ID] [--type TYPE] [--status STATE] [--destination ID] [--delivery-status STATE] [--since 1h] [--until TIMESTAMP] [--limit 20] [--config config.yaml]',
      'ringlet inspect MESSAGE_ID --config config.yaml',
      'ringlet stats --config config.yaml',
    ].join('\n') + '\n');
    return;
  }
  const message = { type: values.type, title: values.title, body: values.body, severity: values.severity, tags: values.tag };
  const hasMessageOptions = Object.values(message).some(value => value !== undefined);
  const listOnly = [values.destination, values.status, values['delivery-status'], values.since, values.until, values.limit];
  if (command !== 'list' && command !== 'route' && values.source !== undefined) throw new HubError('invalid_source_option');
  if (command !== 'list' && listOnly.some(value => value !== undefined)) throw new HubError('list_options_require_list');
  if (command === 'list' && (argument !== undefined || [values.title, values.body, values.severity, values.tag,
    values.url, values.file, values['token-file'], values.key].some(value => value !== undefined))) throw new HubError('invalid_list_arguments');
  if (command === 'init') {
    if (positionals.length > 1 || values.url !== undefined || values.file !== undefined || values['token-file'] !== undefined || values.key !== undefined || hasMessageOptions) throw new HubError('invalid_init_arguments');
    print(initConfig(values.config!, values['webhook-url'] ?? 'http://127.0.0.1:8788/notify', Number(values.port ?? '8787')));
    return;
  }
  if (values.port !== undefined || values['webhook-url'] !== undefined) throw new HubError('init_options_require_init');
  if (hasMessageOptions && command !== 'send' && command !== 'list') throw new HubError('message_options_require_send');
  if (command === 'send') {
    const { file, 'token-file': tokenFile } = values;
    if (file !== undefined && hasMessageOptions) throw new HubError('send_file_conflicts_with_message_options');
    if (hasMessageOptions) {
      if (!tokenFile) throw new HubError('token_file_required');
      if (message.type === undefined || message.title === undefined || message.body === undefined) throw new HubError('type_title_body_required');
      // Validate locally and leave wire defaults to the server in both input modes.
      normalize(message);
    } else if (!file || !tokenFile) {
      throw new HubError('file_and_token_file_required');
    }
    const token = readFileSync(tokenFile, 'utf8').trim();
    const key = values.key ?? randomUUID();
    const url = new URL('/v1/messages', values.url ?? 'http://127.0.0.1:8787');
    if (!['http:','https:'].includes(url.protocol)) throw new HubError('invalid_url');
    const body = file ? readFileSync(file, 'utf8') : JSON.stringify(message);
    const response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key }, body });
    print(await response.json());
    if (!response.ok) process.exitCode = 1;
    return;
  }
  const config = loadConfig(values.config!);
  if (command === 'route' && argument === 'explain') {
    if (positionals.length !== 2 || !values.file || values.url !== undefined || values.key !== undefined || values['token-file'] !== undefined) {
      throw new HubError('invalid_explain_arguments');
    }
    const sources = Object.keys(config.sources);
    const source = values.source ?? (sources.length === 1 ? sources[0] : undefined);
    if (!source) throw new HubError('source_required');
    const body = readFileSync(values.file, 'utf8');
    if (Buffer.byteLength(body) > config.server.body_limit_bytes) throw new HubError('payload_too_large');
    let input: unknown;
    try { input = JSON.parse(body); } catch { throw new HubError('invalid_message'); }
    const result = explainRoutes(config, source, normalize(input));
    print(result);
    if (result.error) process.exitCode = 1;
    return;
  }
  if (command === 'config' && argument === 'check') { print({ status: 'valid', sources: Object.keys(config.sources), destinations: Object.keys(config.destinations), routes: config.routes.length }); return; }
  if (command === 'inspect' || command === 'stats' || command === 'list') {
    const db = new Database(config.storage.path, { readonly: true, fileMustExist: true });
    try {
      const result = db.transaction(() => {
        if (command === 'list') return listMessages(db, values);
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
  let shuttingDown = false;
  let scheduler = Promise.resolve();
  async function shutdown(code: number) {
    if (shuttingDown) return; shuttingDown = true; hub.stop();
    const forced = setTimeout(() => { print({ event: 'shutdown_timeout' }); process.exit(1); }, 20000); forced.unref();
    try { await Promise.all([app.close(), scheduler]); hub.close(); clearTimeout(forced); process.exitCode = code; print({ event: 'stopped' }); }
    catch { print({ event: 'shutdown_failed' }); process.exit(1); }
  }
  process.once('SIGTERM', () => { void shutdown(0); }); process.once('SIGINT', () => { void shutdown(0); });
  try {
    await app.listen({ host: config.server.host, port: config.server.port });
    scheduler = hub.run().catch(error => {
      print({ event: 'scheduler_unavailable' });
      if (shuttingDown) throw error;
      void shutdown(1);
    });
    print({ event: 'ready', host: config.server.host, port: config.server.port });
  } catch (error) { await app.close(); hub.close(); throw error; }
}
try { await main(); }
catch (error) {
  // No raw config, URL, provider response, or exception stack in operational logs.
  const code = error instanceof HubError ? error.code : error instanceof Error && error.message === 'instance_locked' ? 'instance_locked' : 'startup_or_command_failed';
  process.stderr.write(JSON.stringify({ error: { code } }) + '\n'); process.exitCode = 1;
}
