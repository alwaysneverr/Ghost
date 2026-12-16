/**
 * The card /about and /status show: who she is, which build is running, who runs her, and
 * a row of health checks. Images come from Discord (her avatar, and her profile banner if
 * she has one), so no image files live in the repo.
 */

import { execFile } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { EmbedBuilder } from 'discord.js';
import { VERSION } from './status.js';
import { counts } from './store.js';
import { sceneCounts } from './rag.js';
import { brainAwake } from './homelab/system.js';

export const REPO_URL = 'https://github.com/alwaysneverr/Ghost';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COLOR = 0x8e7cc3;

const git = (args) =>
  new Promise((resolve, reject) =>
    execFile('git', args, { cwd: ROOT, timeout: 3000, windowsHide: true }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  );

let build = null;

// The commit she's running, read once: { sha, short, subject, time (unix seconds) }, or null
// without git (a copy that isn't a checkout, or git refusing a folder another user owns).
export function loadBuild() {
  build ??= (async () => {
    try {
      const sha = (await git(['rev-parse', 'HEAD'])).trim();
      const [time, ...subject] = (await git(['log', '-1', '--format=%ct%n%s', sha]))
        .trim()
        .split('\n');
      if (!/^[0-9a-f]{40}$/.test(sha)) return null;
      return { sha, short: sha.slice(0, 7), subject: subject.join(' '), time: Number(time) };
    } catch {
      return null;
    }
  })();
  return build;
}

// For tests: read the commit again next time.
export function forgetBuild() {
  build = null;
}

// At most max characters, cut at a word boundary with "…" (mid-word only for one long word).
export function shorten(text, max = 80) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

// "1.1.0+abc1234 `subject` 3 days ago" (the hash links to the commit), or just the version.
export function versionLine(info, version = VERSION) {
  if (!info) return version;
  const subject = shorten(info.subject.replace(/`/g, "'"));
  const link = `[${info.short}](${REPO_URL}/commit/${info.sha})`;
  const age = info.time ? ` <t:${info.time}:R>` : '';
  return `${version}+${link} \`${subject}\`${age}`;
}

// Cached by discord.js once anything fetched the application (ready.js does).
function ownerId(client) {
  const owner = client.application?.owner;
  return owner?.ownerId ?? owner?.id ?? null;
}

const quietly = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};

// Each check is true or false. homelab is left out unless it's given.
export async function gatherHealth(client, { homelab } = {}) {
  const discord =
    typeof client.isReady === 'function' ? client.isReady() : (client.ws?.ping ?? -1) >= 0;
  return {
    discord,
    brain: await brainAwake(),
    memory: quietly(() => counts()) !== null,
    rag: (quietly(() => sceneCounts().total) ?? 0) > 0,
    ...(homelab === undefined ? {} : { homelab }),
  };
}

const CHECKS = [
  ['discord', '🌐', 'Discord'],
  ['brain', '🧠', 'Brain'],
  ['memory', '💾', 'Memory'],
  ['rag', '📚', 'Script'],
  ['homelab', '🏠', 'Homelab'],
];

export function healthRow(health) {
  return CHECKS.filter(([key]) => key in health)
    .map(([key, icon, name]) => `${icon} ${name} ${health[key] ? '✓' : '✗'}`)
    .join(' · ');
}

// The card. footer: a plain line under it (uptime and ping, for /status).
export function buildCard(client, { info, health, footer } = {}) {
  const card = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('👻 Ghost')
    .setDescription('Also known as Lena!');
  const fields = [{ name: 'Version', value: versionLine(info) }];
  const owner = ownerId(client);
  if (owner) fields.push({ name: 'By', value: `<@${owner}>` });
  if (health) {
    let value = healthRow(health);
    if (!health.brain) value += "\n💤 Her brain's asleep, so she can't chat right now.";
    fields.push({ name: 'Health', value });
  }
  card.addFields(fields);
  const avatar = client.user?.displayAvatarURL?.({ size: 256 });
  if (avatar) card.setThumbnail(avatar);
  const banner = client.user?.bannerURL?.({ size: 1024 });
  if (banner) card.setImage(banner);
  if (footer) card.setFooter({ text: footer });
  return card;
}

// At startup: the commit, and her profile with its banner (discord.js leaves the banner out
// until the user is fetched). Neither is needed to start, so failures only cost the extras.
export async function prepareCard(client) {
  await Promise.all([loadBuild(), client.user?.fetch?.(true).catch(() => null)]);
}
