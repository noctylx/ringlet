import { randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { HubError, type Config, type Task, type SendResult } from './types.js';
import { normalize, contentHash, sha256 } from './message.js';
import { prepareDelivery, sendDelivery } from './providers.js';
import { createStore } from './store.js';
export function createHub(config: Config, options: { now?: () => number; random?: () => number; send?: (task: Task) => Promise<SendResult> } = {}) {
  const now = options.now ?? Date.now; const store = createStore(config, options.random);
  const send = options.send ?? ((task: Task) => sendDelivery(config, task));
  let ticking = false; let closed = false; let stopping = false; let healthy = true; let lastTick = performance.now();
  const active = new Map<string, string>(); const rates = new Map<string, { tokens: number; at: number }>();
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
    try {
      const old = store.replay(sourceId, key, hash); if (old) return old;
      if (message.expires_in_seconds > source.max_expires_in_seconds) throw new HubError('invalid_message', 400);
      const clock = now(); const rate = rates.get(sourceId) ?? { tokens: source.rate_limit_per_minute, at: clock };
      rate.tokens = Math.min(source.rate_limit_per_minute, rate.tokens + Math.max(0, clock - rate.at) / 60000 * source.rate_limit_per_minute); rate.at = clock;
      rates.set(sourceId, rate); if (rate.tokens < 1) throw new HubError('rate_limited', 429, { retryAfterSeconds: Math.max(1, Math.ceil((1 - rate.tokens) * 60 / source.rate_limit_per_minute)) }); rate.tokens--;
      return store.insert(sourceId, key, hash, message, clock, (messageId) => {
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
    } catch (error) { if (error instanceof HubError) throw error; healthy = false; throw new HubError('queue_unavailable', 503); }
  }
  async function tick() {
    if (ticking || closed || stopping) return;
    ticking = true;
    const jobs = new Set<Promise<void>>(); let fatal = false;
    try {
      store.maintain(now(), new Set(active.keys()));
      let claimed = 0;
      while (!stopping && !fatal && claimed < 100) {
        const pendingDestinations = store.db.prepare("SELECT DISTINCT destination_id FROM deliveries WHERE status IN ('pending','retrying')").all() as Array<{ destination_id: string }>;
        const allowed = pendingDestinations.map(d => d.destination_id).filter(id => [...active.values()].filter(x => x === id).length < config.delivery.per_destination_concurrency);
        const task = active.size < config.delivery.concurrency ? store.claim(now(), allowed, config.delivery.lease_seconds * 1000) : undefined;
        if (task) {
          claimed++; active.set(task.id, task.destination_id);
          const job = (async () => {
            let result: SendResult;
            try { result = await send(task); } catch { result = { kind: 'retryable', code: 'adapter_error' }; }
            store.complete(task.id, task.lease_token!, result, now());
          })().catch(() => { healthy = false; fatal = true; }).finally(() => { active.delete(task.id); jobs.delete(job); });
          jobs.add(job); continue;
        }
        if (jobs.size === 0) break;
        await Promise.race(jobs);
      }
      await Promise.all(jobs);
      if (fatal) throw new Error('storage_unavailable');
      store.prune(now(), config.storage.history_retention_days * 86400000);
      lastTick = performance.now();
    } catch { healthy = false; await Promise.allSettled(jobs); throw new Error('scheduler_unavailable'); }
    finally { ticking = false; }
  }
  return { config, store, authenticate, submit, get: store.get, tick,
    ready() { try { store.db.prepare('SELECT 1').get(); return !closed && !stopping && healthy && (ticking || performance.now() - lastTick < 5000); } catch { return false; } },
    stop() { stopping = true; },
    close() { if (!closed) { closed = true; store.close(); } },
  };
}
export type Hub = ReturnType<typeof createHub>;
