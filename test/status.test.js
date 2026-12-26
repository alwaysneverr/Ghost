import { quietly } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client, Team } from 'discord.js';
import { lines } from '../src/homelab/lines.js';
import { buildCard, healthRow, loadBuild, shorten, versionLine } from '../src/discord/card.js';
import status, { detailsFields, detailsEmbed, pingText } from '../src/commands/status.js';

// The details embed's fields as "name: value" lines, to match against.
const formatStatus = (gathered) =>
  detailsFields(gathered)
    .map((field) => `${field.name}: ${field.value}`)
    .join('\n');
import { gatherStatus } from '../src/discord/status.js';

const client = {
  guilds: { cache: { size: 3 } },
  ws: { ping: 42.4 },
  uptime: 2 * 3600000 + 15 * 60000,
};

// Ollama's three status endpoints, answering as told.
function fakeOllama({
  down = false,
  installed = ['qwen3:8b', 'bge-m3:latest'],
  loaded = ['qwen3:8b', 'bge-m3:latest'],
} = {}) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body });
    if (down) throw new TypeError('fetch failed');
    const path = new URL(url).pathname;
    if (path === '/api/version') return Response.json({ version: '0.40.13' });
    if (path === '/api/tags') return Response.json({ models: installed.map((name) => ({ name })) });
    if (path === '/api/ps') {
      return Response.json({
        models: loaded.map((name) => ({
          name,
          size_vram: 7.5e9,
          context_length: 16384,
          expires_at: new Date(Date.now() + 52 * 60000).toISOString(),
        })),
      });
    }
    if (path === '/api/chat')
      return Response.json({ message: { content: '' }, done_reason: 'load' });
    if (path === '/api/embed') return Response.json({ embeddings: [[0.1, 0.2]] });
    return new Response('not found', { status: 404 });
  };
  return calls;
}

test('everything working: both models loaded, with when they unload', async () => {
  fakeOllama();
  const text = formatStatus(await gatherStatus(client));
  assert.match(text, /🟢 Ollama 0\.40\.13/);
  assert.match(
    text,
    /🟢 qwen3:8b loaded \(7\.5 GB on the GPU, 16384 context, unloads in 5\d min\)/
  );
  assert.match(text, /🟢 bge-m3 loaded/);
  assert.match(text, /🌐 Discord: 3 server\(s\)\n42 ms ping\nup 2h 15m/);
  assert.match(text, /💾 Memory: \d+ conversation/);
  assert.match(text, /🛡️ Safety: Self-harm check: keywords and the chat model/);
  assert.match(text, /The message log is kept for 90 day\(s\)\./); // the default
});

test('a model not loaded says the next reply will wait', async () => {
  fakeOllama({ loaded: ['bge-m3:latest'] });
  assert.match(
    formatStatus(await gatherStatus(client)),
    /⚪ qwen3:8b isn't loaded, so the next reply waits/
  );
});

test('a model not installed says how to get it', async () => {
  fakeOllama({ installed: ['qwen3:8b'], loaded: ['qwen3:8b'] });
  assert.match(
    formatStatus(await gatherStatus(client)),
    /🔴 bge-m3 isn't installed\. Run `ollama pull bge-m3`/
  );
});

test('Ollama down: says she cannot reply, and still shows the rest', async () => {
  fakeOllama({ down: true });
  const text = formatStatus(await gatherStatus(client));
  assert.match(
    text,
    /🔴 Can't reach Ollama at http:\/\/localhost:11434 \(fetch failed\)\. She can't reply/
  );
  assert.match(text, /Discord: 3 server/);
  assert.match(text, /💾 Memory/);
});

test('no scene index: says how to build one', async () => {
  fakeOllama();
  assert.match(formatStatus(await gatherStatus(client)), /⚪ No scenes.*npm run index/);
});

const discord = new Client({ intents: [] });
const team = new Team(discord, {
  id: '9',
  name: 't',
  icon: null,
  owner_user_id: '100',
  members: [
    {
      role: 'admin',
      membership_state: 2,
      team_id: '9',
      permissions: ['*'],
      user: { id: '100', username: 'owner', discriminator: '0', avatar: null },
    },
  ],
});

async function useStatus(userId, { load = false } = {}) {
  const replies = [];
  let deferred = null;
  await quietly(() =>
    status.execute({
      client: { ...client, application: { fetch: async () => ({ owner: team }) } },
      user: { id: userId, username: `u${userId}` },
      options: { getBoolean: () => load },
      deferReply: async (o) => {
        deferred = o;
      },
      editReply: async (r) => replies.push(r),
    })
  );
  return { replies, deferred };
}

test('/status: everything, privately, for whoever runs her; the public part for anyone else', async () => {
  fakeOllama();
  const owner = await useStatus('100');
  assert.equal(owner.deferred.flags, 64);
  assert.equal(owner.replies[0].content, undefined); // no plain-text report any more
  const [ownerCard, details] = owner.replies[0].embeds.map((embed) => embed.toJSON());
  assert.equal(details.title, 'Details');
  const field = (name) => details.fields.find((f) => f.name === name)?.value ?? '';
  assert.match(field('🧠 Brain'), /🟢 Ollama 0\.40\.13 at http/);
  assert.match(field('🏠 Homelab'), /🖥️ Ollama machine: awake/);
  assert.doesNotMatch(field('🏠 Homelab'), /ackup/); // no ntfy relay: none expected
  Object.assign(process.env, { GHOST_NTFY_URL: 'http://ntfy', GHOST_NTFY_TOPIC: 'test' });
  try {
    const relayed = (await useStatus('100')).replies[0].embeds[1].toJSON();
    const homelab = relayed.fields.find((f) => f.name === '🏠 Homelab').value;
    assert.match(homelab, /⚪ No backup's reported in/); // tracking just started: not a ✗
  } finally {
    delete process.env.GHOST_NTFY_URL;
    delete process.env.GHOST_NTFY_TOPIC;
  }
  assert.ok(details.fields.find((f) => f.name === '🌐 Discord').inline);
  assert.match(ownerCard.fields.find((f) => f.name === 'Health').value, /🏠 Homelab [✓✗]/);

  const stranger = await useStatus('555');
  assert.equal(stranger.deferred.flags, undefined); // posted normally
  assert.equal(stranger.replies[0].content, undefined); // only the card
  const card = stranger.replies[0].embeds[0].toJSON();
  assert.equal(card.title, '👻 Ghost');
  // Her line fits the row of checks under it.
  const checks = card.fields.find((f) => f.name === 'Health').value;
  assert.ok((checks.includes('✗') ? lines.statusBad : lines.statusOk).includes(card.description));
  assert.match(card.fields.find((f) => f.name === 'Version').value, /^\d+\.\d+\.\d+/);
  assert.match(card.fields.find((f) => f.name === 'Health').value, /🧠 Brain ✓/);
  assert.match(card.footer.text, /^Up 2h 15m · 42 ms to Discord · no scenes loaded$/);
  const shown = JSON.stringify(card);
  for (const secret of ['Ollama', 'Homelab', 'ghost.db', 'localhost', 'Logs']) {
    assert.ok(!shown.includes(secret), secret);
  }
  assert.equal(status.data.toJSON().default_member_permissions, undefined); // listed for everyone
});

test('/status for anyone: an asleep brain says so, plainly', async () => {
  fakeOllama({ down: true });
  const stranger = await useStatus('555');
  const asleep = stranger.replies[0].embeds[0].toJSON();
  const health = asleep.fields.find((f) => f.name === 'Health');
  const others = health.value.split('✗').length - 1 > 1;
  assert.ok((others ? lines.statusBad : lines.statusAsleep).includes(asleep.description));
  assert.match(health.value, /🧠 Brain ✗/);
  assert.match(health.value, /💤 Her brain's asleep, so she can't chat right now\./);
});

test('/status load_models: loads both, at the chat context size', async () => {
  const calls = fakeOllama();
  const { replies } = await useStatus('100', { load: true });
  assert.match(replies[0].embeds[1].toJSON().description, /^Loaded the models in/);
  const load = calls.find((c) => c.url.endsWith('/api/chat'));
  assert.deepEqual(JSON.parse(load.body).messages, []);
  assert.ok(calls.some((c) => c.url.endsWith('/api/embed')));
});

test('card: the version links its commit, with its subject and age; health is a row of ✓/✗', async () => {
  const info = {
    sha: 'abcdef1234567890abcdef1234567890abcdef12',
    short: 'abcdef1',
    subject: 'feat: a `thing`',
    time: 1797300000,
  };
  assert.equal(
    versionLine(info, '1.1.0'),
    "1.1.0+[abcdef1](https://github.com/alwaysneverr/Ghost/commit/abcdef1234567890abcdef1234567890abcdef12) `feat: a 'thing'` <t:1797300000:R>"
  );
  assert.equal(versionLine(null, '1.1.0'), '1.1.0'); // no git: just the version
  const subject =
    'feat: private /status details card, brief updates filtered, and cuts at whole lines';
  assert.equal(
    shorten(subject),
    'feat: private /status details card, brief updates filtered, and cuts at whole…'
  );
  assert.equal(shorten('x'.repeat(100), 10), `${'x'.repeat(9)}…`); // one long word
  assert.equal(shorten('short'), 'short');
  assert.equal(
    healthRow({ discord: true, brain: false, memory: true, rag: false }),
    '🌐 Discord ✓ · 🧠 Brain ✗ · 💾 Memory ✓ · 📚 Script ✗'
  );
  const card = buildCard({
    user: {
      displayAvatarURL: () => 'https://cdn.discordapp.com/avatars/1/a.png',
      bannerURL: () => null,
    },
    application: { owner: { ownerId: '100', members: new Map() } }, // a team: its owner
  }).toJSON();
  assert.equal(card.thumbnail.url, 'https://cdn.discordapp.com/avatars/1/a.png');
  assert.equal(card.image, undefined); // no banner, no image
  assert.equal(card.fields.find((f) => f.name === 'By').value, '<@100>');
  const build = await loadBuild(); // this checkout's own commit, or null without git
  if (build) assert.match(build.sha, /^[0-9a-f]{40}$/);
});

test('details: green when every check is ✓, amber otherwise; ping says measuring until known', async () => {
  fakeOllama();
  const gathered = await gatherStatus(client);
  assert.equal(detailsEmbed(gathered, { healthy: true }).toJSON().color, 0x3ba55d);
  assert.equal(detailsEmbed(gathered, { healthy: false }).toJSON().color, 0xf0b232);
  assert.equal(pingText(-1), 'measuring…');
  assert.equal(pingText(42), '42 ms');
  const early = { ...gathered, discord: { ...gathered.discord, pingMs: -1 } };
  assert.match(formatStatus(early), /measuring… ping/);
});
