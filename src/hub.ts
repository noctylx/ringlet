import { randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { HubError, type Config, type Task, type SendResult } from './types.js';
import { normalize, contentHash, sha256 } from './message.js';
import { prepareDelivery, sendDelivery } from './providers.js';
import { createStore } from './store.js';
export function createHub(config: Config, options: { now?: () => number; random?: () => number; send?: (task: Task) => Promise<SendResult> } = {}) {
  const now = options.now ?? Date.now; const store = createStore(config, options.random);
  const send = options.send ?? ((task: Task) => sendDelivery(config, task));
  let ticking = false; let closed = false; let stopping = false; let healthy = true; let lastTick = performance.now();
  const rates = new Map<string, { tokens: number; at: number }>();
  let wake: (() => void) | undefined;

  // A single waiter avoids accumulating Promise.race listeners on slow requests.
  function waitForWork(delay: number) {
    return new Promise<void>(resolve => {
      const timer = setTimeout(resume, delay);
      function resume() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = resume;
    });
  }
  function authenticate(token: string): string | undefined {
    const hash = Buffer.from(sha256(token), 'hex'); let id: string | undefined;
    for (const [source,s] of Object.entries(config.sources)) if (timingSafeEqual(hash, Buffer.from(s.token_hash, 'hex'))) id = source;
    return id;
  }
  function submit(sourceId: string, key: string, input: unknown) {
    if (closed || stopping || !healthy) throw new HubError('queue_unavailable', 503);
    const source = config.sources[sourceId]; if (!source) throw new HubError('unauthorized', 401);
    if (!/^[\x21-\x7e]{1,128}$/.test(key)) throw new HubError('invalid_request', 400);
    const message = normalize(input); const hash = contentHash(message);
    let charged: { tokens: number } | undefined;
    try {
      const old = store.replay(sourceId, key, hash); if (old) return old;
      if (message.expires_in_seconds > source.max_expires_in_seconds) throw new HubError('invalid_message', 400);
      const clock = now(); const rate = rates.get(sourceId) ?? { tokens: source.rate_limit_per_minute, at: clock };
      rate.tokens = Math.min(source.rate_limit_per_minute, rate.tokens + Math.max(0, clock - rate.at) / 60000 * source.rate_limit_per_minute); rate.at = clock;
      rates.set(sourceId, rate);
      if (rate.tokens < 1) throw new HubError('rate_limited', 429, { retryAfterSeconds: Math.max(1, Math.ceil((1 - rate.tokens) * 60 / source.rate_limit_per_minute)) });
      rate.tokens--;
      charged = rate;
      const result = store.insert(sourceId, key, hash, message, clock, (messageId) => {
        const targets = new Map<string, Record<string, any>>();
        for (const r of config.routes) {
          const m = r.match;
          if (m.source && m.source !== sourceId || m.type && m.type !== message.type || m.severity && m.severity !== message.severity || m.tags_all?.some(t => !message.tags.includes(t)) || Object.entries(m.metadata ?? {}).some(([k,v]) => message.metadata[k] !== v)) continue;
          for (const target of r.send_to) if (source.allowed_destinations.includes(target) && !targets.has(target)) targets.set(target, r.presentation ?? {});
        }
        if (targets.size > 32) throw new HubError('unsupported_content', 422);
        // IDs must be allocated before rendering so providers get stable identifiers.
        return [...targets].map(([target,presentation]) => { const id = 'del_' + randomUUID(); return { id, ...prepareDelivery(config, target, message, messageId, id, presentation) }; });
      });
      wake?.();
      return result;
    } catch (error) {
      if (error instanceof HubError) throw error;
      if (store.isBusy(error)) {
        if (charged) charged.tokens++;
      } else {
        healthy = false;
        wake?.();
      }
      throw new HubError('queue_unavailable', 503);
    }
  }
  async function schedule(continuous: boolean) {
    if (ticking || closed || stopping) return;
    ticking = true;
    const jobs = new Map<string, Promise<void>>();
    const active = new Map<string, number>();
    let maintenanceAt = 0;

    function nextDestination(clock: number) {
      if (jobs.size >= config.delivery.concurrency) return;
      const busy: string[] = [];
      for (const [id, count] of active) {
        if (count >= config.delivery.per_destination_concurrency) busy.push(id);
      }
      return store.nextDestination(clock, busy);
    }

    function poll(): { task?: Task; delay: number } {
      try {
        if (performance.now() >= maintenanceAt) {
          store.maintain(now(), new Set(jobs.keys()));
          store.prune(now(), config.storage.history_retention_days * 86400000);
          lastTick = performance.now();
          maintenanceAt = lastTick + 1000;
        }
        const clock = now();
        const next = nextDestination(clock);
        const untilScan = Math.max(1, Math.ceil(maintenanceAt - performance.now()));
        if (!next) return { delay: untilScan };
        if (next.due > clock) return { delay: Math.min(untilScan, next.due - clock) };
        const task = store.claim(clock, [next.destination_id], config.delivery.lease_seconds * 1000);
        return { task, delay: untilScan };
      } catch (error) {
        // A rolled-back claim has made no external request. Result writes are handled separately.
        if (!store.isBusy(error)) throw error;
        return { delay: 1000 };
      }
    }

    async function deliver(task: Task) {
      let result: SendResult;
      try { result = await send(task); }
      catch { result = { kind: 'retryable', code: 'adapter_error' }; }
      store.complete(task.id, task.lease_token!, result, now());
    }

    try {
      let claimed = 0;
      while (!closed && !stopping && healthy) {
        const { task, delay } = poll();
        if (!task) {
          if (!continuous && jobs.size === 0) break;
          await waitForWork(delay);
          continue;
        }
        const destination = task.destination_id;
        active.set(destination, (active.get(destination) ?? 0) + 1);
        const job = deliver(task).catch(() => { healthy = false; }).finally(() => {
          const remaining = active.get(destination)! - 1;
          if (remaining) active.set(destination, remaining);
          else active.delete(destination);
          jobs.delete(task.id);
          wake?.();
        });
        jobs.set(task.id, job);
        if (++claimed === 100) {
          if (!continuous) break;
          claimed = 0;
          await yieldToLoop();
        }
      }
      await Promise.all(jobs.values());
      if (!healthy) throw new Error('storage_unavailable');
    } catch { healthy = false; await Promise.allSettled(jobs.values()); throw new Error('scheduler_unavailable'); }
    finally { ticking = false; }
  }
  return { config, store, authenticate, submit, get: store.get,
    tick: () => schedule(false),
    run: () => schedule(true),
    ready() { try { store.db.prepare('SELECT 1').get(); return !closed && !stopping && healthy && performance.now() - lastTick < 5000; } catch { return false; } },
    stop() { stopping = true; wake?.(); },
    close() { if (!closed) { closed = true; wake?.(); store.close(); } },
  };
}
export type Hub = ReturnType<typeof createHub>;
