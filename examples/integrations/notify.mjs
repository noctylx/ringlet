import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export async function notifyHook(source, createEvent) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const event = createEvent(input);
    if (!event) return;
    const { identity, type, title, body, severity = 'info' } = event;
    const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const tokenFile = process.env.RINGLET_TOKEN_FILE;
    if (!tokenFile) throw new Error('Missing token file');
    const response = await fetch(new URL('/v1/messages', process.env.RINGLET_URL ?? 'http://127.0.0.1:8787'), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: 'Bearer ' + readFileSync(tokenFile, 'utf8').trim(),
        'Content-Type': 'application/json',
        'Idempotency-Key': source + ':' + digest,
      },
      body: JSON.stringify({ type, title, body, severity }),
    });
    await response.body?.cancel();
    if (!response.ok) console.error('Ringlet notification failed (HTTP ' + response.status + ').');
  } catch {
    console.error('Ringlet notification failed. Check its local endpoint and token file.');
  }
}
