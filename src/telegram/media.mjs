import { setTimeout as sleep } from 'node:timers/promises';
import { cacheBustedUrl, isValidOutageImageUrl } from '../utils/url.mjs';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const endChunk = Buffer.from('0000000049454e44ae426082', 'hex');

// The process runs once per workflow. Share only successful downloads within it.
const images = new Map();

export async function downloadPhoto(url) {
  if (!isValidOutageImageUrl(url)) throw new Error('Invalid schedule image URL');
  if (images.has(url)) return images.get(url);

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(cacheBustedUrl(url), { signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Schedule download HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.subarray(0, signature.length).equals(signature) ||
          !bytes.subarray(-endChunk.length).equals(endChunk)) {
        throw new Error('Invalid or incomplete schedule PNG');
      }
      const file = new Blob([bytes], { type: 'image/png' });
      images.set(url, file);
      return file;
    } catch (err) {
      if (attempt === 3) throw err;
      console.warn(`Повтор завантаження PNG (${attempt}/3): ${err.message}`);
      await sleep(500 * attempt);
    }
  }
}

// Telegram expects a file field for sendPhoto and attach:// references
// inside the JSON media parameter for edits and albums.
export async function photoForm({ photo, media, ...fields }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  if (media === undefined) {
    form.set('photo', await downloadPhoto(photo), 'schedule.png');
  } else {
    const items = Array.isArray(media) ? media : [media];
    const attached = [];
    for (const [index, item] of items.entries()) {
      const name = 'image' + index;
      form.set(name, await downloadPhoto(item.media), name + '.png');
      attached.push({ ...item, media: 'attach://' + name });
    }
    form.set('media', JSON.stringify(Array.isArray(media) ? attached : attached[0]));
  }
  return form;
}
