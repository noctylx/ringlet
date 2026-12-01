import { createServer } from 'node:http';
// Development fixture: records identifiers or route names and keeps traffic local.
const providerReplies = new Map([
  ['/feishu', { code: 0 }],
  ['/lark', { code: 0 }],
  ['/ntfy', { id: 'sample-receipt' }],
]);
createServer((request, response) => {
  let length = 0; const chunks = [];
  request.on('data', chunk => { length += chunk.length; if (length > 65536) request.destroy(); else chunks.push(chunk); });
  request.on('end', () => {
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const reply = providerReplies.get(request.url);
      if (reply) {
        console.log(JSON.stringify({ mock_route: request.url }));
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
        return;
      }
      console.log(JSON.stringify({ message_id: value.message_id, delivery_id: value.delivery_id }));
      response.writeHead(204).end();
    } catch { response.writeHead(400).end(); }
  });
}).listen(8788, process.env.MOCK_RECEIVER_HOST ?? '127.0.0.1', () => console.log('Mock receiver listening on port 8788'));
