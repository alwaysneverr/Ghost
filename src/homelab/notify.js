/**
 * Posting homelab notices in the updates channel. A notice is { source, urgent, emoji,
 * line }: `line` is the fact, already in Discord markdown. Routine notices arriving within
 * a minute share one post. Urgent ones (ntfy priority 4-5, a Kuma monitor down) go
 * straight away, with anything still waiting.
 */

import { lines } from './lines.js';

export const BATCH_MS = 60_000;
const DISCORD_LIMIT = 2000;

const pickAny = (list) => list[Math.floor(Math.random() * list.length)];

// Her line above each kind of routine notice.
const INTRO = {
  diun: (count) => (count === 1 ? lines.update : lines.updates),
  kuma: () => lines.kuma,
  wallos: () => lines.wallos,
};

// The post for a batch: urgent facts first and plainly, then her serious line; routine ones
// grouped by where they came from, each group under a line of hers.
export function formatPost(items, { pick = pickAny, roleId } = {}) {
  const urgent = items.filter((item) => item.urgent);
  const parts = [];

  if (urgent.length) {
    if (roleId) parts.push(`<@&${roleId}>`);
    parts.push(...urgent.map((item) => `${item.emoji || '🚨'} ${item.line}`));
    parts.push(pick(lines.urgent));
  }
  const groups = new Map();
  for (const item of items.filter((i) => !i.urgent)) {
    if (!groups.has(item.source)) groups.set(item.source, []);
    groups.get(item.source).push(item);
  }
  for (const [source, group] of groups) {
    if (parts.length) parts.push('');
    parts.push(pick((INTRO[source] ?? (() => lines.relay))(group.length)));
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

// Text cut to fit in `limit` characters at whole lines, ending with "…and N more" when lines
// were left out, so a cut never leaves markdown open.
export function fitLines(text, limit = DISCORD_LIMIT) {
  if (text.length <= limit) return text;
  const all = text.split('\n');
  for (let keep = all.length - 1; keep > 0; keep--) {
    const cut = `${all.slice(0, keep).join('\n')}\n…and ${all.length - keep} more`;
    if (cut.length <= limit) return cut;
  }
  return `…and ${all.length} more`;
}

export async function updatesChannel(client, channelId) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased?.() || typeof channel.send !== 'function') {
    throw new Error(`channel ${channelId} isn't one she can post in`);
  }
  return channel;
}

// Posts text in the updates channel. Never throws: if Discord can't be reached, one console
// line says so. Mentions only the role given, never @everyone from a message's text.
export async function postText(client, channelId, text, { roleId = null, what = 'post' } = {}) {
  try {
    const channel = await updatesChannel(client, channelId);
    for (const content of splitForDiscord(text)) {
      await channel.send({
        content,
        allowedMentions: { parse: [], roles: roleId ? [roleId] : [] },
      });
    }
    return true;
  } catch (error) {
    console.error(`⚠️  Couldn't send the homelab ${what}: ${error.message}`);
    return false;
  }
}

export async function postNotices(client, channelId, items, { roleId, pick } = {}) {
  const urgent = items.some((item) => item.urgent);
  const role = urgent ? roleId : null;
  const ok = await postText(client, channelId, formatPost(items, { pick, roleId: role }), {
    roleId: role,
    what: `${items.length} notice(s)`,
  });
  if (ok) console.log(`🔔 Posted ${items.length} homelab notice(s)${urgent ? ', urgent' : ''}.`);
  return ok;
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
