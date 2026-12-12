import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
function rewriteRefs(value, prefix) {
  if (Array.isArray(value)) return value.map(v => rewriteRefs(v, prefix));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, k === '$ref' ? v.replace('#/definitions/', prefix) : rewriteRefs(v,prefix)]));
  return value;
}
export function buildOpenApi() {
  const input = load('../schemas/message-v1.schema.json');
  const responses = load('../schemas/responses-v1.schema.json');
  const { $schema, definitions, ...message } = input;
  const ref = name => ({ $ref: '#/components/schemas/' + name });
  const headers = {
    'X-Request-ID': { description:'Server-generated tracing ID; client supplied values are ignored.',schema:{type:'string',pattern:'^req_[a-f0-9-]+$'} },
    'Cache-Control': { schema:{type:'string',const:'no-store'} },
  };
  const response = (description,name,extra={}) => ({description,headers:{...headers,...extra},content:{'application/json':{schema:ref(name)}}});
  const error = (description,extra={}) => response(description,'Error',extra);
  const authError = error('Missing or invalid source token.',{'WWW-Authenticate':{schema:{type:'string',const:'Bearer realm="ringlet"'}}});
  return {
    openapi:'3.1.0',
    info:{title:'Ringlet HTTP API',version:'1.2.0',description:'Protocol v1. Durable notification intake and source-scoped status queries. Recorded messages are stored locally with zero deliveries. Provider acceptance does not imply device delivery. Semantic message validation applies in addition to JSON Schema; see docs/message-format.md.'},
    servers:[{url:'http://127.0.0.1:8787'}],
    security:[{SourceToken:[]}],
    paths:{
      '/v1/messages':{post:{operationId:'submitMessage',summary:'Atomically accept and route a notification',parameters:[{name:'Idempotency-Key',in:'header',required:true,description:'Stable event identifier scoped to the authenticated source. Reuse unchanged on transport/429/503 retries. No spaces.',schema:{type:'string',minLength:1,maxLength:128,pattern:'^[!-~]+$'}}],requestBody:{required:true,content:{'application/json':{schema:ref('MessageInput')}}},responses:{
        '202':response('New message durably queued for delivery or recorded locally by an explicit record-only rule.','Submission',{Location:{schema:{type:'string'}}}),
        '200':response('Same key and canonical content; original message replayed.','Submission',{Location:{schema:{type:'string'}}}),
        '400':error('Invalid JSON, idempotency key, message schema or semantic bounds.'),'401':authError,
        '409':error('Same source and idempotency key with different canonical content.'),
        '410':error('Message history pruned; idempotency tombstone prevents redelivery.'),
        '413':error('Request exceeds configured byte limit.'),'415':error('Content-Type must be application/json, optionally with charset.'),
        '422':error('No route or a destination cannot prepare the message; nothing was enqueued.'),
        '429':error('Source quota exhausted. Existing identical replays do not consume quota.',{'Retry-After':{description:'Seconds until at least one token refills; rounded up.',schema:{type:'integer',minimum:1}}}),
        '503':error('Intake stopped or storage/capacity unavailable. Retry unchanged with the same key.'),
      }}},
      '/v1/messages/{id}':{get:{operationId:'getMessage',summary:'Read status for a message owned by the authenticated source',parameters:[{name:'id',in:'path',required:true,schema:{type:'string'}}],responses:{'200':response('Per-destination status; no message content or credentials.','MessageStatus'),'401':authError,'404':error('Absent or not owned by this source.'),'503':error('Storage unavailable.')}}},
      '/health/live':{get:{operationId:'liveness',security:[],responses:{'200':response('Process is alive.','Health')}}},
      '/health/ready':{get:{operationId:'readiness',security:[],responses:{'200':response('Database and scheduler ready.','Health'),'503':response('Not ready or stopping.','Health')}}},
      '/metrics':{get:{
        operationId:'readMetrics', summary:'Read optional Prometheus metrics', security:[{MetricsToken:[]}],
        responses:{
          '200':{description:'Queue, attempt and process metrics in Prometheus text format.',headers,content:{'text/plain':{schema:{type:'string'}}}},
          '401':error('Missing or invalid metrics token.',{'WWW-Authenticate':{schema:{type:'string',const:'Bearer realm="ringlet"'}}}),
          '404':error('Metrics collection is disabled.'),'503':error('Storage unavailable.'),
        },
      }},
    },
    components:{securitySchemes:{
      SourceToken:{type:'http',scheme:'bearer',description:'High entropy source token. Use HTTPS outside loopback.'},
      MetricsToken:{type:'http',scheme:'bearer',description:'Dedicated metrics token configured via server.metrics_token_hash_file.'},
    },schemas:{
      MessageInput:rewriteRefs(message,'#/components/schemas/Message_'),
      ...Object.fromEntries(Object.entries(definitions).map(([name,s])=>['Message_'+name,rewriteRefs(s,'#/components/schemas/Message_')])),
      ...Object.fromEntries(Object.entries(responses.definitions).map(([name,s])=>[name,rewriteRefs(s,'#/components/schemas/')])),
    }},
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text=JSON.stringify(buildOpenApi(),null,2)+'\n'; const path=new URL('../docs/openapi.json',import.meta.url);
  if(process.argv.includes('--check')) { if(readFileSync(path,'utf8')!==text) {console.error('OpenAPI is stale. Run pnpm docs:generate.');process.exitCode=1;} }
  else writeFileSync(path,text);
}
