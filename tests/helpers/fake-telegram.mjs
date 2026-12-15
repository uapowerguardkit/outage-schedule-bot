// Loaded in an isolated child process only. Never call Telegram in these tests.
import { appendFileSync, readFileSync } from 'node:fs';
const replies = JSON.parse(readFileSync('responses.json'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
globalThis.fetch = async (url, { body }) => {
  if (url.startsWith('https://raw.githubusercontent.com/')) return new Response(png);
  const method = url.split('/').pop();
  if (method === 'getMe') return Response.json({ ok: true, result: { username: 'test' } });
  if (method === 'getUpdates') return Response.json({ ok: true, result: [] });
  const fields = body instanceof FormData ? Object.fromEntries(body) : JSON.parse(body);
  appendFileSync('calls.log', JSON.stringify({ method, chat: fields.chat_id, message: fields.message_id }) + '\n');
  return Response.json(replies[method]?.shift() ?? { ok: true, result: true });
};
