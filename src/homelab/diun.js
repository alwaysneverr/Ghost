/**
 * Diun (the Docker image update notifier) calls POST /diun when one of the homelab's
 * images has a new version. Its payload (https://crazymax.dev/diun/notif/webhook/) has
 * status, image, hub_link, created, platform and metadata.ctn_names, among others. Any of
 * them may be missing.
 */

import { escapeMarkdown } from 'discord.js';

// "docker.io/library/nginx:1.27" → { repo: "nginx", tag: "1.27" }
export function splitImage(image) {
  const name = String(image)
    .replace(/^docker\.io\//, '')
    .replace(/^library\//, '')
    .replace(/@sha256:[0-9a-f]+$/, '');
  const colon = name.lastIndexOf(':');
  return colon > name.lastIndexOf('/')
    ? { repo: name.slice(0, colon), tag: name.slice(colon + 1) }
    : { repo: name, tag: null };
}

// The notice for one Diun call, or null for statuses that aren't news (unchange, skip).
export function diunNotice(body) {
  if (!body || typeof body !== 'object') return null;
  const status = body.status ?? 'new';
  if (status !== 'new' && status !== 'update') return null;

  const { repo, tag } = body.image ? splitImage(body.image) : { repo: 'an image', tag: null };
  const names = typeof body.metadata?.ctn_names === 'string' ? body.metadata.ctn_names : '';
  const created = Date.parse(body.created);
  const link = /^https?:\/\//.test(body.hub_link ?? '') ? body.hub_link : null;

  let line = `**${escapeMarkdown(repo)}**`;
  if (tag) line += ` \`${tag.replace(/`/g, '')}\``;
  line += status === 'new' ? ' is out' : ' was rebuilt';
  const details = [
    names && `for ${escapeMarkdown(names)}`,
    !Number.isNaN(created) && `built ${new Date(created).toISOString().slice(0, 10)}`,
  ].filter(Boolean);
  if (details.length) line += ` (${details.join(', ')})`;
  if (link) line += ` · [details](<${link}>)`;

  return { source: 'diun', urgent: false, emoji: '📦', line };
}
