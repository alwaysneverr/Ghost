import { quietly, TEST_DIR } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'http';
import { existsSync, readFileSync, rmSync } from 'fs';
import { Client, Team } from 'discord.js';
import { lines } from '../src/homelab/lines.js';
import { homelabConfig } from '../src/config.js';
import {
  diunNotice,
  splitImage,
  compareTags,
  newestPerImage,
  worthSaying,
  compareVersions,
} from '../src/homelab/diun.js';
import { createWebhookServer } from '../src/homelab/server.js';
import { parseNtfyLine, ntfyNotice, startNtfyRelay } from '../src/homelab/ntfy.js';
import { kumaAlert, kumaSummary, formatKuma } from '../src/homelab/kuma.js';
import {
  dueReminders,
  fetchSubscriptions,
  reminderKey,
  wallosWebhookPayload,
  todayIn,
  money,
} from '../src/homelab/wallos.js';
import { magicPacket, diskFree, formatDisk, waitForBrain } from '../src/homelab/system.js';
import {
  assembleBrief,
  gatherBrief,
  formatWeather,
  likeliestRain,
  formatBackup,
  formatUpdates,
  formatPayments,
  backupStatus,
  msUntil,
  validTime,
} from '../src/homelab/brief.js';
import {
  onlyListed,
  jellyfinNowPlaying,
  navidromeNowPlaying,
  formatNowPlaying,
} from '../src/homelab/np.js';
import { loadState, updateState, forgetState } from '../src/homelab/state.js';
import { homelabReport } from '../src/homelab/report.js';
import {
  formatPost,
  splitForDiscord,
  fitLines,
  createBatcher,
  postNotices,
} from '../src/homelab/notify.js';
import {
  startHomelab,
  stopHomelab,
  backupResult,
  checkDisks,
  setQuiet,
  paymentsText,
} from '../src/homelab/index.js';
import { runningContainer } from '../src/homelab/docker.js';
import { createServer } from 'http';
import { botAdminIds, isBotAdmin, pendingRefresh } from '../src/discord/access.js';
import homelab from '../src/commands/homelab.js';
import np from '../src/commands/np.js';

const first = (list) => list[0];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Answers fetch from a table of URL substrings; anything else fails like the real network.
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    for (const [part, answer] of Object.entries(routes)) {
      if (String(url).includes(part)) {
        const value = typeof answer === 'function' ? answer(String(url), options) : answer;
        if (value instanceof Error) throw value;
        return Response.json(value);
      }
    }
    throw new TypeError('fetch failed');
  };
  return calls;
}

// ── Who runs her ──────────────────────────────────────────────────────────────

const discord = new Client({ intents: [] });
const member = (id, role, state = 2) => ({
  role,
  membership_state: state,
  team_id: '9',
  permissions: ['*'],
  user: { id, username: `u${id}`, discriminator: '0', avatar: null },
});
const team = new Team(discord, {
  id: '9',
  name: 'homelab',
  icon: null,
  owner_user_id: '100000000000000001',
  members: [
    member('100000000000000001', 'admin'),
    member('100000000000000002', 'admin'),
    member('100000000000000003', 'developer'),
    member('100000000000000004', 'admin', 1), // invited, not accepted
  ],
});
const teamClient = (owner = team) => ({ application: { fetch: async () => ({ owner }) } });

test('privileged: team owner and accepted Admins, plus GHOST_ADMIN_IDS; nobody else', async () => {
  const client = teamClient();
  assert.equal(await isBotAdmin(client, '100000000000000001'), true);
  assert.equal(await isBotAdmin(client, '100000000000000002'), true);
  assert.equal(await isBotAdmin(client, '100000000000000003'), false);
  assert.equal(await isBotAdmin(client, '100000000000000004'), false);
  assert.equal(await isBotAdmin(client, '555'), false);

  process.env.GHOST_ADMIN_IDS = ' 200000000000000009 , not-an-id';
  try {
    assert.equal(await isBotAdmin(client, '200000000000000009'), true);
    assert.equal(await isBotAdmin(client, 'not-an-id'), false);
  } finally {
    delete process.env.GHOST_ADMIN_IDS;
  }
});

test('privileged: asked once, kept for hours, and the last answer survives Discord failing', async () => {
  let asked = 0;
  let fail = false;
  const client = {
    application: {
      fetch: async () => {
        asked++;
        if (fail) throw new Error('Discord down');
        return { owner: { id: '300000000000000001' } };
      },
    },
  };
  const now = Date.now();
  await botAdminIds(client, { now });
  await botAdminIds(client, { now: now + 3600_000 });
  assert.equal(asked, 1);
  fail = true;
  // Stale: the old answer straight away, refreshed in the background (which fails here).
  const { result } = await quietly(async () => {
    const ids = await botAdminIds(client, { now: now + 4 * 3600_000 });
    await pendingRefresh(client).catch(() => {}); // its failure is logged inside the capture
    return ids;
  });
  assert.deepEqual(result, ['300000000000000001']);
  assert.equal(asked, 2);

  // Discord slow to answer doesn't hold up a command. The test answers for Discord at the
  // end and waits for the refresh, so nothing outlives the test.
  let answer;
  const slow = new Promise((resolve) => (answer = resolve));
  const hanging = {
    application: {
      fetch: async () => (asked++ ? slow : { owner: { id: '300000000000000002' } }),
    },
  };
  asked = 0;
  await botAdminIds(hanging, { now });
  assert.deepEqual(await botAdminIds(hanging, { now: now + 4 * 3600_000 }), ['300000000000000002']);
  answer({ owner: { id: '300000000000000003' } });
  await pendingRefresh(hanging);
  assert.deepEqual(await botAdminIds(hanging, { now: now + 4 * 3600_000 }), ['300000000000000003']);

  const never = { application: { fetch: async () => Promise.reject(new Error('Discord down')) } };
  await assert.rejects(() => botAdminIds(never));
  process.env.GHOST_ADMIN_IDS = '200000000000000009';
  try {
    const { result: ids } = await quietly(() => botAdminIds(never));
    assert.deepEqual(ids, ['200000000000000009']);
  } finally {
    delete process.env.GHOST_ADMIN_IDS;
  }
});

function fakeInteraction(client, userId, subcommand, name = null) {
  const replies = [];
  return {
    replies,
    interaction: {
      client,
      user: { id: userId, username: `u${userId}` },
      options: { getSubcommand: () => subcommand, getString: () => name },
      deferReply: async (options) => replies.push({ deferred: options }),
      editReply: async (content) => replies.push(content),
      reply: async (content) => replies.push(content),
    },
  };
}

test('/homelab: hidden from server members, and refused at runtime too', async () => {
  assert.equal(homelab.data.toJSON().default_member_permissions, '0');
  const { replies, interaction } = fakeInteraction(teamClient(), '555', 'disk');
  await quietly(() => homelab.execute(interaction));
  assert.equal(replies[0].deferred.flags, 64);
  assert.equal(replies[1], lines.notForYou);
});

test('/homelab test: every choice answers privately, and the old /homelab brief still works', async () => {
  const { options } = homelab.data.toJSON().options.find((option) => option.name === 'test');
  const names = options[0].choices.map((choice) => choice.value);
  assert.deepEqual(names, ['brief', 'payments']);
  for (const name of names) {
    const { replies, interaction } = fakeInteraction(
      teamClient(),
      '100000000000000002',
      'test',
      name
    );
    await homelab.execute(interaction);
    assert.equal(replies[0].deferred.flags, 64);
    // In tests the disk line is the only part of the brief that's set up, and Wallos isn't.
    assert.match(replies[1], name === 'brief' ? /free of/ : /Wallos ain't hooked up/);
  }
  const old = fakeInteraction(teamClient(), '100000000000000002', 'brief');
  await homelab.execute(old.interaction);
  assert.ok(old.replies[1].startsWith(lines.briefMoved));
  assert.match(old.replies[1], /free of/);

  const other = fakeInteraction(teamClient(), '555', 'test', 'brief');
  await quietly(() => homelab.execute(other.interaction));
  assert.equal(other.replies[1], lines.notForYou);
});

test('/homelab disk and backup: private answers for whoever runs her', async () => {
  forgetState();
  const disk = fakeInteraction(teamClient(), '100000000000000002', 'disk');
  await homelab.execute(disk.interaction);
  assert.match(disk.replies[1], /free of/);

  const backup = fakeInteraction(teamClient(), '100000000000000002', 'backup');
  await homelab.execute(backup.interaction);
  assert.equal(backup.replies[1], lines.backupOff); // no ntfy relay, so no reports to expect
});

// ── Wake-on-LAN, disk ─────────────────────────────────────────────────────────

test('wake: the magic packet is 6×FF then the MAC 16 times', () => {
  const packet = magicPacket('00:00:5e:00:53:01');
  assert.equal(packet.length, 102);
  assert.deepEqual([...packet.subarray(0, 6)], [255, 255, 255, 255, 255, 255]);
  for (let i = 0; i < 16; i++) {
    assert.equal(packet.subarray(6 + i * 6, 12 + i * 6).toString('hex'), '00005e005301');
  }
  assert.equal(magicPacket('00-00-5E-00-53-01').toString('hex'), packet.toString('hex'));
  assert.throws(() => magicPacket('00:00:5e'));
});

test('wake: waits for the brain, and gives up', async () => {
  let checks = 0;
  assert.equal(
    await waitForBrain({ timeoutMs: 1000, everyMs: 1, check: async () => ++checks >= 3 }),
    0
  );
  assert.equal(await waitForBrain({ timeoutMs: 20, everyMs: 5, check: async () => false }), null);
});

test("disk: free space per path, and a path that isn't there says so", async () => {
  const disks = await diskFree([TEST_DIR, `${TEST_DIR}/nope`]);
  assert.ok(disks[0].free > 0 && disks[0].total >= disks[0].free);
  assert.equal(disks[1].error, 'ENOENT');
  const text = formatDisk(disks);
  assert.match(text, /free of/);
  assert.match(text, /can't read it \(ENOENT\)/);
});

// ── Webhooks: Diun, Kuma ──────────────────────────────────────────────────────

const DIUN = {
  diun_version: '4.34.0',
  status: 'new',
  image: 'docker.io/gethomepage/homepage:v2.10.0',
  hub_link: 'https://github.com/gethomepage/homepage/releases',
  created: '2026-12-14T09:00:00Z',
  platform: 'linux/amd64',
  metadata: { ctn_names: 'homepage', something_new: 1 },
};

test('diun: a full payload becomes one line; odd fields are fine; non-news is dropped', () => {
  const notice = diunNotice(DIUN);
  assert.match(
    notice.line,
    /\*\*gethomepage\/homepage\*\* `v2\.10\.0` is out \(for homepage, built 2026-12-14\)/
  );
  assert.match(
    notice.line,
    /\[details\]\(<https:\/\/github\.com\/gethomepage\/homepage\/releases>\)/
  );
  assert.match(diunNotice({ image: 'nginx' }).line, /^\*\*nginx\*\* is out$/);
  assert.match(diunNotice({ status: 'update', image: 'x/y:1' }).line, /`1` was rebuilt/);
  assert.ok(!diunNotice({ hub_link: 'javascript:alert(1)' }).line.includes('details'));
  assert.equal(diunNotice({ status: 'unchange' }), null);
  assert.deepEqual(splitImage('docker.io/library/nginx:1.27'), { repo: 'nginx', tag: '1.27' });
  assert.deepEqual(splitImage('localhost:5000/app'), { repo: 'localhost:5000/app', tag: null });
});

const tagged = (image, created) =>
  diunNotice({ image, created: created && `2026-12-${created}T00:00:00Z` });

test('diun: versions compare number by number; other tags by build date', () => {
  assert.equal(compareVersions('v1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('12.4', '12.4.0'), 0); // a missing part is 0
  assert.equal(compareVersions('1.46', '1.5'), 1);
  assert.equal(compareVersions('1.9.0', '1.10.0'), -1);
  assert.equal(compareVersions('version-0.8.0.2041', 'version-3.1.6.5079'), -1);
  assert.equal(compareVersions('3.1.6.5079-ls12', '3.1.6.5079'), 0);
  assert.equal(compareVersions('latest', '1.0'), null);
  const older = (a, b) => assert.equal(compareTags(a, b), -1);
  older(tagged('x:1.42.9', '15'), tagged('x:1.43.0', '14')); // a newer number wins
  older(tagged('x:latest', '10'), tagged('x:latest', '14')); // a rebuild is newer
  assert.equal(compareTags(tagged('x:1.0', '10'), tagged('x:1.0', '10')), 0);
});

test('diun: tags not newer than the running one are dropped (the 15 Dec flood)', () => {
  const say = (image, running, status = 'new') =>
    worthSaying(diunNotice({ image, status }), { running });
  assert.ok(!say('deluan/navidrome:0.63.0', '0.65.0'));
  assert.ok(!say('deluan/navidrome:0.64.0', '0.65.0'));
  assert.ok(!say('deluan/navidrome:0.65.0', '0.65.0'));
  assert.ok(say('deluan/navidrome:0.65.1', '0.65.0'));
  assert.ok(!say('lscr.io/linuxserver/lidarr:version-0.8.0.2041', 'version-3.1.6.5079'));
  assert.ok(say('lscr.io/linuxserver/lidarr:version-3.1.7.5100', 'version-3.1.6.5079'));
  assert.ok(say('mediawiki:1.43.3', '1.43.3', 'update')); // a rebuild of what runs
  assert.ok(say('jellyfin/jellyfin:10.11.0', 'latest')); // can't compare: kept
  assert.ok(say('x/y:nightly', '1.0.0'));
});

test("diun: the image's source label beats Diun's link, and the running tag is shown", () => {
  const body = {
    image: 'qmcgaw/gluetun:v3.41.2',
    hub_link: 'https://github.com/passteque/gluetun',
  };
  const notice = diunNotice(body, { tag: 'v3.40.0', source: 'https://github.com/qdm12/gluetun' });
  assert.match(notice.line, /running v3\.40\.0/);
  assert.match(notice.line, /\(<https:\/\/github\.com\/qdm12\/gluetun>\)/);
  assert.match(diunNotice(body).line, /passteque/);
  assert.match(diunNotice(body, { tag: null, source: 'javascript:x' }).line, /passteque/);
});

test('docker: the running tag and source label come from the container, by id', async () => {
  const paths = [];
  const docker = createServer((req, res) => {
    paths.push(`${req.method} ${req.url}`);
    res.end(
      JSON.stringify({
        Config: {
          Image: 'lscr.io/linuxserver/lidarr:version-3.1.6.5079',
          Labels: {
            'org.opencontainers.image.source': 'https://github.com/linuxserver/docker-lidarr',
          },
        },
      })
    );
  });
  await new Promise((resolve) => docker.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${docker.address().port}`;
  try {
    const id = 'ab'.repeat(32);
    assert.deepEqual(await runningContainer(url, id), {
      tag: 'version-3.1.6.5079',
      source: 'https://github.com/linuxserver/docker-lidarr',
    });
    assert.deepEqual(paths, [`GET /containers/${id}/json`]);
    assert.equal(await runningContainer(url, '../../etc'), null); // only ids
    assert.equal(await runningContainer(null, id), null); // off
  } finally {
    await new Promise((resolve) => docker.close(resolve));
  }
  const { result } = await quietly(() => runningContainer('http://127.0.0.1:1', 'ab'.repeat(32)));
  assert.equal(result, null); // Docker unreachable: the notice goes out without it
});

test('diun: a catch-up becomes the newest tag of each image, and nothing older follows', () => {
  const catchUp = [
    tagged('jellyfin/jellyfin:10.10.6', '01'),
    tagged('mediawiki:1.43.0', '02'),
    tagged('jellyfin/jellyfin:10.11.4', '10'),
    { source: 'ntfy', line: 'between' },
    tagged('jellyfin/jellyfin:2026121405', '14'), // a nightly, built last
    tagged('mediawiki:1.43.3', '05'),
    tagged('mediawiki:1.42.9', '09'), // a backport, built later but older
  ];
  assert.deepEqual(
    newestPerImage(catchUp).map((item) => item.tag ?? item.line),
    ['2026121405', '1.43.3', 'between']
  );
  const said = { tag: '1.43.3', created: Date.parse('2026-12-05T00:00:00Z') };
  const known = { announced: said };
  assert.ok(!worthSaying(tagged('mediawiki:1.43.0', '02'), known));
  assert.ok(!worthSaying(tagged('mediawiki:1.43.3', '05'), known)); // heard again
  assert.ok(worthSaying(tagged('mediawiki:1.43.4', '20'), known));
  assert.ok(worthSaying(tagged('mediawiki:1.43.4', '20')));
  assert.ok(worthSaying(diunNotice({ status: 'new' }), known)); // no image: can't tell, so say it
  assert.equal(
    formatUpdates([
      { repo: 'binwiederhier/ntfy', tag: 'v2.30.0', running: 'v2.28.0', time: 1 },
      { repo: 'binwiederhier/ntfy', tag: 'v2.38.4', running: 'v2.28.0', time: 2 },
      { repo: 'binwiederhier/ntfy', tag: 'v2.27.0', running: 'v2.28.0', time: 3 }, // older
      { repo: 'diun/testnotif', tag: 'latest', time: 4 }, // diun notif test
      { repo: 'deluan/navidrome', tag: '0.64.0', running: '0.65.0', time: 5 }, // all older
      { repo: 'mediawiki', tag: '1.43.4', time: 6 }, // running tag unknown
      { line: 'saved before tags were kept' },
    ]),
    '📦 New versions in the last day:\n- **ntfy** v2.28.0 → v2.38.4\n- **mediawiki** 1.43.4'
  );
  const many = Array.from({ length: 20 }, (_, n) => ({ repo: `app${n}`, tag: '1.0', time: n }));
  const text = formatUpdates(many);
  assert.match(text, /- \*\*app14\*\* 1\.0\n…and 5 more$/);
  assert.equal(formatUpdates([{ repo: 'diun/testnotif', tag: 'latest' }]), null);
});

test('diun: through the webhook, a catch-up is one line per image and repeats are skipped', async () => {
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  const posts = [];
  const channel = { isTextBased: () => true, send: async ({ content }) => posts.push(content) };
  const port = 20000 + Math.floor(Math.random() * 20000);
  const token = 'a-long-enough-test-token';
  await quietly(() =>
    startHomelab(
      { channels: { fetch: async () => channel } },
      {
        GHOST_UPDATES_CHANNEL_ID: '1',
        GHOST_WEBHOOK_PORT: String(port),
        GHOST_WEBHOOK_HOST: '127.0.0.1',
        GHOST_WEBHOOK_TOKEN: token,
        GHOST_BRIEF_TIME: 'off',
        GHOST_DISK_PATHS: '',
      }
    )
  );
  const server = { address: () => ({ port }) };
  const send = (image, day) =>
    call(server, {
      auth: `Bearer ${token}`,
      body: JSON.stringify({ status: 'new', image, created: `2026-12-${day}T00:00:00Z` }),
    });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await send('mediawiki:1.43.3', '05'), 202);
    assert.equal(await send('mediawiki:1.43.0', '02'), 204); // older than what she said
    assert.equal(await send('mediawiki:1.43.4', '06'), 202);
    assert.equal(await send('nginx:1.27.3', '06'), 202);
  } finally {
    await quietly(() => stopHomelab());
  }
  assert.equal(posts.length, 1);
  assert.match(posts[0], /`1\.43\.4`/);
  assert.doesNotMatch(posts[0], /1\.43\.3/);
  assert.match(posts[0], /`1\.27\.3`/);
  forgetState();
  assert.equal(loadState().diunNewest.mediawiki.tag, '1.43.4');
});

function call(server, { method = 'POST', path = '/diun', auth, body = '' } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method, path, headers: auth ? { authorization: auth } : {} },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function withServer(routes, run) {
  const server = createWebhookServer({ token: 'a-long-enough-test-token', routes, maxBytes: 1024 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const AUTH = 'Bearer a-long-enough-test-token';

test('webhooks: only POST to a known route with the right token gets through', async () => {
  const got = [];
  const routes = {
    '/diun': async (body) => {
      const notice = diunNotice(body);
      if (notice) got.push(notice);
      return Boolean(notice);
    },
    '/kuma': async () => true,
  };
  await withServer(routes, async (server) => {
    const body = JSON.stringify(DIUN);
    assert.equal(await call(server, { body }), 401);
    assert.equal(await call(server, { body, auth: 'Bearer wrong' }), 401);
    assert.equal(await call(server, { method: 'GET', auth: AUTH }), 404);
    assert.equal(await call(server, { path: '/other', auth: AUTH, body }), 404);
    assert.equal(await call(server, { auth: AUTH, body: '{nope' }), 400);
    assert.equal(await call(server, { auth: AUTH, body: 'x'.repeat(2048) }), 413);
    assert.equal(await call(server, { auth: AUTH, body: '{"status":"unchange"}' }), 204);
    assert.equal(got.length, 0);
    assert.equal(await call(server, { auth: AUTH, body }), 202);
    assert.equal(await call(server, { path: '/kuma', auth: AUTH, body: '{}' }), 202);
    assert.equal(got.length, 1);
  });
});

test("webhooks: a 500 when the notice can't be posted, so the service's log shows it", async () => {
  const routes = {
    '/diun': async () => {
      throw new Error('Unknown Channel');
    },
  };
  await quietly(() =>
    withServer(routes, async (server) => {
      assert.equal(await call(server, { auth: AUTH, body: JSON.stringify(DIUN) }), 500);
    })
  );
});

const kumaBody = (status, time, msg = '') => ({
  heartbeat: { monitorID: 7, status, time, msg },
  monitor: { id: 7, name: 'Jellyfin', type: 'http' },
  msg: `[Jellyfin] [${status ? 'Up' : 'Down'}] ${msg}`,
});

test('kuma: down is urgent; back up says for how long; pending is not news', () => {
  const down = kumaAlert(kumaBody(0, '2026-12-15 01:00:00.000', 'timeout of 48000ms exceeded'), {});
  assert.equal(down.notice.urgent, true);
  assert.equal(down.notice.line, '**Jellyfin** is down: timeout of 48000ms exceeded');
  assert.equal(down.key, '7');
  assert.equal(down.record.since, Date.parse('2026-12-15T01:00:00Z'));

  const stillDown = kumaAlert(kumaBody(0, '2026-12-15 01:05:00.000'), { 7: down.record });
  assert.equal(stillDown.record.since, down.record.since);

  const up = kumaAlert(kumaBody(1, '2026-12-15 01:42:00.000'), { 7: down.record });
  assert.equal(up.notice.urgent, false);
  assert.equal(up.notice.line, '**Jellyfin** is back up (down for 42 min)');
  assert.equal(
    kumaAlert(kumaBody(1, '2026-12-15 01:42:00.000'), {}).notice.line,
    '**Jellyfin** is back up'
  );

  assert.equal(kumaAlert(kumaBody(2, '2026-12-15 01:00:00')).notice, null);
  assert.match(kumaAlert(kumaBody(3, '2026-12-15 01:00:00')).notice.line, /maintenance/);
  assert.equal(
    kumaAlert({ heartbeat: null, monitor: null, msg: 'Uptime Kuma test' }).notice.line,
    'Uptime Kuma test'
  );
  assert.equal(kumaAlert(null).notice, null);
});

test('kuma: the status page summary counts up and names what is down', async () => {
  stubFetch({
    '/api/status-page/heartbeat/home': {
      heartbeatList: {
        1: [{ status: 0 }, { status: 1 }],
        2: [{ status: 1 }, { status: 0, msg: 'x' }],
        3: [{ status: 3 }],
      },
      uptimeList: {},
    },
    '/api/status-page/home': {
      publicGroupList: [
        {
          name: 'Media',
          monitorList: [
            { id: 1, name: 'Navidrome' },
            { id: 2, name: 'Jellyfin' },
          ],
        },
        {
          name: 'Other',
          monitorList: [
            { id: 3, name: 'Wallos' },
            { id: 4, name: 'New' },
          ],
        },
      ],
    },
  });
  const summary = await kumaSummary({ url: 'http://kuma', slug: 'home' });
  assert.deepEqual(summary, {
    total: 4,
    up: 1,
    down: ['Jellyfin'],
    asleep: [],
    maintenance: 1,
    unknown: 1,
  });
  assert.equal(
    formatKuma(summary),
    '🔴 Kuma: 1/4 up. Down: Jellyfin, 1 in maintenance, 1 not checked yet'
  );
});

test('kuma: a monitor listed as a sleeper is asleep, not down, and no problem in /status', async () => {
  const page = (status) => ({
    '/api/status-page/heartbeat/home': {
      heartbeatList: { 1: [{ status: 0 }], 2: [{ status }] },
    },
    '/api/status-page/home': {
      publicGroupList: [
        {
          monitorList: [
            { id: 1, name: 'Desktop' },
            { id: 2, name: 'Jellyfin' },
          ],
        },
      ],
    },
  });
  const env = { GHOST_KUMA_URL: 'http://kuma', GHOST_KUMA_SLUG: 'home', GHOST_DISK_PATHS: '' };
  const listed = homelabConfig({ ...env, GHOST_KUMA_SLEEPERS: 'desktop, Laptop' });

  stubFetch(page(1));
  const asleep = await homelabReport(listed, { brainAwake: true });
  assert.equal(asleep.kuma, '🟢 Kuma: 1/2 up. Asleep: Desktop');
  assert.equal(asleep.ok, true);
  const unlisted = await homelabReport(homelabConfig(env), { brainAwake: true });
  assert.equal(unlisted.kuma, '🔴 Kuma: 1/2 up. Down: Desktop');
  assert.equal(unlisted.ok, false);

  stubFetch(page(0));
  const both = await homelabReport(listed, { brainAwake: true });
  assert.equal(both.kuma, '🔴 Kuma: 0/2 up. Down: Jellyfin. Asleep: Desktop');
  assert.equal(both.ok, false);
});

// ── Wallos ────────────────────────────────────────────────────────────────────

test('wallos: asks with the key in the form body, and joins currencies', async () => {
  const calls = stubFetch({
    get_subscriptions: {
      success: true,
      subscriptions: [
        { name: 'Netflix', price: 186000, currency_id: 2, next_payment: '2026-12-22', inactive: 0 },
        { name: 'Old', price: 1, currency_id: 1, next_payment: '2026-12-20', inactive: 1 },
      ],
    },
    get_currencies: { success: true, currencies: [{ id: 2, code: 'IDR', symbol: 'Rp' }] },
  });
  const subs = await fetchSubscriptions({ url: 'http://wallos', apiKey: 'secret-key' });
  assert.deepEqual(subs, [{ name: 'Netflix', price: 186000, currency: 'IDR', date: '2026-12-22' }]);
  assert.ok(calls.every((c) => c.options.method === 'POST' && !c.url.includes('secret-key')));
  assert.equal(new URLSearchParams(calls[0].options.body).get('api_key'), 'secret-key');

  stubFetch({
    get_subscriptions: { success: false, title: 'Invalid API key' },
    get_currencies: {},
  });
  await assert.rejects(
    () => fetchSubscriptions({ url: 'http://wallos', apiKey: 'x' }),
    /Invalid API key/
  );
});

test('wallos: reminds at 7 and 1 days, once each, and late beats never', () => {
  const sub = { name: 'Netflix', price: 186000, currency: 'IDR', date: '2026-12-22' };
  const days = [7, 1];
  const sent = {};
  const on = (today) => dueReminders([sub], { today, days, sent });

  assert.equal(on('2026-12-14').length, 0); // 8 days out
  const seven = on('2026-12-15');
  assert.equal(seven.length, 1);
  assert.equal(seven[0].until, 7);
  sent[seven[0].key] = 1;
  assert.equal(on('2026-12-15').length, 0); // not twice
  assert.equal(on('2026-12-18').length, 0); // still within 7, already said
  const one = on('2026-12-21');
  assert.equal(one.length, 1);
  sent[one[0].key] = 1;
  assert.equal(on('2026-12-22').length, 0);
  assert.equal(on('2026-12-23').length, 0); // past

  // Off on day 7 and back on day 5: one reminder, not a backlog.
  assert.equal(dueReminders([sub], { today: '2026-12-17', days, sent: {} }).length, 1);
});

test('wallos: /homelab test payments lists the reminders to come, or what broke', async () => {
  const config = homelabConfig({
    GHOST_WALLOS_URL: 'http://wallos',
    GHOST_WALLOS_API_KEY: 'secret-key',
    GHOST_BRIEF_TZ: 'UTC',
  });
  const sent = { 'claude|2026-12-28|7': 1, 'tomorrow|2026-12-27|1': 1 };
  const store = { load: () => ({ wallosSent: sent }) };
  const now = Date.parse('2026-12-26T12:00:00Z');
  const sub = (name, next_payment) => ({ name, price: 5, currency_id: 1, next_payment });
  stubFetch({
    get_subscriptions: {
      success: true,
      subscriptions: [
        sub('Far', '2027-01-20'),
        sub('Claude', '2026-12-28'),
        sub('Unsent', '2026-12-30'),
        sub('Tomorrow', '2026-12-27'),
        sub('Late', '2026-12-20'),
      ],
    },
    get_currencies: { success: true, currencies: [{ id: 1, code: 'USD' }] },
  });
  assert.equal(
    await paymentsText(config, now, store),
    [
      '✅ Wallos answered: 5 active subscriptions. Next reminders:',
      '- At the next daily check: **Unsent**: $5.00 on 2026-12-30 (in 4 days)',
      '- 2026-12-27: **Claude**: $5.00 on 2026-12-28 (in 2 days)',
      '- 2027-01-13: **Far**: $5.00 on 2027-01-20 (in 25 days)',
    ].join('\n')
  );
  assert.equal(Object.keys(sent).length, 2); // nothing marked as sent

  stubFetch({
    get_subscriptions: { success: false, title: 'Invalid API key' },
    get_currencies: {},
  });
  const broken = await paymentsText(config, now, store);
  assert.match(broken, /❌ Wallos \(Wallos said: Invalid API key\)/);
  assert.ok(!broken.includes('secret-key'));
});

test("wallos: its own webhook uses the poller's key, so the two never both remind", () => {
  const payment = wallosWebhookPayload(
    { name: 'Netflix', price: '186000', currency: 'IDR', date: '2026-12-22' },
    '2026-12-15'
  );
  assert.equal(payment.until, 7);
  assert.equal(reminderKey(payment.sub, 7), 'netflix|2026-12-22|7');
  const [due] = dueReminders([{ ...payment.sub }], { today: '2026-12-15', days: [7, 1], sent: {} });
  assert.equal(due.key, 'netflix|2026-12-22|7');
  assert.equal(wallosWebhookPayload({ name: 'x', date: 'soon' }, '2026-12-15'), null);
  assert.match(money(186000, 'IDR'), /IDR\s?186,000/);
  assert.equal(todayIn('Asia/Jakarta', Date.parse('2026-12-15T18:00:00Z')), '2026-12-16');
});

// ── State ─────────────────────────────────────────────────────────────────────

test('state: kept in a file, survives a restart, and forgets old updates', () => {
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  const now = Date.now();
  updateState((state) => {
    state.backup = { ok: true, message: 'done', time: now };
    state.diun.push({ line: 'old', time: now - 25 * 3600_000 }, { line: 'new', time: now });
  }, now);
  assert.ok(existsSync(process.env.GHOST_HOMELAB_STATE_PATH));
  forgetState();
  const state = loadState();
  assert.equal(state.backup.message, 'done');
  assert.deepEqual(
    state.diun.map((u) => u.line),
    ['new']
  );
  assert.ok(JSON.parse(readFileSync(process.env.GHOST_HOMELAB_STATE_PATH, 'utf-8')).backup);
});

test('backup results come from ntfy messages titled like the backup script', () => {
  const ok = ntfyNotice({
    id: '1',
    event: 'message',
    title: 'Backup ok',
    message: '12 GB in 4 min',
    time: 1765760000,
  });
  assert.deepEqual(backupResult(ok), { ok: true, message: '12 GB in 4 min', time: 1765760000000 });
  assert.equal(
    backupResult(ntfyNotice({ id: '2', event: 'message', title: 'Backup FAILED', message: 'disk' }))
      .ok,
    false
  );
  assert.equal(backupResult(ntfyNotice({ id: '3', event: 'message', title: 'SMART' })), null);
});

// ── Daily brief ───────────────────────────────────────────────────────────────

test('brief: parts not set up or failing are left out; the rest still goes', async () => {
  stubFetch({
    'api.open-meteo.com': {
      daily: {
        time: ['2026-12-15'],
        temperature_2m_max: [32.6],
        temperature_2m_min: [24.2],
        precipitation_probability_max: [80],
        weather_code: [63],
      },
    },
    'air-quality-api.open-meteo.com': new TypeError('fetch failed'),
  });
  const config = homelabConfig({
    GHOST_DISK_PATHS: TEST_DIR,
    GHOST_BRIEF_TZ: 'Asia/Tokyo',
    GHOST_BRIEF_LAT: '35.7',
    GHOST_BRIEF_LON: '139.7',
  });
  const now = Date.parse('2026-12-15T00:00:00Z');
  const state = {
    backup: null,
    diun: [{ repo: 'nginx', tag: '1.27', running: '1.26', time: now }],
    wallosSent: {},
    kuma: {},
  };
  const parts = await quietly(() => gatherBrief(config, state, { now }));
  const byName = Object.fromEntries(parts.result.map((part) => [part.name, part.text]));
  assert.equal(byName.weather, '🌤️ Today: 33° / 24°, rain, 80% chance of rain'); // no air: left out
  assert.equal(byName.backup, null);
  assert.equal(byName.kuma, null);
  assert.equal(byName.payments, null);
  assert.match(byName.disk, /free of/);
  assert.match(byName.updates, /- \*\*nginx\*\* 1\.26 → 1\.27/);

  const text = assembleBrief(parts.result, { pick: first });
  assert.ok(text.startsWith(first(lines.briefGreeting)));
  assert.ok(text.includes('nginx'));

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const offline = await quietly(() =>
    gatherBrief(homelabConfig({ GHOST_DISK_PATHS: '' }), { ...state, diun: [] }, { now })
  );
  assert.equal(assembleBrief(offline.result), lines.briefEmpty);
});

test('brief: the likeliest hour of rain, among the hours that are left', () => {
  const hourly = {
    time: ['00', '06', '07', '15', '16', '21'].map((hour) => `2026-12-26T${hour}:00`),
    precipitation_probability: [99, 98, 40, 94, 94, 50],
  };
  const at = (utc) => likeliestRain(hourly, 'Asia/Jakarta', Date.parse(utc));
  assert.equal(at('2026-12-26T00:00:00Z'), '15:00'); // 07:00 there: the night is over
  assert.equal(at('2026-12-26T14:05:00Z'), '21:00'); // 21:05
  assert.equal(at('2026-12-26T15:00:00Z'), null); // 22:00: nothing left
  const now = Date.parse('2026-12-26T00:00:00Z');
  const dry = { ...hourly, precipitation_probability: [0, 0, 5, 20, 10, null] };
  assert.equal(likeliestRain(dry, 'Asia/Jakarta', now), null);
  assert.equal(likeliestRain(undefined, 'Asia/Jakarta', now), null);
  assert.equal(
    formatWeather({ high: 31, low: 25, rain: 94, rainAt: '15:00', code: 95 }),
    '🌤️ Today: 31° / 25°, thunderstorms, 94% chance of rain, likeliest around 15:00'
  );
});

test('brief: weather, air and backup lines', () => {
  assert.equal(
    formatWeather({ high: 31, low: 25, rain: 20, code: 2, aqi: 112 }),
    '🌤️ Today: 31° / 25°, partly cloudy, 20% chance of rain\n🌫️ Air: US AQI 112, unhealthy for sensitive groups'
  );
  assert.throws(() => formatWeather({}));
  const time = Date.parse('2026-12-14T19:10:00Z');
  assert.equal(
    formatBackup({ ok: true, message: '', time }, time + 3600_000, 'Asia/Jakarta'),
    '✅ Last backup ok, 15 Dec, 02:10'
  );
  assert.match(
    formatBackup({ ok: false, message: 'no space', time }, time + 3 * 86_400_000),
    /❌ Last backup FAILED.*no space$/
  );
  assert.match(
    formatBackup({ ok: true, message: '', time }, time + 9 * 86_400_000),
    /\n⚠️ No backup report for 9d 0h\. The backup timer or its ntfy message may be broken\.$/
  );
  assert.equal(formatBackup(null), null);
});

test('brief: overdue payments come first; far-off and undated ones are left out', () => {
  const sub = (name, date) => ({ name, price: 5, currency: 'USD', date });
  const subs = [
    sub('Later', '2026-12-28'),
    sub('Soon', '2026-12-21'),
    sub('Undated', ''),
    sub('Late', '2026-12-19'),
    sub('Later still', '2026-12-17'),
    sub('Now', '2026-12-20'),
  ];
  assert.equal(
    formatPayments(subs, '2026-12-20'),
    [
      '💳 Payments this week:',
      '- **Later still**: $5.00 on 2026-12-17 (overdue by 3 days)',
      '- **Late**: $5.00 on 2026-12-19 (overdue by 1 day)',
      '- **Now**: $5.00 on 2026-12-20 (today)',
      '- **Soon**: $5.00 on 2026-12-21 (tomorrow)',
    ].join('\n')
  );
  assert.equal(formatPayments([], '2026-12-20'), '💳 No payments in the next week');
});

test('brief: the time until the next 07:00 in Jakarta', () => {
  assert.equal(msUntil('07:00', 'Asia/Jakarta', Date.parse('2026-12-14T23:00:00Z')), 1 * 3600_000); // 06:00 WIB
  assert.equal(msUntil('07:00', 'Asia/Jakarta', Date.parse('2026-12-15T00:00:00Z')), 24 * 3600_000); // 07:00 sharp
  assert.equal(
    msUntil('07:00', 'Asia/Jakarta', Date.parse('2026-12-15T01:30:00Z')),
    22.5 * 3600_000
  );
  assert.ok(validTime('07:00') && validTime('7:05') && !validTime('25:00') && !validTime('off'));
});

// ── /np ───────────────────────────────────────────────────────────────────────

test('/np: only the listed accounts are ever shown; no other sessions are', async () => {
  const calls = stubFetch({
    '/Sessions': [
      {
        UserName: 'alice',
        NowPlayingItem: {
          Type: 'Episode',
          Name: 'Pilot',
          SeriesName: 'Show',
          ParentIndexNumber: 1,
          IndexNumber: 2,
        },
        PlayState: { IsPaused: true },
      },
      { UserName: 'bob', NowPlayingItem: { Type: 'Movie', Name: 'Private', ProductionYear: 2020 } },
      { UserName: 'alice', DeviceName: 'idle phone' },
    ],
    '/rest/getNowPlaying': {
      'subsonic-response': {
        status: 'ok',
        nowPlaying: {
          entry: [{ username: 'Alice', title: 'Song', artist: 'Band', album: 'LP', minutesAgo: 0 }],
        },
      },
    },
  });
  const jellyfin = await jellyfinNowPlaying({ url: 'http://jf', key: 'k' });
  assert.equal(calls[0].options.headers.Authorization, 'MediaBrowser Token="k"');
  const navidrome = await navidromeNowPlaying({
    url: 'http://nd',
    user: 'ghost',
    token: 't',
    salt: 's',
  });
  const shown = onlyListed([...jellyfin, ...navidrome], ['alice']);
  assert.equal(shown.length, 2);
  assert.ok(shown.every((item) => item.user.toLowerCase() === 'alice'));
  assert.equal(onlyListed(jellyfin, []).length, 0); // nobody listed: nobody shown

  const text = formatNowPlaying(shown, { pick: first });
  assert.ok(text.includes('📺 **Show** S01E02 "Pilot" ⏸️'));
  assert.ok(text.includes('🎵 **Song** by Band · *LP*'));
  assert.ok(!text.includes('Private'));
  assert.ok(text.endsWith(first(lines.npMusic)));
  assert.equal(formatNowPlaying([], { pick: first }), first(lines.npNothing));
});

test('/np: not set up says so privately', async () => {
  const { replies, interaction } = fakeInteraction({}, '1');
  await np.execute(interaction);
  assert.deepEqual(replies[0], { content: lines.npOff, flags: 64 });
});

// ── ntfy relay ────────────────────────────────────────────────────────────────

test('ntfy: only message events become notices; priority picks the tone', () => {
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"a","event":"open"}')), null);
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"b","event":"keepalive"}')), null);
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"c","event":"message_delete"}')), null);
  assert.equal(parseNtfyLine('not json'), null);
  const routine = ntfyNotice({
    id: 'd',
    event: 'message',
    message: 'Backup ok',
    tags: ['white_check_mark'],
  });
  assert.equal(routine.priority, 3);
  assert.equal(routine.urgent, false);
  assert.equal(routine.emoji, '✅');
  const urgent = ntfyNotice({
    id: 'e',
    event: 'message',
    title: 'Power outage',
    message: 'On battery',
    priority: 5,
  });
  assert.equal(urgent.urgent, true);
  assert.equal(urgent.line, '**Power outage**: On battery');
});

function fakeNtfy(connections) {
  const urls = [];
  const fetchImpl = async (url, { signal }) => {
    urls.push(String(url));
    const list = connections.shift() ?? [];
    if (!list.length && !connections.length) {
      return new Response(
        new ReadableStream({
          start(stream) {
            signal.addEventListener('abort', () => stream.error(signal.reason));
          },
        })
      );
    }
    return new Response(list.map((line) => JSON.stringify(line)).join('\n') + '\n');
  };
  return { urls, fetchImpl };
}

const msg = (id, extra = {}) => ({ id, event: 'message', topic: 'homelab', message: id, ...extra });

test('ntfy relay: reconnects with since=<last id>, and passes nothing on twice', async () => {
  const { urls, fetchImpl } = fakeNtfy([
    [{ id: 'o1', event: 'open' }, msg('A'), { id: 'k', event: 'keepalive' }, msg('B')],
    [msg('B'), msg('C', { priority: 1 }), msg('D')],
    [],
  ]);
  const got = [];
  const { result: relay, lines: printed } = await quietly(async () => {
    const started = startNtfyRelay({
      url: 'http://localhost:8383/',
      topic: 'homelab',
      minPriority: 2,
      onNotice: (notice) => got.push(notice.id),
      fetchImpl,
      backoffFirstMs: 5,
    });
    while (urls.length < 3) await sleep(5);
    return started;
  });
  await relay.stop();
  assert.equal(urls[0], 'http://localhost:8383/homelab/json');
  assert.equal(urls[1], 'http://localhost:8383/homelab/json?since=B');
  assert.equal(urls[2], 'http://localhost:8383/homelab/json?since=D');
  assert.deepEqual(got, ['A', 'B', 'D']);
  assert.ok(printed.some((line) => line.includes('ntfy relay connected')));
  assert.ok(!printed.some((line) => line.includes('homelab'))); // the topic stays out of the log
});

test('ntfy relay: a failing ntfy is retried, not fatal', async () => {
  let calls = 0;
  const { result: relay } = await quietly(async () => {
    const started = startNtfyRelay({
      url: 'http://localhost:8383',
      topic: 't',
      onNotice: () => {},
      fetchImpl: async () => {
        calls++;
        throw new TypeError('fetch failed');
      },
      backoffFirstMs: 5,
    });
    while (calls < 3) await sleep(5);
    return started;
  });
  await relay.stop();
  assert.ok(calls >= 3);
});

// ── Posting ───────────────────────────────────────────────────────────────────

const update = (n) => diunNotice({ image: `app${n}:1.${n}` });
const backup = ntfyNotice({
  id: 'b',
  event: 'message',
  title: 'Backup',
  message: 'ok',
  tags: ['white_check_mark'],
});
const outage = ntfyNotice({
  id: 'p',
  event: 'message',
  title: 'Power outage',
  message: 'On battery',
  priority: 5,
});
const kumaDown = kumaAlert(kumaBody(0, '2026-12-15 01:00:00')).notice;
const payment = {
  source: 'wallos',
  urgent: false,
  emoji: '💳',
  line: '**Netflix** on 2026-12-22 (in 7 days)',
};

test('format: urgent facts first, then her serious line; routine grouped by source', () => {
  const text = formatPost([update(1), backup, outage, kumaDown, payment], { pick: first });
  const out = text.split('\n');
  assert.equal(out[0], '🚨 **Power outage**: On battery');
  assert.equal(out[1], '🔴 **Jellyfin** is down');
  assert.equal(out[2], first(lines.urgent));
  for (const intro of [lines.update, lines.relay, lines.wallos])
    assert.ok(text.includes(first(intro)));
  assert.ok(text.includes('- 💳 **Netflix**'));
  assert.ok(!/captain/i.test(text));
});

test('format: a role is pinged only for urgent posts; text cannot ping anyone', async () => {
  assert.ok(
    formatPost([update(1), update(2)], { pick: first, roleId: '42' }).startsWith(
      first(lines.updates)
    )
  );
  assert.ok(formatPost([outage], { pick: first, roleId: '42' }).startsWith('<@&42>\n🚨'));
  const sneaky = ntfyNotice({ id: 's', event: 'message', message: '@everyone **bold**' });
  assert.equal(sneaky.line, '@everyone \\*\\*bold\\*\\*');

  const sent = [];
  const channel = { isTextBased: () => true, send: async (message) => sent.push(message) };
  const client = { channels: { fetch: async () => channel } };
  await quietly(() => postNotices(client, '1', [backup], { roleId: '42', pick: first }));
  await quietly(() => postNotices(client, '1', [outage], { roleId: '42', pick: first }));
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: [] });
  assert.deepEqual(sent[1].allowedMentions, { parse: [], roles: ['42'] });
});

test('posting: Discord failing is logged, never thrown', async () => {
  const down = { channels: { fetch: async () => Promise.reject(new Error('Unknown Channel')) } };
  assert.equal((await quietly(() => postNotices(down, '1', [backup]))).result, false);
});

test('long posts are split for Discord, between lines where possible', () => {
  const chunks = splitForDiscord(
    Array.from({ length: 60 }, (_, i) => `line ${i} ${'x'.repeat(50)}`).join('\n')
  );
  assert.ok(chunks.length > 1 && chunks.every((chunk) => chunk.length <= 2000));
  assert.ok(splitForDiscord('y'.repeat(4500)).every((chunk) => chunk.length <= 2000));
});

test('batching: routine notices within the window share one post; urgent goes at once', async () => {
  const sent = [];
  const batcher = createBatcher({ send: async (items) => sent.push(items), delayMs: 30 });
  await batcher.add(update(1));
  await batcher.add(backup);
  assert.equal(sent.length, 0);
  await sleep(60);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].length, 2);
  await batcher.add(update(2));
  await batcher.add(outage);
  assert.equal(sent.length, 2);
  assert.deepEqual(
    sent[1].map((item) => item.source),
    ['diun', 'ntfy']
  );
});

test('off unless set up; missing pieces turn a part off without stopping her', async () => {
  assert.equal(startHomelab({}, {}), null);
  assert.equal(
    (await quietly(() => startHomelab({}, { GHOST_NTFY_URL: 'http://x' }))).result,
    null
  );
  const { result: running } = await quietly(() =>
    startHomelab(
      { channels: { fetch: async () => null } },
      {
        GHOST_UPDATES_CHANNEL_ID: '1',
        GHOST_WEBHOOK_PORT: '8787',
        GHOST_WEBHOOK_TOKEN: 'short',
        GHOST_NTFY_URL: 'http://x',
        GHOST_BRIEF_TIME: 'off',
        GHOST_DISK_PATHS: '',
      }
    )
  );
  assert.equal(running.stops.length, 0); // no server without a real token, no relay without a topic
  const { result: briefOnly } = await quietly(() =>
    startHomelab(
      { channels: { fetch: async () => null } },
      { GHOST_UPDATES_CHANNEL_ID: '1', GHOST_DISK_PATHS: '' }
    )
  );
  assert.equal(briefOnly.stops.length, 1); // the daily brief, at 07:00 by default
  briefOnly.stops[0]();
});

test('disk: one urgent post when a disk runs low, again only after it recovered', async () => {
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  const posted = [];
  const batcher = { add: async (item) => posted.push(item) };
  const config = homelabConfig({ GHOST_DISK_PATHS: '/mnt/media' });
  const at = (pct) => async () => [{ path: '/mnt/media', free: pct * 1e10, total: 100e10 }];
  for (const pct of [20, 9, 8, 11, 9, 12.5, 9]) await checkDisks(config, batcher, at(pct));
  assert.equal(posted.length, 2); // 9 posts; 8, 11 and 9 don't (11 isn't 2 points over); 12.5 resets
  assert.ok(posted.every((item) => item.urgent));
  assert.match(
    posted[0].line,
    /\*\*\/mnt\/media\*\* is down to 90\.0 GB free \(9\.0%, under 10%\)/
  );
  assert.equal(homelabConfig({ GHOST_DISK_MIN_FREE_PCT: '150' }).diskMinFreePct, 10);
});

test('quiet: Kuma is muted for a while, then one post for whatever is still down', async () => {
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  const posts = [];
  const channel = { isTextBased: () => true, send: async ({ content }) => posts.push(content) };
  const port = 20000 + Math.floor(Math.random() * 20000);
  const token = 'a-long-enough-test-token';
  await quietly(() => stopHomelab()); // an earlier test may have left her running
  assert.equal(await setQuiet(30), null); // homelab notices off: nothing to mute
  await quietly(() =>
    startHomelab(
      { channels: { fetch: async () => channel } },
      {
        GHOST_UPDATES_CHANNEL_ID: '1',
        GHOST_WEBHOOK_PORT: String(port),
        GHOST_WEBHOOK_HOST: '127.0.0.1',
        GHOST_WEBHOOK_TOKEN: token,
        GHOST_BRIEF_TIME: 'off',
        GHOST_DISK_PATHS: '',
        GHOST_UPDATES_BATCH_MS: '10',
      }
    )
  );
  const server = { address: () => ({ port }) };
  const kuma = (id, name, status) =>
    call(server, {
      path: '/kuma',
      auth: `Bearer ${token}`,
      body: JSON.stringify({
        heartbeat: { status, time: '2026-12-16 01:00:00.000', msg: '' },
        monitor: { id, name },
      }),
    });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { result: muted } = await quietly(() => setQuiet(30));
    assert.ok(muted.until > Date.now());
    assert.equal(await kuma(1, 'Jellyfin', 0), 204);
    assert.equal(await kuma(2, 'Navidrome', 0), 204);
    assert.equal(await kuma(1, 'Jellyfin', 1), 204);
    forgetState();
    assert.deepEqual(loadState().quiet.touched, ['1', '2']); // kept across a restart
    const { result: ended } = await quietly(() => setQuiet(0));
    assert.deepEqual(ended, { ended: true });
    assert.equal((await quietly(() => setQuiet(0))).result.ended, false);
  } finally {
    await quietly(() => stopHomelab());
  }
  assert.equal(posts.length, 1);
  assert.match(posts[0], /Still down after maintenance: \*\*Navidrome\*\*/);
  assert.doesNotMatch(posts[0], /Jellyfin/);
});

test('backup: none seen is neutral until one was due, then a problem; tracking start is kept', () => {
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  const config = homelabConfig({ GHOST_NTFY_URL: 'http://ntfy', GHOST_NTFY_TOPIC: 'test' });
  const since = loadState().since;
  forgetState();
  assert.equal(loadState().since, since); // saved on first load, not reset by a restart
  const day = 86_400_000;
  const early = backupStatus(config, { backup: null, since }, since + 3 * day);
  assert.deepEqual(early, { line: `⚪ ${lines.noBackup}`, ok: true });
  const late = backupStatus(config, { backup: null, since }, since + 9 * day);
  assert.equal(late.ok, false);
  assert.match(late.line, /^⚠️ No backup has reported in for 9d 0h\./);
  const failed = { ok: false, message: '', time: since };
  assert.equal(backupStatus(config, { backup: failed, since }, since + day).ok, false);
  const fine = { ok: true, message: '', time: since };
  assert.equal(backupStatus(config, { backup: fine, since }, since + day).ok, true);
  assert.equal(backupStatus(config, { backup: fine, since }, since + 9 * day).ok, false);

  // Without the relay no report can come, so nothing is ever missing.
  for (const env of [{}, { GHOST_NTFY_URL: 'http://ntfy' }]) {
    assert.equal(backupStatus(homelabConfig(env), { backup: null, since }, since + 99 * day), null);
    assert.equal(backupStatus(homelabConfig(env), { backup: fine, since }, since + 99 * day), null);
  }
});

test('defaults: nothing assumes a particular homelab', async () => {
  const config = homelabConfig({});
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.deepEqual(config.diskPaths, ['/']);
  assert.equal(config.brief.timeZone, here);
  assert.equal(config.brief.place, null);

  const place = (lat, lon) =>
    homelabConfig({ GHOST_BRIEF_LAT: lat, GHOST_BRIEF_LON: lon }).brief.place;
  assert.deepEqual(place('51.5', '-0.13'), { lat: 51.5, lon: -0.13 });
  assert.deepEqual(place('0', '0'), { lat: 0, lon: 0 }); // written out, it's a place
  for (const [lat, lon] of [
    ['', ''],
    [' ', ' '],
    ['51.5', ''],
    [undefined, '1'],
    ['x', '1'],
    ['91', '1'],
  ])
    assert.equal(place(lat, lon), null, `${lat},${lon}`);

  const calls = stubFetch({});
  const state = { backup: null, since: 0, diun: [], wallosSent: {}, kuma: {} };
  const { result, lines: said } = await quietly(() =>
    gatherBrief(homelabConfig({ GHOST_DISK_PATHS: '' }), state)
  );
  assert.equal(assembleBrief(result), lines.briefEmpty);
  assert.equal(calls.length, 0); // no weather asked for
  assert.deepEqual(said, []);

  // /status with nothing set up: no complaints, whatever the time since she started.
  rmSync(process.env.GHOST_HOMELAB_STATE_PATH, { force: true });
  forgetState();
  updateState((saved) => (saved.since = 0));
  const report = await homelabReport(homelabConfig({ GHOST_DISK_PATHS: '' }), { brainAwake: true });
  assert.equal(report.ok, true);
  assert.equal(report.backup, null);
  forgetState();
});

test('a mistyped time zone warns and uses the default, and she still starts', async () => {
  const env = {
    GHOST_UPDATES_CHANNEL_ID: '1',
    GHOST_BRIEF_TZ: 'Nowhere/City',
    GHOST_BRIEF_LAT: '51.5',
    GHOST_DISK_PATHS: '',
  };
  const client = { channels: { fetch: async () => null } };
  const { result, lines: said } = await quietly(() => startHomelab(client, env));
  await quietly(() => stopHomelab());
  assert.ok(result);
  assert.ok(said.some((line) => /GHOST_BRIEF_TZ "Nowhere\/City" isn't a time zone/.test(line)));
  assert.ok(said.some((line) => /no weather/.test(line))); // only one of the coordinates
  assert.equal(homelabConfig(env).brief.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test('fitLines: cuts at whole lines and says how many were left out', () => {
  const text = ['**a** one', '**b** two', '**c** three'].join('\n');
  assert.equal(fitLines(text, 100), text);
  assert.equal(fitLines(text, 30), '**a** one\n…and 2 more');
  assert.equal(fitLines('x'.repeat(50), 10), '…and 1 more');
});
