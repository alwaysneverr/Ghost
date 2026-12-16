/**
 * Diun (the Docker image update notifier) calls POST /diun when one of the homelab's
 * images has a new version. Its payload (https://crazymax.dev/diun/notif/webhook/) has
 * status, image, hub_link, created, platform and metadata.ctn_names, among others. Any of
 * them may be missing.
 *
 * The payload doesn't say which tag is running, so she can't compare with that. Instead
 * she remembers the newest tag she has announced for each image, and stays quiet about
 * anything not newer. A catch-up (Diun reporting every tag at once) becomes one line per
 * image: the newest tag.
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

  const when = Number.isNaN(created) ? null : created;
  const image = body.image ? repo : null; // no image: nothing to compare or remember
  return { source: 'diun', urgent: false, emoji: '📦', line, repo: image, tag, created: when };
}

// "version-4.5.1-ls200" → shape "version-#.#.#-ls#", numbers [4, 5, 1, 200].
function versionOf(tag) {
  const text = String(tag ?? '');
  return { shape: text.replace(/\d+/g, '#'), numbers: (text.match(/\d+/g) ?? []).map(Number) };
}

const byBuildDate = (a, b) => Math.sign((a.created ?? 0) - (b.created ?? 0));

// Above 0 if a is newer than b. Tags of the same shape ("1.10.2" and "1.9.0") compare by
// their numbers, then by build date. Different shapes ("10.10.3" and "2024121605", or
// "1.43-fpm" and "1.43") can't be compared that way, so only the build dates count.
export function compareTags(a, b) {
  const va = versionOf(a.tag);
  const vb = versionOf(b.tag);
  if (va.shape !== vb.shape) return byBuildDate(a, b);
  for (let i = 0; i < va.numbers.length; i++) {
    if (va.numbers[i] !== vb.numbers[i]) return Math.sign(va.numbers[i] - vb.numbers[i]);
  }
  return byBuildDate(a, b);
}

// The newest of some tags of one image: the highest version of each shape, then whichever of
// those was built last. Done in two steps so the answer doesn't depend on arrival order.
function newestOf(notices) {
  const best = new Map();
  for (const notice of notices) {
    const { shape } = versionOf(notice.tag);
    const current = best.get(shape);
    if (!current || compareTags(notice, current) > 0) best.set(shape, notice);
  }
  return [...best.values()].reduce((a, b) => (byBuildDate(b, a) > 0 ? b : a));
}

// Keeps only the newest Diun notice of each image, where the first of that image's notices
// was. Other notices pass through untouched.
export function newestPerImage(items) {
  const groups = new Map();
  for (const item of items) {
    if (item.source !== 'diun' || !item.repo) continue;
    if (!groups.has(item.repo)) groups.set(item.repo, []);
    groups.get(item.repo).push(item);
  }
  const placed = new Set();
  const result = [];
  for (const item of items) {
    if (item.source !== 'diun' || !item.repo) result.push(item);
    else if (!placed.has(item.repo)) {
      placed.add(item.repo);
      result.push(newestOf(groups.get(item.repo)));
    }
  }
  return result;
}

// Whether a notice is worth saying, given the newest tag already announced for its image.
export function isNewer(notice, announced) {
  return !announced || !notice.repo || compareTags(notice, announced) > 0;
}
