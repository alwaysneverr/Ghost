/**
 * Mirrors the homelab's ntfy topic: keeps one long request open to ntfy's JSON stream
 * (GET <url>/<topic>/json, one JSON object a line) and turns each message into a notice.
 * The scripts that post to ntfy, and the ntfy phone app, carry on as they were.
 *
 * Stream events (https://docs.ntfy.sh/subscribe/api/): open, keepalive, message,
 * message_delete, message_clear, poll_request. Only message is passed on.
 */

import { escapeMarkdown } from 'discord.js';

const MAX_MESSAGE_CHARS = 600;
const BACKOFF_FIRST_MS = 1000;
const BACKOFF_MAX_MS = 60_000;
// ntfy sends a keepalive every 45 seconds, so this long without a line means the
// connection died without closing.
const SILENCE_MS = 120_000;
const REMEMBERED_IDS = 500;

// The emoji for the tags the homelab's scripts use; ntfy's apps show the same ones.
const TAG_EMOJI = {
  warning: '⚠️',
  rotating_light: '🚨',
  white_check_mark: '✅',
  heavy_check_mark: '✔️',
  x: '❌',
  skull: '💀',
  fire: '🔥',
  zap: '⚡',
  electric_plug: '🔌',
  battery: '🔋',
  floppy_disk: '💾',
  cd: '💿',
  package: '📦',
  tada: '🎉',
  computer: '💻',
  thermometer: '🌡️',
};

export function parseNtfyLine(line) {
  try {
    const event = JSON.parse(line);
    return event && typeof event === 'object' ? event : null;
  } catch {
    return null;
  }
}

// The notice for a stream event, or null for anything that isn't a message.
export function ntfyNotice(event) {
  if (event?.event !== 'message' || !event.id) return null;
  const priority = Number(event.priority) || 3; // ntfy leaves out the default
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const emoji = tags.map((tag) => TAG_EMOJI[tag]).find(Boolean) ?? '';
  let message = String(event.message ?? '').trim();
  if (message.length > MAX_MESSAGE_CHARS) message = `${message.slice(0, MAX_MESSAGE_CHARS)}…`;
  const title = event.title ? `**${escapeMarkdown(String(event.title))}**` : '';
  const text = escapeMarkdown(message);
  return {
    source: 'ntfy',
    id: String(event.id),
    title: String(event.title ?? ''),
    message,
    time: Number(event.time) > 0 ? Number(event.time) * 1000 : Date.now(), // ntfy: seconds
    priority,
    urgent: priority >= 4,
    emoji,
    line: title && text ? `${title}: ${text}` : title || text || '(empty message)',
  };
}

// Connects, and reconnects with backoff whenever the stream ends or fails, asking for
// what came after the last message seen. Returns { stop }.
export function startNtfyRelay({
  url,
  topic,
  minPriority = 1,
  onNotice,
  fetchImpl = (...args) => globalThis.fetch(...args),
  backoffFirstMs = BACKOFF_FIRST_MS,
  silenceMs = SILENCE_MS,
}) {
  let lastId = null;
  const seen = new Set();
  let stopped = false;
  let controller = null;
  let wake = null;
  let sleeping = null;
  let connected = false;

  function handle(line) {
    const notice = ntfyNotice(parseNtfyLine(line));
    if (!notice || seen.has(notice.id)) return;
    seen.add(notice.id);
    if (seen.size > REMEMBERED_IDS) seen.delete(seen.values().next().value);
    lastId = notice.id;
    if (notice.priority < minPriority) return;
    Promise.resolve(onNotice(notice)).catch((error) =>
      console.error(`⚠️  ntfy relay: couldn't pass on a message: ${error.message}`)
    );
  }

  // One connection, until it ends. Sets connected once ntfy answers.
  async function listen() {
    connected = false;
    controller = new AbortController();
    const address = new URL(`${url.replace(/\/+$/, '')}/${encodeURIComponent(topic)}/json`);
    if (lastId) address.searchParams.set('since', lastId);

    let silence = null;
    const quiet = () => {
      clearTimeout(silence);
      silence = setTimeout(() => controller.abort(new Error('no keepalive')), silenceMs);
    };
    try {
      quiet();
      const response = await fetchImpl(address, { signal: controller.signal });
      if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
      connected = true;
      // Not the topic: on an open ntfy, knowing its name is enough to read and post to it.
      console.log(`📣 ntfy relay connected${lastId ? ` (since ${lastId})` : ''}.`);
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body) {
        quiet();
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (line) handle(line);
        }
      }
      if (buffer.trim()) handle(buffer.trim());
    } finally {
      clearTimeout(silence);
    }
  }

  async function run() {
    let backoff = backoffFirstMs;
    while (!stopped) {
      try {
        await listen();
        if (!stopped) console.warn('⚠️  ntfy relay: the stream ended, reconnecting.');
      } catch (error) {
        if (stopped) break;
        const reason = controller?.signal.reason?.message ?? error.message;
        console.warn(`⚠️  ntfy relay: ${reason}. Trying again in ${Math.round(backoff / 1000)}s.`);
      }
      if (stopped) break;
      if (connected) backoff = backoffFirstMs;
      await new Promise((resolve) => {
        wake = resolve;
        sleeping = setTimeout(resolve, backoff);
      });
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }

  const done = run();
  return {
    done,
    stop() {
      stopped = true;
      controller?.abort();
      clearTimeout(sleeping);
      wake?.();
      return done;
    },
  };
}
