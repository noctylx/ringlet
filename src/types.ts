export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface Message {
  type: string; title: string; body: string; format: 'text' | 'markdown';
  severity: 'info' | 'warning' | 'error' | 'critical'; tags: string[];
  expires_in_seconds: number; metadata: Record<string, Json>; extensions: Record<string, Json>;
  subtitle?: string; subject?: string; correlation_id?: string; url?: string; occurred_at?: string;
}
export interface Mapping { field?: string; option?: string; secret?: string; literal?: Json; omit_if_missing?: boolean }
export interface HttpProvider {
  driver: 'http'; options_schema: any; credentials_schema: any;
  export?: { metadata_keys?: string[]; extension_namespaces?: string[] };
  request: { method: 'POST' | 'PUT'; url: string; encoding: 'json' | 'form'; headers?: Record<string, Mapping>; body: Record<string, Mapping> };
  response: { accepted: { http_status: number[]; json_equals?: Condition[] }; permanent_errors?: Condition[]; retryable_errors?: Condition[]; provider_message_id_path?: string[] };
}
export interface Condition { path: string[]; value: Json; code?: string }
type Route = {
  id: string;
  match: { source?: string; type?: string; severity?: string; tags_all?: string[]; metadata?: Record<string, Json> };
} & (
  | { record_only: true; send_to?: never; presentation?: never }
  | { record_only?: never; send_to: string[]; presentation?: Record<string, Json> }
);
export interface Config {
  server: { host: string; port: number; body_limit_bytes: number; metrics_token_hash_file?: string; metrics_token_hash?: string };
  storage: { path: string; history_retention_days: number; idempotency_retention_days: number; max_pending_deliveries: number; max_recorded_messages: number };
  delivery: { concurrency: number; per_destination_concurrency: number; request_timeout_seconds: number; lease_seconds: number; max_attempts: number; retry_delays_seconds: number[] };
  sources: Record<string, { token_hash_file: string; token_hash: string; allowed_destinations: string[]; max_expires_in_seconds: number; rate_limit_per_minute: number }>;
  destinations: Record<string, { provider: string; identity_version: string; credential_file?: string; options: Record<string, any> }>;
  providers: Record<string, HttpProvider>;
  routes: Route[];
}
export interface Prepared {
  destination_id: string; provider: string; destination_fingerprint: string;
  prepared: Record<string, any>; transport: Record<string, any>;
  retry_policy: { max_attempts: number; retry_delays_seconds: number[] };
}
export interface Task extends Prepared { id: string; lease_token?: string; attempt_count?: number }
export type SendResult = { kind: 'accepted'; providerMessageId?: string; httpStatus?: number } | { kind: 'retryable' | 'permanent_failure'; code: string; httpStatus?: number; retryAfterMs?: number };
export class HubError extends Error {
  constructor(public code: string, public status = 400, public details: { retryAfterSeconds?: number; messageId?: string; reason?: string } = {}) { super(code); }
}
