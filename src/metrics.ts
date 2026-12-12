import { timingSafeEqual } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { FastifyInstance } from 'fastify';
import type { Hub } from './hub.js';
import { sha256 } from './message.js';
import { HubError } from './types.js';

export function registerMetrics(app: FastifyInstance, hub: Hub) {
  const hash = hub.config.server.metrics_token_hash;
  if (!hash) return;
  const expected = Buffer.from(hash, 'hex');
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();

  function delaySample() {
    return {
      event_loop_delay_p99_seconds: histogram.count ? histogram.percentile(99) / 1e9 : 0,
      event_loop_delay_max_seconds: histogram.max / 1e9,
    };
  }
  // Scraping from a second monitor must not reset the first monitor's window.
  let previousMinute: ReturnType<typeof delaySample> | undefined;
  const interval = setInterval(() => {
    previousMinute = delaySample();
    histogram.reset();
  }, 60000).unref();
  app.addHook('onClose', async () => {
    clearInterval(interval);
    histogram.disable();
  });

  app.get('/metrics', async (request, reply) => {
    const auth = request.headers.authorization;
    if (!auth || !/^Bearer .+/i.test(auth) || !timingSafeEqual(Buffer.from(sha256(auth.slice(7)), 'hex'), expected)) {
      throw new HubError('unauthorized', 401);
    }
    const { queue, attempts } = hub.metrics();
    const gauges = {
      ready: Number(hub.ready()),
      queue_capacity: hub.config.storage.max_pending_deliveries,
      queue_active: queue.active,
      queue_ready: queue.ready,
      queue_scheduled: queue.scheduled,
      queue_sending: queue.sending,
      queue_past_deadline: queue.past_deadline,
      queue_oldest_wait_seconds: queue.oldest_wait_seconds,
      queue_oldest_due_seconds: queue.oldest_due_seconds,
      process_resident_memory_bytes: process.memoryUsage.rss(),
      ...(previousMinute ?? delaySample()),
    };
    const lines = [];
    for (const [name, value] of Object.entries(gauges)) {
      lines.push(`# TYPE ringlet_${name} gauge`, `ringlet_${name} ${value}`);
    }
    const cpu = process.cpuUsage();
    lines.push('# TYPE ringlet_process_cpu_seconds_total counter', `ringlet_process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`);
    lines.push('# TYPE ringlet_delivery_attempts_total counter');
    for (const [outcome, value] of Object.entries(attempts)) {
      lines.push(`ringlet_delivery_attempts_total{outcome="${outcome}"} ${value}`);
    }
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(lines.join('\n') + '\n');
  });
}
