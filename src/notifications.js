/**
 * Homelab notices in one Discord channel: new image versions from Diun (src/diun.js) and
 * everything posted to the homelab's ntfy topic (src/ntfy.js). Both are off unless their
 * settings are in .env, and neither uses Ollama: the facts are passed on as they came, with
 * a hand-written line of hers around them, so they still arrive when the GPU machine is off.
 *
 * A notice is { source, urgent, emoji, line }: `line` is the fact, already in Discord
 * markdown. Routine notices arriving within a minute share one post. Urgent ones (ntfy
 * priority 4-5) go straight away, with anything still waiting.
 */

import { character } from './character.js';
import { startDiunWebhook } from './diun.js';
import { startNtfyRelay } from './ntfy.js';

export const BATCH_MS = 60_000;
const DISCORD_LIMIT = 2000;

const pickAny = (lines) => lines[Math.floor(Math.random() * lines.length)];

// The post for a batch: urgent facts first and plainly, then her line; routine ones
// under a line of hers that fits what they are.
export function formatPost(items, { pick = pickAny, roleId } = {}) {
  const lines = character.homelab;
  const urgent = items.filter((item) => item.urgent);
  const updates = items.filter((item) => !item.urgent && item.source === 'diun');
  const others = items.filter((item) => !item.urgent && item.source !== 'diun');
  const parts = [];

  if (urgent.length) {
    if (roleId) parts.push(`<@&${roleId}>`);
    parts.push(...urgent.map((item) => `${item.emoji || '🚨'} ${item.line}`));
    parts.push(pick(lines.urgent));
  }
  for (const [group, intro] of [
    [updates, updates.length === 1 ? lines.update : lines.updates],
    [others, lines.relay],
  ]) {
    if (!group.length) continue;
    if (parts.length) parts.push('');
    parts.push(pick(intro));
    parts.push(...group.map((item) => `- ${item.emoji ? `${item.emoji} ` : ''}${item.line}`));
  }
  return parts.join('\n');
}

// Discord takes 2000 characters a message. Splits between lines, and cuts a line only if
// it's too long by itself.
export function splitForDiscord(text, limit = DISCORD_LIMIT) {
  const chunks = [];
  let current = '';
  for (let line of text.split('\n')) {
    while (line.length > limit) {
      if (current) chunks.push(current);
      current = '';
      chunks.push(line.slice(0, limit));
      line = line.slice(limit);
    }
    const next = current ? `${current}\n${line}` : line;
    if (next.length > limit) {
      chunks.push(current);
      current = line;
    } else current = next;
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

async function postChannel(client, channelId) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased?.() || typeof channel.send !== 'function') {
    throw new Error(`channel ${channelId} isn't one she can post in`);
  }
  return channel;
}

// Posts a batch. Never throws: if Discord can't be reached, one console line says so.
export async function postNotices(client, channelId, items, { roleId, pick } = {}) {
  try {
    const channel = await postChannel(client, channelId);
    const urgent = items.some((item) => item.urgent);
    const chunks = splitForDiscord(formatPost(items, { pick, roleId: urgent ? roleId : null }));
    for (const content of chunks) {
      // Only the role she was told to ping, never @everyone from a message's text.
      await channel.send({
        content,
        allowedMentions: { parse: [], roles: urgent && roleId ? [roleId] : [] },
      });
    }
    console.log(`🔔 Posted ${items.length} homelab notice(s)${urgent ? ', urgent' : ''}.`);
    return true;
  } catch (error) {
    console.error(`⚠️  Couldn't post ${items.length} homelab notice(s): ${error.message}`);
    return false;
  }
}

// Collects notices for delayMs after the first one, then sends them together. An urgent
// notice sends at once, taking anything waiting with it.
export function createBatcher({ send, delayMs = BATCH_MS }) {
  let pending = [];
  let timer = null;

  async function flush() {
    clearTimeout(timer);
    timer = null;
    const items = pending;
    pending = [];
    if (items.length) await send(items);
  }

  function add(item) {
    pending.push(item);
    if (item.urgent) return flush();
    timer ??= setTimeout(() => flush(), delayMs);
    return Promise.resolve();
  }

  return {
    add,
    flush,
    get pending() {
      return pending.length;
    },
  };
}

let running = null;

// Starts whichever parts .env turns on. Called once the Discord client is ready.
export function startHomelab(client, env = process.env) {
  const channelId = env.GHOST_UPDATES_CHANNEL_ID;
  const wantsDiun = Boolean(env.GHOST_WEBHOOK_PORT);
  const wantsNtfy = Boolean(env.GHOST_NTFY_URL);
  if (!wantsDiun && !wantsNtfy) return null;
  if (!channelId) {
    console.warn("⚠️  Homelab notices are off: GHOST_UPDATES_CHANNEL_ID isn't set.");
    return null;
  }

  const roleId = env.GHOST_UPDATES_URGENT_ROLE_ID || null;
  const batcher = createBatcher({
    send: (items) => postNotices(client, channelId, items, { roleId }),
    delayMs: Number(env.GHOST_UPDATES_BATCH_MS ?? BATCH_MS),
  });
  const parts = [];

  if (wantsDiun) {
    const server = startDiunWebhook({
      port: Number(env.GHOST_WEBHOOK_PORT),
      host: env.GHOST_WEBHOOK_HOST || '0.0.0.0',
      token: env.GHOST_WEBHOOK_TOKEN,
      // Checked before saying yes to Diun, so a wrong channel shows up in Diun's log too.
      onNotice: async (item) => {
        await postChannel(client, channelId);
        await batcher.add(item);
      },
    });
    if (server) parts.push(() => new Promise((resolve) => server.close(() => resolve())));
  }

  if (wantsNtfy) {
    if (!env.GHOST_NTFY_TOPIC) {
      console.warn("⚠️  The ntfy relay is off: GHOST_NTFY_URL is set but GHOST_NTFY_TOPIC isn't.");
    } else {
      const relay = startNtfyRelay({
        url: env.GHOST_NTFY_URL,
        topic: env.GHOST_NTFY_TOPIC,
        minPriority: Number(env.GHOST_NTFY_MIN_PRIORITY ?? 1) || 1,
        onNotice: (item) => batcher.add(item),
      });
      parts.push(() => relay.stop());
    }
  }

  running = { batcher, parts };
  return running;
}

// On shutdown: post whatever's waiting (a "shutting down" notice, say), then stop listening.
export async function stopHomelab() {
  if (!running) return;
  const { batcher, parts } = running;
  running = null;
  await Promise.all(parts.map((stop) => stop()));
  await batcher.flush();
}
