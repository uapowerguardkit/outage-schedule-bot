import { setTimeout as sleep } from 'node:timers/promises';
import { API_BASE } from '../config/constants.mjs';

const createsMessage = new Set(['sendMessage', 'sendPhoto', 'sendMediaGroup']);

export async function telegramRequest(method, payload, wait = sleep) {
  const url = API_BASE + '/' + method;
  const options = payload === undefined ? {} : { method: 'POST', body: payload };
  if (payload !== undefined && !(payload instanceof FormData)) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(payload);
  }

  // A lost response to a send can mean Telegram already created the message.
  // Only retry such sends when Telegram explicitly rejected them.
  const safeToReplay = !createsMessage.has(method);
  for (let attempt = 1; attempt <= 3; attempt++) {
    let delay = 500 * attempt;
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
      const json = await response.json();
      if (json.ok || attempt === 3) return json;
      if (json.error_code === 429) {
        const seconds = Number(json.parameters?.retry_after ?? json.description?.match(/retry after (\d+)/i)?.[1]);
        if (seconds > 60) return json;
        delay = seconds > 0 ? seconds * 1000 + 250 : 1000 * attempt;
      } else {
        const rejectedDownload = json.error_code === 400 && /failed to get HTTP URL content/i.test(json.description);
        if (!rejectedDownload && !(safeToReplay && json.error_code >= 500)) return json;
      }
    } catch (err) {
      if (!safeToReplay || attempt === 3) throw err;
    }
    console.warn(`Повтор Telegram ${method} через ${delay} мс (${attempt}/3).`);
    await wait(delay);
  }
}
