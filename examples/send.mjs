import { readFileSync } from 'node:fs';
const [baseUrl, tokenFile, eventKey, messageFile] = process.argv.slice(2);
if (!baseUrl || !tokenFile || !eventKey || !messageFile) {
  console.error('Usage: node examples/send.mjs BASE_URL TOKEN_FILE EVENT_KEY MESSAGE_FILE');
  process.exit(1);
}
try {
  const response = await fetch(new URL('/v1/messages', baseUrl), {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${readFileSync(tokenFile,'utf8').trim()}`,
      'Content-Type': 'application/json', 'Idempotency-Key': eventKey,
    },
    body: readFileSync(messageFile,'utf8'),
  });
  console.log(JSON.stringify({ http_status: response.status, request_id: response.headers.get('x-request-id'), result: await response.json() }));
  if (!response.ok) process.exitCode = 1;
} catch {
  console.error('Request failed; retry with the same event key and unchanged message file.');
  process.exitCode = 1;
}
