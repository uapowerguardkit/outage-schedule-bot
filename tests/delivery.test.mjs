import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTAGE_IMAGES_BASE } from '../src/config/constants.mjs';

const a = OUTAGE_IMAGES_BASE + 'kyiv/a.png';
const b = OUTAGE_IMAGES_BASE + 'kyiv/b.png';
const single = { image_url: a, message_id: 42, caption: 'original' };
const failure = description => ({ ok: false, error_code: 400, description });
const sent = { ok: true, result: { message_id: 91 } };

function run(t, map, replies, status = 0) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'graphenko-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const mapFile = path.join(cwd, 'graphenko-chats.json');
  writeFileSync(mapFile, JSON.stringify(map));
  writeFileSync(path.join(cwd, 'responses.json'), JSON.stringify(replies));
  const result = spawnSync(process.execPath, [
    '--import', new URL('./helpers/fake-telegram.mjs', import.meta.url).href,
    fileURLToPath(new URL('../index.mjs', import.meta.url)),
  ], { cwd, env: { BOT_TOKEN: 'test' }, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, status, result.stdout + result.stderr);
  const calls = readFileSync(path.join(cwd, 'calls.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { calls, methods: calls.map(c => c.method), map: Object.assign({}, ...JSON.parse(readFileSync(mapFile))) };
}

test('media failure retains the existing post, reports failure and still processes other chats', t => {
  const result = run(t, [{ '-1': single }, { '-2': single }], {
    editMessageMedia: Array(3).fill(failure('Bad Request: failed to get HTTP URL content')),
  }, 10);
  assert.deepEqual(result.methods, [...Array(4).fill('editMessageMedia'), 'pinChatMessage']);
  assert.deepEqual(result.map['-1'], single);
});

test('a missing message is replaced and pinned once', t => {
  const result = run(t, [{ '-1': single }], {
    editMessageMedia: [failure('Bad Request: message to edit not found')], sendPhoto: [sent],
  });
  assert.deepEqual(result.methods, ['editMessageMedia', 'sendPhoto', 'pinChatMessage']);
  assert.equal(result.map['-1'].message_id, 91);
});

test('a failed album switch cannot erase the previous single post', t => {
  const changed = { ...single, image_url: [a, b] };
  const result = run(t, [{ '-1': changed }], { sendMediaGroup: [failure('invalid media')] }, 10);
  assert.deepEqual(result.methods, ['sendMediaGroup']);
  assert.deepEqual(result.map['-1'], changed);
});

test('an album is retired only after a replacement is delivered and pinned', t => {
  const result = run(t, [{ '-1': { image_url: b, message_ids: [5, 6] } }], { sendPhoto: [sent] });
  assert.deepEqual(result.methods, ['sendPhoto', 'pinChatMessage', 'deleteMessage', 'deleteMessage']);
  assert.deepEqual(result.calls.slice(-2).map(c => c.message), [5, 6]);
  assert.equal(result.map['-1'].message_id, 91);
  assert.equal(result.map['-1'].message_ids, undefined);
});

const migrated = { ...failure('group chat was upgraded to a supergroup chat'), parameters: { migrate_to_chat_id: -1002 } };

test('a migrated group cannot overwrite the active supergroup or send twice', t => {
  const current = { ...single, image_url: b, caption: 'current' };
  const result = run(t, [{ '-1002': current }, { '-1': { image_url: a, caption: 'old' } }], {
    sendPhoto: [migrated],
  });
  assert.deepEqual(result.map, { '-1002': current });
  assert.deepEqual(result.methods, ['editMessageMedia', 'pinChatMessage', 'sendPhoto']);
});

test('migration carries the schedule but never carries message IDs into a new group', t => {
  const result = run(t, [{ '-1': single }], { editMessageMedia: [migrated] });
  assert.deepEqual(result.map, { '-1002': { image_url: a, caption: 'original' } });
  assert.deepEqual(result.methods, ['editMessageMedia']);
});

test('a temporary media rejection retries the album item without replacing the album', t => {
  const album = { image_url: [a, b], message_ids: [7, 8], caption: 'schedule' };
  const result = run(t, [{ '-1': album }], {
    editMessageMedia: [failure('Bad Request: failed to get HTTP URL content')],
  });
  assert.deepEqual(result.methods, ['editMessageMedia', 'editMessageMedia', 'editMessageMedia', 'pinChatMessage']);
  assert.deepEqual(result.calls.map(c => String(c.message)), ['7', '7', '8', '7']);
  assert.deepEqual(result.map['-1'], album);
});
