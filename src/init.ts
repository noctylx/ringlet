import { randomBytes, createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { httpUrl } from './config.js';
import { HubError } from './types.js';

export function initConfig(configFile: string, webhookUrl: string, port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HubError('invalid_port');
  try { httpUrl(webhookUrl); }
  catch { throw new HubError('invalid_webhook_url'); }

  const configPath = resolve(configFile);
  const secretsDir = join(dirname(configPath), 'secrets');
  if (configPath === secretsDir || lstatSync(configPath, { throwIfNoEntry: false })) {
    throw new HubError('init_path_exists');
  }
  try { mkdirSync(secretsDir, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HubError('init_path_exists');
    throw error;
  }

  const tokenPath = join(secretsDir, 'source-token');
  const hashPath = join(secretsDir, 'source-token.sha256');
  let configCreated = false;
  try {
    const token = randomBytes(32).toString('base64url');
    writeFileSync(tokenPath, `${token}\n`, { mode: 0o600, flag: 'wx' });
    writeFileSync(hashPath, `${createHash('sha256').update(token).digest('hex')}\n`, { mode: 0o600, flag: 'wx' });
    const yaml = stringify({
      server: { host: '127.0.0.1', port },
      storage: { path: './data/notify.sqlite' },
      sources: { agent_runner: { token_hash_file: './secrets/source-token.sha256', allowed_destinations: ['local-hook'] } },
      destinations: { 'local-hook': { provider: 'webhook', identity_version: '1', options: { url: webhookUrl } } },
      routes: [
        { id: 'agent-completed', match: { source: 'agent_runner', type: 'agent.run.completed' }, send_to: ['local-hook'] },
        { id: 'agent-failed', match: { source: 'agent_runner', type: 'agent.run.failed' }, send_to: ['local-hook'] },
        { id: 'agent-notification', match: { source: 'agent_runner', type: 'agent.notification' }, send_to: ['local-hook'] },
      ],
    });
    const config = openSync(configPath, 'wx', 0o600);
    configCreated = true;
    try { writeFileSync(config, yaml); }
    finally { closeSync(config); }
  } catch (error) {
    if (configCreated) rmSync(configPath, { force: true });
    rmSync(secretsDir, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HubError('init_path_exists');
    throw error;
  }
  return { status: 'initialized', config: configPath, token_file: tokenPath, token_hash_file: hashPath };
}
