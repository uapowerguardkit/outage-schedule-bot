import assert from 'node:assert/strict';
import test from 'node:test';
import { telegramRequest } from '../src/telegram/request.mjs';
import { photoForm } from '../src/telegram/media.mjs';
import { OUTAGE_IMAGES_BASE } from '../src/config/constants.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const ok = { ok: true, result: true };

test('honors retry_after for edits and explicitly rejected sends', async t => {
  const delays = [];
  let attempt = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempt++;
    if (attempt === 1) return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 6 } });
    if (attempt === 3) return Response.json({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 8' });
    return Response.json(ok);
  });
  for (const method of ['editMessageMedia', 'sendPhoto']) {
    assert.deepEqual(await telegramRequest(method, new FormData(), ms => delays.push(ms)), ok);
  }
  assert.deepEqual(delays, [6250, 8250]);
});

test('retries safe edits on a lost response and server error, but never blindly resends', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 2) return Response.json({ ok: false, error_code: 502 });
    if (calls === 3) return Response.json(ok);
    throw new Error('connection lost');
  });
  const now = () => {};
  assert.deepEqual(await telegramRequest('editMessageMedia', {}, now), ok);
  for (const method of ['sendPhoto', 'sendMessage', 'sendMediaGroup']) {
    await assert.rejects(telegramRequest(method, {}, now), /connection lost/);
  }
  assert.equal(calls, 6);
});

test('exhausted retries and permanent Telegram errors are returned to the caller', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: false, error_code: ++calls <= 3 ? 429 : 400 }));
  assert.equal((await telegramRequest('editMessageMedia', {}, () => {})).error_code, 429);
  assert.equal((await telegramRequest('editMessageMedia', {}, () => {})).error_code, 400);
  assert.equal(calls, 4);
});

test('downloads fresh PNGs, retries HTTP and truncated responses, and attaches the correct files', async t => {
  const a = OUTAGE_IMAGES_BASE + 'kyiv/a.png';
  const b = OUTAGE_IMAGES_BASE + 'kyiv/b.png';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url);
    if (requests.length === 1) return new Response(null, { status: 503 });
    if (requests.length === 2) return new Response(png.subarray(0, 24));
    return new Response(png);
  });
  const single = await photoForm({ chat_id: '-1', message_thread_id: 42, photo: a, caption: 'Тест' });
  assert.equal(single.get('message_thread_id'), '42');
  assert.equal(single.get('caption'), 'Тест');
  assert.equal(single.get('photo').type, 'image/png');
  assert.deepEqual(Buffer.from(await single.get('photo').arrayBuffer()), png);
  const media = [a, b].map((url, i) => ({ type: 'photo', media: url, caption: i ? '' : 'Тест' }));
  const album = await photoForm({ chat_id: '-1', media });
  const edit = await photoForm({ chat_id: '-1', message_id: 21, media: media[0] });
  assert.equal(edit.get('message_id'), '21');
  assert.equal(edit.get('image0').size, png.length);
  assert.deepEqual(JSON.parse(edit.get('media')), { type: 'photo', media: 'attach://image0', caption: 'Тест' });
  assert.deepEqual(JSON.parse(album.get('media')), media.map((item, i) => ({ ...item, media: 'attach://image' + i })));
  assert.equal(album.get('image1').size, png.length);
  await assert.rejects(photoForm({ photo: 'https://example.org/a.png' }), /Invalid schedule/);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(url => /\.png\?cb=\d+$/.test(url)));
});
