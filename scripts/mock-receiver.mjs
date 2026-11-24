import { createServer } from 'node:http';
// Development fixture: records identifiers only and never forwards to a real provider.
createServer((request, response) => {
  let length = 0; const chunks = [];
  request.on('data', chunk => { length += chunk.length; if (length > 65536) request.destroy(); else chunks.push(chunk); });
  request.on('end', () => {
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      console.log(JSON.stringify({ message_id: value.message_id, delivery_id: value.delivery_id }));
      response.writeHead(204).end();
    } catch { response.writeHead(400).end(); }
  });
}).listen(8788, process.env.MOCK_RECEIVER_HOST ?? '127.0.0.1', () => console.log('Mock receiver listening on port 8788'));
