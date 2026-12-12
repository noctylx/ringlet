import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { Hub } from './hub.js';
import { HubError } from './types.js';
import { registerMetrics } from './metrics.js';
export function createApp(hub: Hub) {
  const app = Fastify({ logger: false, requestIdHeader: false, genReqId: () => 'req_' + randomUUID(), bodyLimit: hub.config.server.body_limit_bytes, requestTimeout: 15000, connectionTimeout: 10000 });
  app.addHook('onRequest', async (request, reply) => { reply.header('X-Request-ID', request.id).header('Cache-Control', 'no-store'); });
  app.setNotFoundHandler(() => { throw new HubError('not_found', 404); });
  app.setErrorHandler((error: any, request, reply) => {
    const status = error instanceof HubError ? error.status : error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 503;
    const code = error instanceof HubError ? error.code : status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : status === 400 ? 'invalid_request' : 'queue_unavailable';
    if (status === 429) reply.header('Retry-After', String(error instanceof HubError ? error.details.retryAfterSeconds ?? 1 : 1));
    if (status === 401) reply.header('WWW-Authenticate', 'Bearer realm="ringlet"');
    reply.status(status).send({ error: { code, ...(code === 'message_pruned' && error instanceof HubError && error.details.messageId ? { message_id: error.details.messageId } : {}) }, request_id: request.id });
  });
  app.get('/health/live', async () => ({ status: 'alive' }));
  app.get('/health/ready', async (_request, reply) => reply.status(hub.ready() ? 200 : 503).send({ status: hub.ready() ? 'ready' : 'unavailable' }));
  registerMetrics(app, hub);
  app.register(async api => {
    api.addHook('onRequest', async request => {
      const auth = request.headers.authorization;
      const source = typeof auth === 'string' && /^Bearer /i.test(auth) ? hub.authenticate(auth.slice(7)) : undefined;
      if (!source) throw new HubError('unauthorized', 401);
      (request as any).sourceId = source;
    });
    api.post('/v1/messages', { onRequest: async request => {
      if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new HubError('unsupported_media_type', 415);
    } }, async (request, reply) => {
      const key = request.headers['idempotency-key']; if (typeof key !== 'string') throw new HubError('invalid_request', 400);
      const source = (request as any).sourceId as string;
      const result = hub.submit(source, key, request.body); const state = hub.get(source, result.id)!;
      reply.status(result.duplicate ? 200 : 202).header('Location', '/v1/messages/' + result.id);
      const status = result.duplicate || state.status === 'recorded' ? state.status : 'queued';
      return { ...result, status, destinations: state.deliveries.map(d => d.destination), expires_at: state.expires_at };
    });
    api.get<{ Params: { id: string } }>('/v1/messages/:id', async request => {
      const result = hub.get((request as any).sourceId, request.params.id);
      if (!result) throw new HubError('not_found', 404); return result;
    });
  });
  return app;
}
