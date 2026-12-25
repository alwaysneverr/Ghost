import { quietly, TEST_DIR } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createNotesChecker,
  flagNotes,
  githubRepo,
  MAX_REQUESTS_PER_HOUR,
  notChecked,
  releasesBetween,
  summarize,
  withNotes,
} from '../src/homelab/releaseNotes.js';
import { createHomelab } from '../src/homelab/index.js';
import { createStateStore } from '../src/homelab/state.js';
import { homelabConfig } from '../src/config.js';

// The real releases, as GitHub's API gave them on 2026-12-25 (the fields used here).
const saved = (name) =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/release-notes/${name}.json`, import.meta.url), 'utf-8')
  );
const release = (tag_name, body = 'Fixes.', more = {}) => ({ tag_name, body, ...more });
const sourceUrl = 'https://github.com/owner/app';
const ask = (releases, tag, running) =>
  createNotesChecker({ get: async () => releases })({ tag, running, sourceUrl });

test('release notes: the four real updates of 22 December', async () => {
  const navidrome = await ask(saved('navidrome'), '0.66.0', '0.65.0');
  assert.equal(navidrome.rank, 0);
  assert.match(navidrome.lines[0], /^🔴 \*\*Security\*\* `v0\.66\.0`: “.*nine security vulnerab/);
  assert.match(navidrome.lines[1], /Unauthenticated memory exhaustion/);
  assert.match(navidrome.lines[2], /11 more lines/);
  assert.match(
    navidrome.lines[3],
    /^🟡 .*“Back up your database first: older versions cannot read/
  );
  assert.equal(navidrome.lines.at(-1), 'Notes read: `v0.66.0`'); // not the running 0.65.0

  const ntfy = await ask(saved('ntfy'), 'v2.39.0', 'v2.38.4');
  assert.equal(ntfy.rank, 0);
  assert.match(ntfy.lines[0], /It is also a security release/);
  assert.match(ntfy.lines[1], /Require the current password/);
  assert.ok(!ntfy.lines.some((line) => line.includes('🟡')));

  const homepage = await ask(saved('homepage'), 'v2.11.0', 'v2.9.1');
  assert.equal(homepage.rank, 1);
  assert.match(homepage.lines[1], /omada controller 6\.4 breaking changes”$/); // a false alarm, quoted
  assert.equal(homepage.lines.at(-1), 'Notes read: `v2.11.0`, `v2.10.0`');

  // LinuxServer: version-3.2.1.5871 is release 3.2.1.5871-ls174; develop- and nightly- aren't.
  const prowlarr = await ask(saved('prowlarr'), 'version-3.2.1.5871', 'version-3.1.0.5799');
  assert.equal(prowlarr.rank, 1);
  assert.match(prowlarr.lines[0], /`3\.2\.1\.5871-ls174`: “Fixed: \(SecretCinema\) Migrated/);
  assert.equal(prowlarr.lines.at(-1), 'Notes read: `3.2.1.5871-ls174`');
});

test('release notes: which releases count', () => {
  const tags = (list, running, tag) =>
    releasesBetween(list, running, tag).map((each) => each.tag_name);
  const list = [
    release('v3.0.0'),
    release('v2.0.0'),
    release('v2.0.0-rc.1', '', { prerelease: true }),
    release('v1.9.5', '', { prerelease: true }), // a plain version counts all the same
    release('v1.9.4', '', { draft: true }),
    release('nightly-1.9.3'),
    release('v1.9.0'),
    release('v1.8.0'),
  ];
  assert.deepEqual(tags(list, '1.9', 'v2.0.0'), ['v2.0.0', 'v1.9.5']);
  assert.ok(tags(list, '1.9', '2.0.0-rc.1').includes('v2.0.0-rc.1'));
});

test('release notes: the repo comes only from a github.com link', () => {
  assert.equal(githubRepo('https://github.com/owner/app.git'), 'owner/app');
  assert.equal(githubRepo('https://github.com/owner/app/tree/main/docker'), 'owner/app');
  for (const bad of [
    null,
    '',
    'https://github.com/owner',
    'https://github.com/owner/..',
    'https://gitlab.com/owner/app',
    'https://github.com.evil.example/owner/app',
    'javascript:alert(1)',
  ])
    assert.equal(githubRepo(bad), null, String(bad));
});

test('release notes: headings flag the lines under them, until the next one', () => {
  const texts = (body, key) => flagNotes(body)[key].map((hit) => hit.text);
  assert.deepEqual(
    texts('## Breaking changes\n- Renamed x\n### Config\n- y\n## Other\n- z', 'breaking'),
    ['Renamed x', 'y']
  );
  assert.deepEqual(texts('**Security:**\n* One\n\n**Features:**\n* Two', 'security'), ['One']);
  assert.deepEqual(texts('## Security\n## Fixes\n- a', 'security'), ['Security']); // empty: itself
  assert.deepEqual(texts('- See [this](https://x.test/GHSA-aaaa-bbbb-cccc)', 'security'), [
    'See this',
  ]);
  assert.deepEqual(
    texts('No breaking changes\n<!-- breaking -->\nA non-breaking fix', 'breaking'),
    []
  );
  assert.deepEqual(texts('- Backups are bigger\n- Fix migrations', 'breaking').length, 2);
});

test('release notes: outside text is escaped, short, and mentions nobody', () => {
  const { lines } = summarize([
    release(
      'v1`@everyone',
      '- Security: @everyone <@123> <@&9> **bold** ~~x~~ ||y|| [click](https://evil.example/a) ' +
        'https://evil.example/b discord.gg/abc <img src=x> \u202e' +
        'word '.repeat(80)
    ),
  ]);
  const [quoted] = lines;
  assert.doesNotMatch(quoted, /@everyone[^`]*“|“.*@everyone|<@|evil|discord\.gg|<img|\u202e/);
  assert.match(quoted, /\\~\\~x|\\~~x/);
  assert.match(quoted, /\\\|/);
  assert.ok(quoted.length < 260, String(quoted.length));
});

test('release notes: anything missing says the notes were not checked', async () => {
  let asked = 0;
  const check = createNotesChecker({
    get: async () => {
      asked++;
      throw new Error('no answer in 8s');
    },
  });
  const first = async (notice) => (await check(notice)).lines.join();
  const known = { tag: '2.0', running: '1.0', sourceUrl };
  assert.match(await first({ ...known, sourceUrl: null }), /weren't checked: .*which GitHub repo/);
  assert.match(await first({ ...known, running: null }), /weren't checked: the running version/);
  assert.match(
    await first({ ...known, running: 'latest' }),
    /weren't checked: the running version/
  );
  assert.match(await first({ ...known, tag: 'latest' }), /weren't checked: the new tag/);
  assert.match(await first({ ...known, tag: '1.0' }), /weren't checked: same version/);
  assert.equal(asked, 0);
  assert.match(await first(known), /weren't checked: GitHub: no answer in 8s/);

  assert.match(
    (await ask([release('v1.0')], '2.0', '1.0')).lines[0],
    /weren't checked: .*has none/
  );
  assert.match((await ask({ message: 'odd' }, '2.0', '1.0')).lines[0], /weren't checked/);
  const partly = await ask([release('v1.5'), release('v1.0')], '2.0', '1.0');
  assert.match(partly.lines.at(-1), /Not all the notes were checked: the new version's/);
  const clean = await ask([release('v2.0'), release('v1.0')], '2.0', '1.0');
  assert.equal(clean.lines[0], "⚪ Nothing flagged. That doesn't mean it's safe.");
  assert.ok(clean.rank > partly.rank);
});

test('release notes: reads back to the running version, and stays under the limit', async () => {
  const urls = [];
  let clock = 0;
  const pages = (url) => {
    urls.push(url);
    const page = Number(new URL(url).searchParams.get('page'));
    return Array.from({ length: 50 }, (_, i) => release(`v1.${1000 - (page - 1) * 50 - i}`));
  };
  const check = createNotesChecker({ get: async (url) => pages(url), now: () => clock });
  const run = (running) => check({ tag: '1.1000', running, sourceUrl });
  assert.match((await run('1.940')).lines.at(-1), /and 57 more$/); // on the second page
  assert.equal(urls.length, 2);
  assert.ok(
    urls.every((url) => url.startsWith('https://api.github.com/repos/owner/app/releases?'))
  );
  assert.match((await run('1.1')).lines.at(-1), /too far back/); // four pages, then it says so
  assert.equal(urls.length, 6);
  for (let i = 0; i < 40; i++) await run('1.990');
  assert.equal(urls.length, MAX_REQUESTS_PER_HOUR);
  assert.match((await run('1.990')).lines[0], /too many GitHub requests/);
  clock += 3600_001;
  assert.match((await run('1.990')).lines[0], /Nothing flagged/);

  let refused = 0;
  const limited = createNotesChecker({
    get: async () => {
      refused++;
      throw new Error('HTTP 403');
    },
  });
  await limited({ tag: '2', running: '1', sourceUrl });
  await limited({ tag: '2', running: '1', sourceUrl });
  assert.equal(refused, 1); // GitHub said stop: no more for an hour
});

test('release notes: most urgent first, and a slow check never holds a post', async () => {
  const ranks = { a: 3, b: 0, c: 1 };
  const check = async ({ line }) => ({ rank: ranks[line], lines: [`note ${line}`] });
  const sorted = await withNotes([{ line: 'a' }, { line: 'b' }, { line: 'c' }], check);
  assert.deepEqual(
    sorted.map((notice) => notice.line),
    ['b\n  - note b', 'c\n  - note c', 'a\n  - note a']
  );
  const never = () => new Promise(() => {});
  const [late] = await withNotes([{ line: 'x' }], never, { deadlineMs: 10 });
  assert.equal(late.line, `x\n  - ${notChecked('GitHub took too long').lines[0]}`);
});

test('release notes: off by default', () => {
  assert.equal(homelabConfig({}).releaseNotes, false);
  assert.equal(homelabConfig({ GHOST_RELEASE_NOTES: 'true' }).releaseNotes, true);
});

// Runs a homelab with a stand-in Docker and `github` answering for GitHub.
async function withHomelab(env, github, run) {
  const docker = createServer((_req, res) =>
    res.end(
      JSON.stringify({
        Config: {
          Image: 'binwiederhier/ntfy:v2.38.4',
          Labels: { 'org.opencontainers.image.source': 'https://github.com/binwiederhier/ntfy' },
        },
      })
    )
  );
  await new Promise((resolve) => docker.listen(0, '127.0.0.1', resolve));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const token = 'a-long-enough-test-token';
  const posts = [];
  const channel = { isTextBased: () => true, send: async (message) => posts.push(message) };
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, options) => {
    asked.push(String(url));
    return github(url, options);
  };
  const store = createStateStore(() => join(TEST_DIR, `notes-${port}.json`));
  const homelab = (
    await quietly(() =>
      createHomelab(
        { channels: { fetch: async () => channel } },
        {
          GHOST_UPDATES_CHANNEL_ID: '1',
          GHOST_WEBHOOK_PORT: String(port),
          GHOST_WEBHOOK_HOST: '127.0.0.1',
          GHOST_WEBHOOK_TOKEN: token,
          GHOST_DOCKER_URL: `http://127.0.0.1:${docker.address().port}`,
          GHOST_BRIEF_TIME: 'off',
          GHOST_DISK_PATHS: '',
          ...env,
        },
        { store }
      )
    )
  ).result;
  const diun = async () => {
    const response = await realHttp(port, token, {
      status: 'new',
      image: 'docker.io/binwiederhier/ntfy:v2.39.0',
      metadata: { ctn_id: 'a'.repeat(64), ctn_names: 'ntfy' },
    });
    assert.equal(response, 202);
  };
  try {
    await quietly(() => run({ homelab, posts, asked, diun }));
  } finally {
    await quietly(() => homelab.stop());
    globalThis.fetch = realFetch;
    await new Promise((resolve) => docker.close(resolve));
  }
}

async function realHttp(port, token, body) {
  const { request } = await import('http');
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/diun',
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

const ON = { GHOST_RELEASE_NOTES: 'true' };
const urgent = { source: 'kuma', urgent: true, emoji: '🔴', line: '**Jellyfin** is down' };
const hang = () => new Promise(() => {});

test('release notes: from the webhook to the post, and nothing asked when off', async () => {
  await withHomelab(
    ON,
    async () => Response.json(saved('ntfy')),
    async (lab) => {
      await lab.diun();
      await lab.homelab.batcher.flush();
      assert.equal(lab.posts.length, 1);
      assert.match(lab.posts[0].content, /`v2\.39\.0` is out .*running v2\.38\.4/);
      assert.match(lab.posts[0].content, /\n {2}- 🔴 \*\*Security\*\* `v2\.39\.0`/);
      assert.deepEqual(lab.posts[0].allowedMentions, { parse: [], roles: [] });
    }
  );
  await withHomelab({}, hang, async (lab) => {
    await lab.diun();
    await lab.homelab.batcher.flush();
    assert.equal(lab.asked.length, 0);
    assert.doesNotMatch(lab.posts[0].content, /elease notes/);
  });
});

test('release notes: GitHub hanging delays no urgent notice and loses nothing at shutdown', async () => {
  await withHomelab(ON, hang, async (lab) => {
    await lab.diun();
    lab.homelab.batcher.add(urgent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(lab.posts.length, 1);
    assert.match(lab.posts[0].content, /Jellyfin/);
    await lab.homelab.stop();
    assert.equal(lab.posts.length, 2);
    assert.match(lab.posts[1].content, /`v2\.39\.0` is out/);
    assert.match(lab.posts[1].content, /weren't checked: I'm shutting down/);
  });
});
