/**
 * Diun (the Docker image update notifier) calls POST /diun when one of the homelab's
 * images has a new version. Its payload (https://crazymax.dev/diun/notif/webhook/) has
 * status, image, hub_link, created, platform and metadata (ctn_id, ctn_names and the
 * container's state). Any of them may be missing.
 *
 * The payload doesn't say which tag the container runs. With GHOST_DOCKER_URL set, she asks
 * Docker (docker.js), and drops tags that aren't newer than that. Either way she remembers
 * the newest tag she announced for each image and stays quiet about anything not newer,
 * and a catch-up (Diun reporting every tag at once) becomes one line per image.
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

const isLink = (url) => /^https?:\/\//.test(url ?? '');

// The notice for one Diun call, or null for statuses that aren't news (unchange, skip).
// running: what Docker said about the container ({ tag, source }), if anything.
export function diunNotice(body, running = null) {
  if (!body || typeof body !== 'object') return null;
  const status = body.status ?? 'new';
  if (status !== 'new' && status !== 'update') return null;

  const { repo, tag } = body.image ? splitImage(body.image) : { repo: 'an image', tag: null };
  const names = typeof body.metadata?.ctn_names === 'string' ? body.metadata.ctn_names : '';
  const created = Date.parse(body.created);
  // The image's own source label beats Diun's guess, which can point at a fork.
  const link = isLink(running?.source)
    ? running.source
    : isLink(body.hub_link)
      ? body.hub_link
      : null;

  let line = `**${escapeMarkdown(repo)}**`;
  if (tag) line += ` \`${tag.replace(/`/g, '')}\``;
  line += status === 'new' ? ' is out' : ' was rebuilt';
  const details = [
    names && `for ${escapeMarkdown(names)}`,
    running?.tag && running.tag !== tag && `running ${escapeMarkdown(running.tag)}`,
    !Number.isNaN(created) && `built ${new Date(created).toISOString().slice(0, 10)}`,
  ].filter(Boolean);
  if (details.length) line += ` (${details.join(', ')})`;
  if (link) line += ` · [details](<${link}>)`;

  const when = Number.isNaN(created) ? null : created;
  const image = body.image ? repo : null; // no image: nothing to compare or remember
  return {
    source: 'diun',
    urgent: false,
    emoji: '📦',
    line,
    status,
    repo: image,
    tag,
    created: when,
  };
}

// "v1.2.3", "1.2.3", "12.4", "version-3.1.6.5079", "1.2.3-alpine" → their numbers, or null
// for a tag that isn't a version ("latest", "nightly").
export function parseVersion(tag) {
  const match = /^(?:v|version-)?(\d+(?:\.\d+)*)(?=$|[-+_])/i.exec(String(tag ?? ''));
  return match ? match[1].split('.').map(Number) : null;
}

// Above 0 if version a is newer, 0 if the same, null if either isn't a version. Numbers
// compare left to right, a missing one counting as 0 ("12.4" = "12.4.0").
export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return null;
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const diff = (va[i] ?? 0) - (vb[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

const byBuildDate = (a, b) => Math.sign((a.created ?? 0) - (b.created ?? 0));

// Above 0 if notice a is newer than b: by version, then by build date (a rebuild of the
// same tag, or tags that aren't versions).
export function compareTags(a, b) {
  return compareVersions(a.tag, b.tag) || byBuildDate(a, b);
}

// The newest of some tags of one image: the highest version, and the latest build among
// tags that aren't versions; then whichever of those two was built last. Two steps, so the
// answer doesn't depend on the order they came in.
function newestOf(notices) {
  const best = new Map();
  for (const notice of notices) {
    const kind = parseVersion(notice.tag) ? 'version' : 'other';
    const current = best.get(kind);
    if (!current || compareTags(notice, current) > 0) best.set(kind, notice);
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

// Whether a notice is worth posting. Not if its tag is older than (or the same as) the one
// running, unless it's a rebuild of that very tag. Not if she already announced something
// at least as new. A tag that can't be compared is kept rather than silently dropped.
export function worthSaying(notice, { running = null, announced = null } = {}) {
  const versusRunning = running && notice.tag ? compareVersions(notice.tag, running) : null;
  if (versusRunning !== null && versusRunning < 0) return false;
  if (versusRunning === 0 && notice.status !== 'update') return false;
  return !announced || !notice.repo || compareTags(notice, announced) > 0;
}
