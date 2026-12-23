import { quietly, TEST_DIR } from './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { createHomelab } from '../src/homelab/index.js';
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
