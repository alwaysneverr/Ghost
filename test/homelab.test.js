import { quietly } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'http';
import { character } from '../src/character.js';
import { diunNotice, splitImage, createDiunServer } from '../src/diun.js';
import { parseNtfyLine, ntfyNotice, startNtfyRelay } from '../src/ntfy.js';
import {
  formatPost,
  splitForDiscord,
  createBatcher,
  postNotices,
  startHomelab,
} from '../src/notifications.js';

const first = (lines) => lines[0];

const DIUN = {
  diun_version: '4.34.0',
  hostname: 'mediaserver',
  status: 'new',
  provider: 'docker',
  image: 'docker.io/gethomepage/homepage:v2.10.0',
  hub_link: 'https://github.com/gethomepage/homepage/releases',
  mime_type: 'application/vnd.oci.image.index.v1+json',
  digest: 'sha256:abc',
  created: '2026-12-14T09:00:00Z',
  platform: 'linux/amd64',
  metadata: { ctn_names: 'homepage', ctn_state: 'running', something_new: 1 },
};

// ── Diun ──────────────────────────────────────────────────────────────────────

test('diun: a full payload becomes one line with the facts in it', () => {
  const notice = diunNotice(DIUN);
  assert.equal(notice.source, 'diun');
  assert.equal(notice.urgent, false);
  assert.match(notice.line, /\*\*gethomepage\/homepage\*\* `v2\.10\.0` is out/);
  assert.match(notice.line, /for homepage, built 2026-12-14/);
  assert.match(
    notice.line,
    /\[details\]\(<https:\/\/github\.com\/gethomepage\/homepage\/releases>\)/
  );
});

test('diun: missing and odd fields are fine; statuses that are not news are dropped', () => {
  assert.match(diunNotice({ image: 'nginx' }).line, /^\*\*nginx\*\* is out$/);
  assert.match(diunNotice({ status: 'update', image: 'x/y:1' }).line, /`1` was rebuilt/);
  assert.equal(
    diunNotice({ status: 'update', hub_link: 'javascript:alert(1)' }).line.includes('details'),
    false
  );
  assert.match(diunNotice({}).line, /an image/);
  assert.equal(diunNotice({ status: 'unchange', image: 'x' }), null);
  assert.equal(diunNotice(null), null);
  assert.deepEqual(splitImage('docker.io/library/nginx:1.27'), { repo: 'nginx', tag: '1.27' });
  assert.deepEqual(splitImage('localhost:5000/app'), { repo: 'localhost:5000/app', tag: null });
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

async function withServer(onNotice, run) {
  const server = createDiunServer({ token: 'a-long-enough-test-token', onNotice, maxBytes: 1024 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('diun webhook: only POST /diun with the right token gets through', async () => {
  const got = [];
  await withServer(
    async (notice) => got.push(notice),
    async (server) => {
      const ok = 'Bearer a-long-enough-test-token';
      const body = JSON.stringify(DIUN);
      assert.equal(await call(server, { body }), 401);
      assert.equal(await call(server, { body, auth: 'Bearer wrong' }), 401);
      assert.equal(await call(server, { body, auth: 'a-long-enough-test-token' }), 401);
      assert.equal(await call(server, { method: 'GET', auth: ok }), 404);
      assert.equal(await call(server, { path: '/other', auth: ok, body }), 404);
      assert.equal(await call(server, { auth: ok, body: '{nope' }), 400);
      assert.equal(await call(server, { auth: ok, body: 'x'.repeat(2048) }), 413);
      assert.equal(await call(server, { auth: ok, body: '{"status":"unchange"}' }), 204);
      assert.equal(got.length, 0);
      assert.equal(await call(server, { auth: ok, body }), 202);
      assert.equal(got.length, 1);
    }
  );
});

test("diun webhook: a 500 when the notice can't be posted, so Diun's log shows it", async () => {
  await quietly(() =>
    withServer(
      async () => {
        throw new Error('Unknown Channel');
      },
      async (server) => {
        const status = await call(server, {
          auth: 'Bearer a-long-enough-test-token',
          body: JSON.stringify(DIUN),
        });
        assert.equal(status, 500);
      }
    )
  );
});

// ── ntfy ──────────────────────────────────────────────────────────────────────

test('ntfy: only message events become notices; priority picks the tone', () => {
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"a","event":"open","topic":"t"}')), null);
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"b","event":"keepalive","topic":"t"}')), null);
  assert.equal(ntfyNotice(parseNtfyLine('{"id":"c","event":"message_delete"}')), null);
  assert.equal(parseNtfyLine('not json'), null);

  const routine = ntfyNotice({
    id: 'd',
    event: 'message',
    message: 'Backup ok',
    tags: ['white_check_mark'],
  });
  assert.equal(routine.priority, 3); // ntfy leaves the default out
  assert.equal(routine.urgent, false);
  assert.equal(routine.emoji, '✅');
  assert.equal(routine.line, 'Backup ok');

  const urgent = ntfyNotice({
    id: 'e',
    event: 'message',
    title: 'Power outage',
    message: 'On battery, shutting down in 5 min',
    priority: 5,
    tags: ['nothing_known'],
  });
  assert.equal(urgent.urgent, true);
  assert.equal(urgent.emoji, '');
  assert.equal(urgent.line, '**Power outage**: On battery, shutting down in 5 min');
  assert.equal(ntfyNotice({ id: 'f', event: 'message', priority: 4 }).urgent, true);
});

// A stand-in for ntfy: each connection streams the next list of lines, then ends.
function fakeNtfy(connections) {
  const urls = [];
  const fetchImpl = async (url, { signal }) => {
    urls.push(String(url));
    const lines = connections.shift() ?? [];
    if (!lines.length && !connections.length) {
      // Out of script: stay open and quiet until aborted, as a real stream would.
      return new Response(
        new ReadableStream({
          start(stream) {
            signal.addEventListener('abort', () => stream.error(signal.reason));
          },
        })
      );
    }
    return new Response(lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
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
  const { result: relay } = await quietly(async () => {
    const r = startNtfyRelay({
      url: 'http://localhost:8383/',
      topic: 'homelab',
      minPriority: 2,
      onNotice: (notice) => got.push(notice.id),
      fetchImpl,
      backoffFirstMs: 5,
    });
    while (urls.length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
    return r;
  });
  await relay.stop();
  assert.equal(urls[0], 'http://localhost:8383/homelab/json');
  assert.equal(urls[1], 'http://localhost:8383/homelab/json?since=B');
  assert.equal(urls[2], 'http://localhost:8383/homelab/json?since=D'); // C was seen, just not posted
  assert.deepEqual(got, ['A', 'B', 'D']);
});

test('ntfy relay: a failing ntfy is retried, not fatal', async () => {
  let calls = 0;
  const { result: relay } = await quietly(async () => {
    const r = startNtfyRelay({
      url: 'http://localhost:8383',
      topic: 't',
      onNotice: () => {},
      fetchImpl: async () => {
        calls++;
        throw new TypeError('fetch failed');
      },
      backoffFirstMs: 5,
    });
    while (calls < 3) await new Promise((resolve) => setTimeout(resolve, 5));
    return r;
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

test('format: urgent facts first and plain, then her serious line; routine after', () => {
  const text = formatPost([update(1), backup, outage], { pick: first });
  const lines = text.split('\n');
  assert.equal(lines[0], '🚨 **Power outage**: On battery');
  assert.equal(lines[1], first(character.homelab.urgent));
  assert.ok(text.includes(first(character.homelab.update)));
  assert.ok(text.includes('- 📦 **app1** `1.1` is out'));
  assert.ok(text.includes(first(character.homelab.relay)));
  assert.ok(text.includes('- ✅ **Backup**: ok'));
  assert.ok(!text.includes('<@&'));
});

test('format: several updates get the plural line; a role is pinged only for urgent ones', () => {
  const routine = formatPost([update(1), update(2)], { pick: first, roleId: '42' });
  assert.ok(routine.startsWith(first(character.homelab.updates)));
  assert.ok(formatPost([outage], { pick: first, roleId: '42' }).startsWith('<@&42>\n🚨'));
});

test('format: text from ntfy cannot ping anyone or break the markdown', () => {
  const sneaky = ntfyNotice({ id: 's', event: 'message', message: '@everyone **bold** `x`' });
  assert.equal(sneaky.line, '@everyone \\*\\*bold\\*\\* \\`x\\`');
});

test('long posts are split for Discord, between lines where possible', () => {
  const chunks = splitForDiscord(
    Array.from({ length: 60 }, (_, i) => `line ${i} ${'x'.repeat(50)}`).join('\n')
  );
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 2000));
  assert.ok(chunks.every((chunk) => !chunk.startsWith('\n')));
  assert.ok(splitForDiscord('y'.repeat(4500)).every((chunk) => chunk.length <= 2000));
});

test('batching: routine notices within the window share one post; urgent goes at once', async () => {
  const sent = [];
  const batcher = createBatcher({ send: async (items) => sent.push(items), delayMs: 30 });
  await batcher.add(update(1));
  await batcher.add(backup);
  assert.equal(sent.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].length, 2);

  await batcher.add(update(2));
  await batcher.add(outage); // takes the waiting update with it
  assert.equal(sent.length, 2);
  assert.deepEqual(
    sent[1].map((item) => item.source),
    ['diun', 'ntfy']
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent.length, 2); // the window's timer had nothing left to send
});

function fakeClient(channel) {
  return { channels: { fetch: async () => channel } };
}

test('posting: Discord failing is logged, never thrown', async () => {
  const down = {
    channels: {
      fetch: async () => {
        throw new Error('Unknown Channel');
      },
    },
  };
  assert.equal((await quietly(() => postNotices(down, '1', [backup]))).result, false);

  const failing = {
    isTextBased: () => true,
    send: async () => {
      throw new Error('Missing Access');
    },
  };
  assert.equal(
    (await quietly(() => postNotices(fakeClient(failing), '1', [backup]))).result,
    false
  );
});

test('posting: no mentions except the urgent role', async () => {
  const sent = [];
  const channel = { isTextBased: () => true, send: async (message) => sent.push(message) };
  await quietly(() =>
    postNotices(fakeClient(channel), '1', [backup], { roleId: '42', pick: first })
  );
  await quietly(() =>
    postNotices(fakeClient(channel), '1', [outage], { roleId: '42', pick: first })
  );
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: [] });
  assert.deepEqual(sent[1].allowedMentions, { parse: [], roles: ['42'] });
  assert.ok(sent[1].content.startsWith('<@&42>'));
});

test('off unless set up; a missing channel or short token turns a part off', async () => {
  assert.equal(startHomelab({}, {}), null);
  assert.equal(
    (await quietly(() => startHomelab({}, { GHOST_NTFY_URL: 'http://x' }))).result,
    null
  );
  const { result: running } = await quietly(() =>
    startHomelab(fakeClient(null), {
      GHOST_UPDATES_CHANNEL_ID: '1',
      GHOST_WEBHOOK_PORT: '8787',
      GHOST_WEBHOOK_TOKEN: 'short',
      GHOST_NTFY_URL: 'http://x',
    })
  );
  assert.equal(running.parts.length, 0); // no server without a real token, no relay without a topic
});
