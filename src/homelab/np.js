/**
 * What's playing, for /np: Navidrome through the Subsonic API's getNowPlaying, and Jellyfin
 * through /Sessions. Only the accounts in GHOST_NP_USERS are ever shown; anyone else's
 * session, family included, is dropped before anything is formatted.
 */

import { escapeMarkdown } from 'discord.js';
import { getJson } from './http.js';
import { lines } from './lines.js';

const pickAny = (list) => list[Math.floor(Math.random() * list.length)];

export async function navidromeNowPlaying({ url, user, token, salt }) {
  const query = new URLSearchParams({
    u: user,
    t: token,
    s: salt,
    v: '1.16.1',
    c: 'ghost',
    f: 'json',
  });
  const body = await getJson(`${url}/rest/getNowPlaying?${query}`);
  const response = body?.['subsonic-response'];
  if (response?.status !== 'ok')
    throw new Error(`Navidrome said: ${response?.error?.message ?? 'no'}`);
  return [].concat(response.nowPlaying?.entry ?? []).map((entry) => ({
    user: entry.username,
    kind: 'music',
    title: entry.title,
    artist: entry.artist,
    album: entry.album,
  }));
}

const pad = (n) => String(n).padStart(2, '0');

export async function jellyfinNowPlaying({ url, key }) {
  const sessions = await getJson(`${url}/Sessions?activeWithinSeconds=960`, {
    headers: { Authorization: `MediaBrowser Token="${key}"` },
  });
  return (Array.isArray(sessions) ? sessions : [])
    .filter((session) => session.NowPlayingItem)
    .map((session) => {
      const item = session.NowPlayingItem;
      const paused = Boolean(session.PlayState?.IsPaused);
      if (item.Type === 'Audio') {
        return {
          user: session.UserName,
          kind: 'music',
          title: item.Name,
          artist: (item.Artists ?? []).join(', ') || item.AlbumArtist,
          album: item.Album,
          paused,
        };
      }
      const episode =
        item.Type === 'Episode' && Number.isInteger(item.ParentIndexNumber)
          ? ` S${pad(item.ParentIndexNumber)}E${pad(item.IndexNumber ?? 0)}`
          : '';
      return {
        user: session.UserName,
        kind: item.Type === 'Episode' ? 'show' : 'movie',
        title: item.Type === 'Episode' ? (item.SeriesName ?? item.Name) : item.Name,
        episode: item.Type === 'Episode' ? `${episode} "${item.Name}"`.trim() : '',
        year: item.Type === 'Movie' ? item.ProductionYear : null,
        paused,
      };
    });
}

// Drops everyone not listed, before anything else sees them.
export function onlyListed(items, users) {
  const allowed = new Set(users.map((name) => name.toLowerCase()));
  return items.filter((item) => item.user && allowed.has(String(item.user).toLowerCase()));
}

export async function nowPlaying(np) {
  const sources = [
    np.navidrome && navidromeNowPlaying(np.navidrome),
    np.jellyfin && jellyfinNowPlaying(np.jellyfin),
  ].filter(Boolean);
  const results = await Promise.allSettled(sources);
  for (const result of results) {
    if (result.status === 'rejected') console.warn(`⚠️  /np: ${result.reason.message}`);
  }
  const items = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  return {
    items: onlyListed(items, np.users),
    failed: results.every((r) => r.status === 'rejected'),
  };
}

const esc = (text) => escapeMarkdown(String(text ?? ''));

export function npLine(item) {
  const paused = item.paused ? ' ⏸️' : '';
  if (item.kind === 'music') {
    const by = item.artist ? ` by ${esc(item.artist)}` : '';
    const album = item.album ? ` · *${esc(item.album)}*` : '';
    return `🎵 **${esc(item.title)}**${by}${album}${paused}`;
  }
  if (item.kind === 'show')
    return `📺 **${esc(item.title)}** ${esc(item.episode)}${paused}`.replace(/ +/g, ' ');
  return `🎬 **${esc(item.title)}**${item.year ? ` (${item.year})` : ''}${paused}`;
}

export function formatNowPlaying(items, { pick = pickAny } = {}) {
  if (!items.length) return pick(lines.npNothing);
  const comment = pick(items.some((item) => item.kind === 'music') ? lines.npMusic : lines.npWatch);
  return [...items.map(npLine), comment].join('\n');
}
