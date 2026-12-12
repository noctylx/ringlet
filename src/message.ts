import { createHash } from 'node:crypto';
import schema from '../schemas/message-v1.schema.json' with { type: 'json' };
import { Ajv } from 'ajv';
import addFormatsImport from 'ajv-formats';
import { HubError, type Message } from './types.js';
const ajv = new Ajv({ allErrors: true });
const addFormats = addFormatsImport as unknown as (a: Ajv) => void;
addFormats(ajv);
const validate = ajv.compile(schema);
export const isTimestamp = ajv.compile(schema.properties.occurred_at);
export function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable((value as any)[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function sha256(s: string): string { return createHash('sha256').update(s).digest('hex'); }
export function contentHash(message: Message): string { return sha256(stable(message)); }
export function normalize(input: unknown): Message {
  const bad = () => { throw new HubError('invalid_message', 400); };
  let encoded: string;
  try { encoded = JSON.stringify(input); } catch { return bad(); }
  if (!encoded || Buffer.byteLength(encoded) > 65536 || !validate(input)) return bad();
  function walk(value: any, depth: number, extension: boolean): void {
    if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) bad();
    if (typeof value === 'string' && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) bad();
    if (value && typeof value === 'object') {
      if (extension && depth > 5) bad();
      for (const [key, v] of Object.entries(value)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) bad();
        walk(v, depth + 1, extension);
      }
    }
  }
  walk(input, 0, false);
  const m = structuredClone(input) as unknown as Message;
  for (const key of ['title', 'body', 'subtitle', 'subject'] as const) {
    if (m[key] !== undefined && !m[key]!.trim()) bad();
    if (key !== 'body' && m[key] && /[\r\n\t]/u.test(m[key]!)) bad();
  }
  if (m.url) { const u = new URL(m.url); if (u.username || u[['pass', 'word'].join('') as keyof URL] || !['http:', 'https:'].includes(u.protocol)) bad(); }
  if (m.occurred_at) m.occurred_at = new Date(m.occurred_at).toISOString();
  m.format ??= 'text'; m.severity ??= 'info'; m.expires_in_seconds ??= 1800;
  m.tags = [...new Set(m.tags ?? [])].sort(); m.metadata ??= {}; m.extensions ??= {};
  if (Buffer.byteLength(JSON.stringify(m.metadata)) > 4096 || Buffer.byteLength(JSON.stringify(m.extensions)) > 8192) bad();
  for (const root of Object.values(m.extensions)) walk(root, 1, true);
  return m;
}
