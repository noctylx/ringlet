import { describe, expect, it } from 'vitest';
import { normalize, contentHash } from '../src/message.js';

const message = { type: 'agent.run.completed', title: '完成', body: '正文' };
describe('message contract and canonicalization', () => {
  it('canonicalizes defaults, tags, time and object keys without changing body', () => {
    const a = normalize({ ...message, tags: ['b', 'a', 'b'], occurred_at: '2030-01-02T11:04:05+08:00', extensions: { 'com.example.agent': { b: 2, a: 1 } } });
    const b = normalize({ ...message, severity: 'info', format: 'text', expires_in_seconds: 1800, metadata: {}, tags: ['a', 'b'], occurred_at: '2030-01-02T03:04:05Z', extensions: { 'com.example.agent': { a: 1, b: 2 } } });
    expect(contentHash(a)).toBe(contentHash(b));
    expect(a.body).toBe('正文');
    expect(contentHash(a)).not.toBe(contentHash(normalize({ ...a, body: '正文 ' })));
  });
  it.each([
    { severity: 'urgent' }, { source: 'spoof' }, { metadata: { nested: {} } },
    { title: '  ' }, { title: 'x\u0000' }, { url: 'https://user@example.com' },
    { occurred_at: '2030-01-02T03:04:05.1234Z' }, { metadata: { n: Number.MAX_SAFE_INTEGER + 1 } },
    { extensions: { 'com.example.agent': { a: { a: { a: { a: { a: {} } } } } } } },
    { extensions: JSON.parse('{"com.example.agent":{"__proto__":1}}') },
  ])('rejects unsafe or unsupported fields %j', extra => expect(() => normalize({ ...message, ...extra })).toThrow());
  it('enforces Unicode and byte budgets independently', () => {
    expect(normalize({ ...message, title: '😀'.repeat(256) }).title).toHaveLength(512);
    expect(() => normalize({ ...message, title: '😀'.repeat(257) })).toThrow();
    expect(() => normalize({ ...message, metadata: Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, '界'.repeat(256)])) })).toThrow();
  });
});
