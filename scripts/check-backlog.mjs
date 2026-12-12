// Run the built CLI in a separate process so its CPU and RSS exclude the load generator.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { json } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';

const directory = mkdtempSync(join(tmpdir(), 'ringlet-backlog-'));
const target = 100;
const gate = Promise.withResolvers();
const received = [];
const receiver = createServer(async (request, response) => {
  const { delivery_id } = await json(request);
  received.push(delivery_id);
  await gate.promise;
  response.writeHead(204).end();
});
const signal = AbortSignal.timeout(45000);
const source = randomBytes(32).toString('base64url');
const monitor = randomBytes(32).toString('base64url');
let service;
try {
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  for (const [name, token] of [['source', source], ['monitor', monitor]]) {
    writeFileSync(join(directory, name), createHash('sha256').update(token).digest('hex'));
  }
  writeFileSync(join(directory, 'config.local.yaml'), JSON.stringify({
    server: { port, metrics_token_hash_file: 'monitor' },
    storage: { max_pending_deliveries: target },
    delivery: { request_timeout_seconds: 30, lease_seconds: 45 },
    sources: { fixture: { token_hash_file: 'source', allowed_destinations: ['mock'], rate_limit_per_minute: 200 } },
    destinations: { mock: {
      provider: 'webhook', identity_version: '1', options: { url: `http://127.0.0.1:${receiver.address().port}/notify` },
    } },
    routes: [{ id: 'all', match: {}, send_to: ['mock'] }],
  }));
  service = spawn(process.execPath, [resolve('dist/src/cli.js'), 'serve'], {
    cwd: directory, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [startup] = await once(service.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  assert.equal(JSON.parse(startup).event, 'ready');

  async function scrape() {
    const response = await fetch(`${url}/metrics`, { signal, headers: { Authorization: `Bearer ${monitor}` } });
    assert.equal(response.status, 200);
    const lines = (await response.text()).split('\n').filter(line => line.startsWith('ringlet_'));
    return Object.fromEntries(lines.map(line => {
      const [name, value] = line.split(' ');
      return [name, Number(value)];
    }));
  }
  async function submit(key, status) {
    const response = await fetch(`${url}/v1/messages`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${source}`, 'Content-Type': 'application/json', 'Idempotency-Key': String(key) },
      body: JSON.stringify({ type: 'smoke.test', title: 'Load test', body: 'Synthetic event' }),
    });
    assert.equal(response.status, status);
    return response.json();
  }

  const idle = await scrape();
  assert.equal(idle.ringlet_queue_active, 0);
  const start = performance.now();
  for (let offset = 0; offset < target; offset += 10) {
    await Promise.all(Array.from({ length: 10 }, (_, index) => submit(offset + index, 202)));
  }
  const full = await scrape();
  assert.equal(full.ringlet_queue_ready, target - 1);
  assert.equal(full.ringlet_queue_sending, 1);
  assert.equal(full.ringlet_queue_active, target);
  assert.equal((await submit(target, 503)).error.code, 'queue_unavailable');
  assert.equal((await submit(0, 200)).duplicate, true);
  const releaseTime = performance.now();
  gate.resolve();
  async function drain() {
    while (true) {
      const sample = await scrape();
      if (sample.ringlet_queue_active === 0) return sample;
      await delay(25, undefined, { signal });
    }
  }
  await drain();
  assert.equal((await submit(target, 202)).duplicate, false);
  const end = await drain();
  assert.equal(received.length, target + 1);
  assert.equal(new Set(received).size, received.length);
  assert.equal(end['ringlet_delivery_attempts_total{outcome="accepted"}'], target + 1);
  assert.ok(end.ringlet_process_cpu_seconds_total >= idle.ringlet_process_cpu_seconds_total);
  assert.ok(full.ringlet_process_resident_memory_bytes > 0 && idle.ringlet_process_resident_memory_bytes > 0);
  assert.ok(end.ringlet_event_loop_delay_p99_seconds > 0);
  console.log(JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch, accepted: received.length,
    idle_rss_bytes: idle.ringlet_process_resident_memory_bytes, full_rss_bytes: full.ringlet_process_resident_memory_bytes,
    cpu_seconds: end.ringlet_process_cpu_seconds_total - idle.ringlet_process_cpu_seconds_total,
    oldest_due_seconds: full.ringlet_queue_oldest_due_seconds, event_loop_p99_seconds: end.ringlet_event_loop_delay_p99_seconds,
    fill_ms: Math.round(releaseTime - start), recovery_ms: Math.round(performance.now() - releaseTime),
  }));
} finally {
  gate.resolve();
  if (service && service.exitCode === null && service.signalCode === null) {
    const exit = once(service, 'exit');
    service.kill('SIGTERM');
    await exit;
  }
  receiver.closeAllConnections();
  receiver.close();
  rmSync(directory, { recursive: true, force: true });
}
