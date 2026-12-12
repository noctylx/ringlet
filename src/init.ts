import { randomBytes, createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { stringify } from 'yaml';
import { httpUrl, isBuiltIn, parseConfig } from './config.js';
import { HubError } from './types.js';

interface InitOptions {
  template?: string;
  source?: string;
  provider?: string;
  'credential-file'?: string;
}

export function initConfig(configFile: string, webhookUrl: string | undefined, port: number, options: InitOptions = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HubError('invalid_port');
  const { template = 'agent', provider = 'webhook', 'credential-file': credential } = options;
  if (!['agent', 'generic'].includes(template)) throw new HubError('invalid_template');
  if (!isBuiltIn(provider)) throw new HubError('unknown_provider');
  const source = options.source ?? (template === 'agent' ? 'agent_runner' : 'app');
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(source)) throw new HubError('invalid_source');
  const configPath = resolve(configFile);
  const base = dirname(configPath);
  const secretsDir = join(base, 'secrets');
  const target = provider === 'webhook' ? 'local-hook' : provider;
  const destination: { provider: string; identity_version: string; options?: { url: string }; credential_file?: string } = {
    provider, identity_version: '1',
  };
  if (provider === 'webhook') {
    if (credential !== undefined) throw new HubError('invalid_init_arguments');
    const url = webhookUrl ?? 'http://127.0.0.1:8788/notify';
    try { httpUrl(url); }
    catch { throw new HubError('invalid_webhook_url'); }
    destination.options = { url };
  } else {
    if (webhookUrl !== undefined) throw new HubError('invalid_init_arguments');
    if (!credential) throw new HubError('missing_credential_file');
    if (!lstatSync(credential, { throwIfNoEntry: false })) throw new HubError('credential_unavailable');
    destination.credential_file = relative(base, resolve(credential));
  }
  const routes = template === 'agent' ? [
    { id: 'agent-completed', match: { source, type: 'agent.run.completed' }, send_to: [target] },
    { id: 'agent-failed', match: { source, type: 'agent.run.failed' }, send_to: [target] },
    { id: 'agent-notification', match: { source, type: 'agent.notification' }, send_to: [target] },
  ] : [{ id: 'all-events', match: { source }, send_to: [target] }];
  const raw = {
    server: { host: '127.0.0.1', port },
    storage: { path: './data/notify.sqlite' },
    sources: { [source]: { token_hash_file: './secrets/source-token.sha256', allowed_destinations: [target] } },
    destinations: { [target]: destination },
    routes,
  };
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
    parseConfig(raw, base);
    const yaml = stringify(raw);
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
  return { status: 'initialized', config: configPath, source, destination: target, token_file: tokenPath, token_hash_file: hashPath };
}
