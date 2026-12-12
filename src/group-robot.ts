import { createHmac } from 'node:crypto';
import { HubError, type Message } from './types.js';

export function isGroupRobot(provider: string) {
  return provider === 'feishu-bot' || provider === 'lark-bot';
}

const localHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function parseGroupRobotCredentials(text: string): { webhookUrl: string; signingSecret?: string } {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(data).some(key => key !== 'webhook_url' && key !== 'signing_secret') ||
      typeof data.webhook_url !== 'string' ||
      (data.signing_secret !== undefined && (typeof data.signing_secret !== 'string' || !data.signing_secret.trim()))) {
    throw new Error('invalid_robot_credentials');
  }
  let endpoint: URL;
  try { endpoint = new URL(data.webhook_url); }
  catch { throw new Error('invalid_robot_endpoint'); }
  if (endpoint.username || endpoint.password || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && localHosts.has(endpoint.hostname)))) {
    throw new Error('invalid_robot_endpoint');
  }
  return { webhookUrl: endpoint.href, signingSecret: data.signing_secret };
}

export function prepareGroupRobotMessage(message: Message) {
  const text = [message.title, message.body, ...(message.url ? [message.url] : [])].join('\n\n');
  const body = { msg_type: 'text', content: { text } };
  // Reserve room for signing even if credentials are rotated from unsigned to signed.
  const signedSize = Buffer.byteLength(JSON.stringify({ ...body, timestamp: '0'.repeat(16), sign: '0'.repeat(44) }));
  if (signedSize > 20_000) throw new HubError('unsupported_content', 422, { reason: 'robot_payload_over_20000_bytes' });
  return body;
}

export function groupRobotSignature(signingSecret: string) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  // The robot protocol uses timestamp and secret as the HMAC key and an empty message.
  const sign = createHmac('sha256', `${timestamp}\n${signingSecret}`).digest('base64');
  return { timestamp, sign };
}
