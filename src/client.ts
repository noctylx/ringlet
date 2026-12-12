import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Hub } from './hub.js';
import { normalize, sha256 } from './message.js';
import { HubError, type Config } from './types.js';

type MessageStatus = NonNullable<ReturnType<Hub['get']>>;

export function readToken(file: string) {
  let token: string;
  try { token = readFileSync(file, 'utf8').trim(); }
  catch { throw new HubError('token_unavailable'); }
  if (!token) throw new HubError('token_unavailable');
  return token;
}

export async function submitMessage(base: string, token: string, key: string | undefined, body: string) {
  const url = new URL('/v1/messages', base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new HubError('invalid_url');
  return fetch(url, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': key ?? randomUUID() },
    body,
  });
}

export async function testNotification(config: Config, options: { config: string; 'token-file'?: string; type?: string; key?: string }) {
  const token = readToken(options['token-file'] ?? resolve(dirname(options.config), 'secrets/source-token'));
  const hash = sha256(token);
  const source = Object.keys(config.sources).find(id => config.sources[id].token_hash === hash);
  if (!source) throw new HubError('invalid_source_token');
  const agent = config.routes.some(rule => rule.match.source === source && rule.match.type === 'agent.notification');
  const message = {
    type: options.type ?? (agent ? 'agent.notification' : 'ringlet.test'),
    title: 'Ringlet test', body: 'This is a test notification from Ringlet.',
  };
  normalize(message);
  const { host, port } = config.server;
  const address = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const base = `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
  const response = await submitMessage(base, token, options.key, JSON.stringify(message))
    .catch(() => { throw new HubError('service_unavailable'); });
  const submission = await response.json() as { id: string; duplicate: boolean; status: string; error?: { code: string } };
  if (!response.ok) throw new HubError(submission.error?.code ?? 'submission_failed');

  // Never resubmit if polling fails. The ID is enough to inspect the durable result.
  const { id, duplicate } = submission;
  const url = new URL(`/v1/messages/${encodeURIComponent(id)}`, base);
  const signal = AbortSignal.timeout(15000);
  let state: MessageStatus | undefined;
  try {
    while (!signal.aborted) {
      const query = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal });
      if (!query.ok) break;
      state = await query.json() as MessageStatus;
      if (!state.deliveries.some(d => d.status === 'pending' || d.status === 'sending')) {
        return { ...state, duplicate };
      }
      await delay(250, undefined, { signal });
    }
  } catch { /* Return the last known state and ID below. */ }
  return { id, duplicate, status: submission.status, ...state, error: { code: signal.aborted ? 'test_timeout' : 'status_unavailable' } };
}
