import { quietly, TEST_DIR } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';
import { createServer } from 'http';
import { join } from 'path';
import { createHomelab, dailyJob } from '../src/homelab/index.js';
import { formatUpdates } from '../src/homelab/brief.js';
import { runningTags } from '../src/homelab/docker.js';
import { homelabConfig } from '../src/config.js';
import { createStateStore } from '../src/homelab/state.js';

const settings = { GHOST_UPDATES_CHANNEL_ID: '1', GHOST_BRIEF_TIME: 'off', GHOST_DISK_PATHS: '' };
const client = { channels: { fetch: async () => null } };

test('homelab instance: none without a channel', () => {
  const store = createStateStore(() => join(TEST_DIR, 'instance-none.json'));
  assert.equal(createHomelab(client, {}, { store }), null);
  assert.equal(existsSync(join(TEST_DIR, 'instance-none.json')), false);
});

test('homelab instance: two instances keep their own state and mute', async () => {
  const pathA = join(TEST_DIR, 'instance-a.json');
  const pathB = join(TEST_DIR, 'instance-b.json');
  const a = createHomelab(client, settings, { store: createStateStore(() => pathA) });
  const b = createHomelab(client, settings, { store: createStateStore(() => pathB) });
  try {
    const { result: muted } = await quietly(() => a.setQuiet(30));
    assert.ok(muted.until > Date.now());
    assert.ok(JSON.parse(readFileSync(pathA, 'utf-8')).quiet);
    assert.equal(JSON.parse(readFileSync(pathB, 'utf-8')).quiet, null); // b's own file, unmuted
    const { result: ended } = await quietly(() => b.setQuiet(0));
    assert.deepEqual(ended, { ended: false }); // b had no mute of its own
    assert.ok(JSON.parse(readFileSync(pathA, 'utf-8')).quiet); // and a's is still on
    assert.deepEqual((await quietly(() => a.setQuiet(0))).result, { ended: true });
    assert.equal(JSON.parse(readFileSync(pathA, 'utf-8')).quiet, null);
  } finally {
    await quietly(() => a.stop());
    await quietly(() => b.stop());
  }
  assert.equal(await a.setQuiet(30), null); // stopped: nothing to mute, nothing posted
});

test('homelab state store: one file each, read once and kept in memory', () => {
  const path = join(TEST_DIR, 'instance-store.json');
  const store = createStateStore(() => path);
  const since = store.load().since;
  store.update((state) => (state.backup = { ok: true, message: '', time: 1 }));
  assert.equal(store.load().backup.ok, true);
  store.forget();
  assert.equal(store.load().since, since); // read back from the file
  assert.equal(store.load().backup.ok, true);
});

// Wallos (through fetch) and Docker (a local server) as she sees them.
async function fakeServices(t, { payments, containers, wallosUp = true }) {
  const realFetch = globalThis.fetch;
  t.after(() => (globalThis.fetch = realFetch));
  globalThis.fetch = async () => ({
    ok: wallosUp,
    status: wallosUp ? 200 : 500,
    json: async () => ({
      success: true,
      subscriptions: payments,
      currencies: [{ id: 1, code: 'USD' }],
    }),
  });
  const server = createServer((req, res) => {
    const answer = req.url === '/containers/json' && containers;
    res.writeHead(answer ? 200 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(answer || {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const claude = (n) => ({ name: 'Claude', price: 22.2, currency_id: 1, next_payment: inDays(n) });

async function runDaily(t, name, { env = {}, posts = [], sendFails = false, ...services }) {
  const url = await fakeServices(t, services);
  const store = createStateStore(() => join(TEST_DIR, `daily-${name}.json`));
  const config = homelabConfig({
    GHOST_UPDATES_CHANNEL_ID: '1',
    GHOST_DISK_PATHS: '',
    GHOST_BRIEF_TZ: 'UTC',
    GHOST_WALLOS_URL: url,
    GHOST_WALLOS_API_KEY: 'key',
    GHOST_DOCKER_URL: url,
    ...env,
  });
  const send = async ({ content }) => {
    if (sendFails) throw new Error('no');
    posts.push(content);
  };
  const reminders = [];
  const batcher = { add: async (notice) => reminders.push(notice.line) };
  const channel = { isTextBased: () => true, send };
  const run = () =>
    quietly(() =>
      dailyJob(config, { client: { channels: { fetch: async () => channel } }, batcher, store })
    );
  await run();
  return { posts, reminders, store, run };
}

test('daily job: a payment the brief listed gets no second reminder', async (t) => {
  const { posts, reminders, store } = await runDaily(t, 'listed', { payments: [claude(1)] });
  assert.match(posts.join('\n'), /Payments this week:\n- \*\*Claude\*\*: \$22\.20 .*\(tomorrow\)/);
  assert.deepEqual(reminders, []);
  assert.equal(Object.keys(store.load().wallosSent).length, 1); // a restart won't send it either
});

test('daily job: reminders still go out when the brief is off, not posted, or stops short', async (t) => {
  const payments = [claude(1)];
  const off = await runDaily(t, 'off', { payments, env: { GHOST_BRIEF_TIME: 'off' } });
  assert.deepEqual([off.posts.length, off.reminders.length], [0, 1]);
  const failed = await runDaily(t, 'failed', { payments, sendFails: true });
  assert.equal(failed.reminders.length, 1);
  const far = await runDaily(t, 'far', {
    payments: [claude(12)],
    env: { GHOST_WALLOS_DAYS: '14,1' },
  });
  assert.equal(far.reminders.length, 1); // 12 days away: past the week the brief lists
  const down = await runDaily(t, 'down', { payments, wallosUp: false });
  assert.deepEqual([down.reminders.length, down.store.load().wallosSent], [0, {}]); // kept for later
});

test('brief: updates that are already installed are left out', async () => {
  const update = (repo, running, tag) => ({ repo, running, tag, status: 'new', time: 1 });
  const diun = [
    update('bellamy/wallos', '6.2.0', '6.2.1'),
    update('linuxserver/qbittorrent', '5.3.1', '5.3.2'),
    update('mediawiki', '1.43.1', '1.43.4'),
    update('gone/app', '1.0', '1.1'),
  ];
  const tagsNow = new Map([
    ['bellamy/wallos', ['6.2.1']], // installed
    ['linuxserver/qbittorrent', ['5.3.2', '5.3.1']], // one of two still old
    ['mediawiki', ['1.43.2']], // updated, but not all the way
  ]);
  assert.equal(
    formatUpdates(diun, { tagsNow }),
    '📦 New versions in the last day:\n- **qbittorrent** 5.3.1 → 5.3.2\n- **mediawiki** 1.43.2 → 1.43.4\n- **app** 1.0 → 1.1'
  );
  assert.equal(formatUpdates(diun.slice(0, 1), { tagsNow }), null);
  assert.match(formatUpdates(diun.slice(0, 1)), /6\.2\.0 → 6\.2\.1/); // Docker can't say
});

test('docker: the tags running now, by image; null when it is off or down', async (t) => {
  const url = await fakeServices(t, {
    containers: [
      { Image: 'docker.io/bellamy/wallos:6.2.1' },
      { Image: 'nginx:1.27' },
      { Image: 'nginx:1.26' },
      { Image: 'sha256:abc' },
    ],
  });
  assert.deepEqual(
    [...(await runningTags(url))],
    [
      ['bellamy/wallos', ['6.2.1']],
      ['nginx', ['1.27', '1.26']],
    ]
  );
  assert.equal(await runningTags(null), null);
  const down = await fakeServices(t, {});
  assert.equal((await quietly(() => runningTags(down))).result, null);
});
