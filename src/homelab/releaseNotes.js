/**
 * The release-notes check for Diun updates (GHOST_RELEASE_NOTES=true). When a notice goes
 * out, it reads the GitHub release notes of every version after the running one, up to the
 * new one, and flags lines that mention security, breaking changes, migrations or backups.
 * Plain word matching, no model, so each flag comes with the line that set it off: there
 * are false alarms, and "nothing flagged" doesn't mean safe.
 *
 * The repo comes from the image's org.opencontainers.image.source label and the running tag
 * from Docker (docker.js), so this needs GHOST_DOCKER_URL. When anything is missing or
 * GitHub doesn't answer, the notice still goes out and says the notes weren't checked.
 *
 * Release notes are outside text. They're only matched and quoted: short, stripped of links,
 * HTML and mentions, and escaped.
 */

import { escapeMarkdown } from 'discord.js';
import { getJson } from './http.js';
import { compareVersions, parseVersion } from './diun.js';

const HOUR_MS = 3600_000;
const PER_PAGE = 50;
const MAX_PAGES = 4; // per image: 200 releases back
export const MAX_REQUESTS_PER_HOUR = 20; // GitHub allows 60 without a token
const DEADLINE_MS = 20_000; // for a whole post, however many images are in it
const MAX_LINE = 4000;
const QUOTE_LENGTH = 140;
const QUOTES_PER_LEVEL = 2;

const ADVISORY = /\bCVE-\d{4}-\d+|\bGHSA(?:-[0-9a-z]{4}){3}\b/i;
const LEVELS = [
  {
    key: 'security',
    label: '🔴 **Security**',
    words: /\bsecurity\b|\bvulnerab|\bCVEs?\b|\bGHSA\b|\bexploit|\b(?:XSS|CSRF|SSRF|RCE)\b/i,
  },
  {
    key: 'breaking',
    label: '🟡 **Breaking or migration**',
    words:
      /(?<!\b(?:no|non|without)[ -])\bbreaking\b|\bincompatib|\bmigrat(?:e[sd]?|ing|ions?)\b|\bback(?:ing|ed)?[ -]?ups?\b/i,
  },
];

// "https://github.com/owner/repo(.git)(/anything)" → "owner/repo", or null.
export function githubRepo(source) {
  let url;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || !/^(?:www\.)?github\.com$/.test(url.hostname)) return null;
  const [owner, name] = url.pathname.split('/').filter(Boolean);
  const repo = name?.replace(/\.git$/, '');
  const plain = (part) => /^[\w.-]+$/.test(part ?? '') && !/^\.+$/.test(part);
  return plain(owner) && plain(repo) ? `${owner}/${repo}` : null;
}

// The releases after `running`, up to and including `tag`, as GitHub lists them (newest
// first). LinuxServer's tag version-3.2.1.5871 is release 3.2.1.5871-ls174; its develop- and
// nightly- releases aren't versions here. Betas are left out unless the new tag is one.
export function releasesBetween(releases, running, tag) {
  const suffixed = (name) => /\d[-+_]/.test(String(name).replace(/^version-/i, ''));
  return releases.filter(
    (release) =>
      !release.draft &&
      (!release.prerelease || !suffixed(release.tag_name) || suffixed(tag)) &&
      compareVersions(release.tag_name, running) > 0 &&
      (compareVersions(release.tag_name, tag) ?? 1) <= 0
  );
}

// One line of release notes as plain text: no links, HTML, mentions, commit hashes or
// control characters.
function plainLine(raw) {
  return raw
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/!?\[((?:[^[\]]|\[[^\]]*\])*)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z!@#:&][^<>]*>/gi, ' ')
    .replace(/https?:\/\/[^\s)]+|\bdiscord(?:app)?\.(?:gg|com)\/\S+/gi, '')
    .replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+)?/, '')
    .replace(/^[0-9a-f]{6,40}\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\\/g, '')
    .replace(/\s*\(#\d+\)/g, '')
    .replace(/(?:\s+(?:by\s+)?@[\w-]+(?:\[bot\])?)+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// How deep a heading is: 1-6 for "#", 7 for a line that's all bold ("**Security:**"), else 0.
function headingDepth(raw) {
  const hashes = /^\s{0,3}(#{1,6})\s/.exec(raw);
  if (hashes) return hashes[1].length;
  return /^\s*\*\*[^*]+\*\*:?\s*$/.test(raw) ? 7 : 0;
}

// HTML comments can hold a template's leftovers, and never show on the page.
function withoutComments(text) {
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf('<!--', from);
    const end = start < 0 ? -1 : text.indexOf('-->', start + 4);
    if (end < 0) return out + text.slice(from);
    out += text.slice(from, start);
    from = end + 3;
  }
}

// The flagged lines of one release's notes: { security: [], breaking: [] }, each a list of
// { text, words, advisory } where words is the pattern that matched, or null for a line that
// only sits under a heading like "Breaking changes".
export function flagNotes(body) {
  const found = { security: [], breaking: [] };
  // The flagged heading each level is under: { depth, text, used }.
  const section = {};
  const closeSection = (key) => {
    const open = section[key];
    if (open && !open.used) found[key].push({ text: open.text, words: open.words });
    delete section[key];
  };

  for (const line of withoutComments(String(body ?? '')).split(/\r?\n/)) {
    const raw = line.slice(0, MAX_LINE);
    const text = plainLine(raw);
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const depth = headingDepth(raw);
    for (const { key, words } of LEVELS) {
      const advisory = key === 'security' && ADVISORY.test(raw);
      const hit = advisory || words.test(text);
      if (depth) {
        if (section[key] && depth <= section[key].depth) closeSection(key);
        if (!hit || section[key]) continue;
        // A title over the whole page ("# Security release") says nothing about each line.
        if (depth === 1) found[key].push({ text, words });
        else section[key] = { depth, text, words, used: false };
      } else if (hit || section[key]) {
        if (section[key]) section[key].used = true;
        found[key].push({ text, words: hit && !advisory ? words : null, advisory });
      }
    }
  }
  for (const { key } of LEVELS) closeSection(key);
  return found;
}

// The part of a flagged line worth showing: the sentence with the word in it, or the first
// one for an advisory number or a line under a flagged heading. Escaped for Discord.
function quote({ text, words }) {
  const sentences = text.split(/(?<=[.!?])\s+(?=\S)/);
  let part = (words && sentences.find((sentence) => words.test(sentence))) || sentences[0];
  const at = words ? part.search(words) : 0;
  if (at > QUOTE_LENGTH - 30) part = `…${part.slice(part.indexOf(' ', at - 60) + 1)}`;
  if (part.length > QUOTE_LENGTH) {
    part = `${part.slice(0, QUOTE_LENGTH).replace(/\s+\S*$/, '')}…`;
  }
  return escapeMarkdown(part)
    .replace(/[<[\]]/g, '\\$&')
    .replace(/@/g, '@\u200b');
}

// The first hit, then the ones with an advisory number, then other matches, then lines that
// are only under a flagged heading.
function bestFirst([first, ...rest]) {
  const rank = (hit) => (hit.advisory ? 0 : hit.words ? 1 : 2);
  return first ? [first, ...rest.sort((a, b) => rank(a) - rank(b))] : [];
}

const code = (tag) => `\`${String(tag).replace(/`/g, '').slice(0, 40)}\``;

export const notChecked = (reason) => ({
  rank: 2, // after anything flagged, before "nothing flagged"
  lines: [`⚠️ Release notes weren't checked: ${reason}.`],
});

// What to say about the notes of some releases: { rank, lines }, rank 0 the most urgent.
export function summarize(releases, { missing = null } = {}) {
  const flagged = LEVELS.map(({ key, label }) => {
    const seen = new Set(); // rebuilds of one version repeat the same notes
    const hits = releases.flatMap((release) =>
      flagNotes(release.body)
        [key].filter((hit) => !seen.has(hit.text) && seen.add(hit.text))
        .map((hit) => ({ ...hit, tag: release.tag_name }))
    );
    return { label, hits: bestFirst(hits) };
  });

  const out = [];
  for (const { label, hits } of flagged) {
    if (!hits.length) continue;
    for (const hit of hits.slice(0, QUOTES_PER_LEVEL)) {
      out.push(`${label} ${code(hit.tag)}: “${quote(hit)}”`);
    }
    const more = hits.length - QUOTES_PER_LEVEL;
    if (more > 0) out.push(`${label}: ${more} more line${more === 1 ? '' : 's'} in the notes`);
  }
  if (!out.length) out.push("⚪ Nothing flagged. That doesn't mean it's safe.");
  const tags = releases.map((release) => code(release.tag_name));
  const others = tags.length > 4 ? ` and ${tags.length - 3} more` : '';
  out.push(`Notes read: ${tags.slice(0, others ? 3 : 4).join(', ')}${others}`);
  if (missing) out.push(`⚠️ Not all the notes were checked: ${missing}.`);

  const top = flagged.findIndex(({ hits }) => hits.length);
  return { rank: top >= 0 ? top : missing ? 2 : 3, lines: out };
}

// One checker per homelab: it counts its own requests to GitHub. check(notice) never throws.
export function createNotesChecker({ get = getJson, now = Date.now } = {}) {
  let requests = [];
  let pausedUntil = 0;

  async function page(repo, number) {
    requests = requests.filter((time) => now() - time < HOUR_MS);
    if (now() < pausedUntil || requests.length >= MAX_REQUESTS_PER_HOUR) {
      throw new Error('too many GitHub requests this hour');
    }
    requests.push(now());
    let list;
    try {
      list = await get(
        `https://api.github.com/repos/${repo}/releases?per_page=${PER_PAGE}&page=${number}`,
        {
          headers: {
            accept: 'application/vnd.github+json',
            'user-agent': 'release-notes-check', // GitHub refuses requests without one
          },
        }
      );
    } catch (error) {
      if (/^HTTP (?:403|429)$/.test(error.message)) pausedUntil = now() + HOUR_MS;
      throw new Error(`GitHub: ${error.message}`, { cause: error });
    }
    if (!Array.isArray(list)) throw new Error('GitHub: not a list of releases');
    return list.filter((release) => release && typeof release.tag_name === 'string');
  }

  // Reads back until the running version's own release, so nothing in between is missed.
  async function releasesSince(repo, running) {
    const releases = [];
    for (let number = 1; number <= MAX_PAGES; number++) {
      let list;
      try {
        list = await page(repo, number);
      } catch (error) {
        if (!releases.length) throw error;
        return { releases, missing: error.message };
      }
      releases.push(...list);
      if (list.length < PER_PAGE || list.some((r) => compareVersions(r.tag_name, running) === 0)) {
        return { releases, missing: null };
      }
    }
    return { releases, missing: 'the running version is too far back' };
  }

  return async function check({ tag, running, sourceUrl }) {
    const repo = githubRepo(sourceUrl);
    if (!repo) return notChecked("the image doesn't say which GitHub repo it's from");
    if (!parseVersion(running)) return notChecked("the running version isn't known");
    if (!parseVersion(tag)) return notChecked("the new tag isn't a version number");
    if (compareVersions(tag, running) === 0) {
      return notChecked('same version, rebuilt');
    }
    try {
      const { releases, missing } = await releasesSince(repo, running);
      const wanted = releasesBetween(releases, running, tag);
      const read = wanted.filter((release) => String(release.body ?? '').trim());
      if (!read.length) return notChecked(missing ?? 'GitHub has none for these versions');
      const hasNew = read.some((release) => compareVersions(release.tag_name, tag) === 0);
      const gap = !hasNew
        ? "the new version's aren't on GitHub"
        : read.length < wanted.length
          ? 'some releases have none'
          : null;
      return summarize(read, { missing: missing ?? gap });
    } catch (error) {
      return notChecked(error.message);
    }
  };
}

// The notices with what their release notes say, the most urgent first. Takes at most
// deadlineMs in all, and gives up at once when `signal` aborts (shutdown).
export async function withNotes(notices, check, { signal, deadlineMs = DEADLINE_MS } = {}) {
  let timer;
  let onAbort;
  const giveUp = new Promise((resolve) => {
    onAbort = () => resolve(notChecked("I'm shutting down"));
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => resolve(notChecked('GitHub took too long')), deadlineMs);
  });
  try {
    const checked = await Promise.all(
      notices.map(async (notice) => {
        const notes = signal?.aborted ? await giveUp : await Promise.race([check(notice), giveUp]);
        const line = [notice.line, ...notes.lines.map((text) => `  - ${text}`)].join('\n');
        return { rank: notes.rank, notice: { ...notice, line } };
      })
    );
    return checked.sort((a, b) => a.rank - b.rank).map(({ notice }) => notice);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
