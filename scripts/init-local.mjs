import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
process.umask(0o077);
if (existsSync('config.local.yaml') || existsSync('secrets')) throw new Error('Local config or secrets already exist; refusing to overwrite.');
mkdirSync('secrets', { mode: 0o700 });
const token = randomBytes(32).toString('base64url');
writeFileSync('secrets/source-token', token + '\n', { mode: 0o600 });
writeFileSync('secrets/source-token.sha256', createHash('sha256').update(token).digest('hex') + '\n', { mode: 0o600 });
writeFileSync('config.local.yaml', `server:
  host: 127.0.0.1
  port: 8787
storage:
  path: ./data/notify.sqlite
sources:
  agent_runner:
    token_hash_file: ./secrets/source-token.sha256
    allowed_destinations: [local-hook]
destinations:
  local-hook:
    provider: webhook
    identity_version: "1"
    options:
      url: http://127.0.0.1:8788/notify
routes:
  - id: agent-completed
    match:
      source: agent_runner
      type: agent.run.completed
    send_to: [local-hook]
`, { mode: 0o600 });
console.log('Created config.local.yaml and secrets/. Start a local receiver on 127.0.0.1:8788 or configure your destination before serving.');
