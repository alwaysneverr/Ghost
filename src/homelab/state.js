/**
 * What she remembers about the homelab between restarts, in one small JSON file under
 * data/ (git-ignored): the last backup result, Diun updates from the last day, the newest
 * tag announced for each image, Wallos reminders already sent, each Kuma monitor's last
 * status, a Kuma mute (/homelab quiet) and which disks are low.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { storageConfig } from '../config.js';

const DAY_MS = 86_400_000;

let defaultStore = null;

function fresh(saved = {}) {
  return {
    // When she started keeping track, so "no backup seen yet" is only a problem after a
    // backup was due (GHOST_BACKUP_MAX_AGE_DAYS since then).
    since: Number.isFinite(saved.since) ? saved.since : Date.now(),
    backup: saved.backup ?? null,
    diun: Array.isArray(saved.diun) ? saved.diun : [],
    diunNewest: saved.diunNewest && typeof saved.diunNewest === 'object' ? saved.diunNewest : {},
    quiet: saved.quiet && typeof saved.quiet === 'object' ? saved.quiet : null,
    diskLow: saved.diskLow && typeof saved.diskLow === 'object' ? saved.diskLow : {},
    wallosSent: saved.wallosSent && typeof saved.wallosSent === 'object' ? saved.wallosSent : {},
    kuma: saved.kuma && typeof saved.kuma === 'object' ? saved.kuma : {},
  };
}

// One state file, kept in memory once read. `path` is asked each time, so the default
// store follows GHOST_HOMELAB_STATE_PATH as it is when the file is read or written.
export function createStateStore(path = () => storageConfig().homelabStatePath) {
  let state = null;

  function save(current) {
    try {
      mkdirSync(dirname(path()), { recursive: true });
      const temp = `${path()}.tmp`;
      writeFileSync(temp, JSON.stringify(current, null, 2));
      renameSync(temp, path());
    } catch (error) {
      console.warn(`⚠️  Couldn't save the homelab state: ${error.message}`);
    }
  }

  function load() {
    if (state) return state;
    let saved = {};
    try {
      if (existsSync(path())) saved = JSON.parse(readFileSync(path(), 'utf-8'));
    } catch (error) {
      console.warn(`⚠️  Homelab state unreadable, starting fresh: ${error.message}`);
    }
    state = fresh(saved);
    if (saved.since !== state.since) save(state); // the start of tracking is kept from now on
    return state;
  }

  // Changes the state and saves it. Saving can fail (a full disk); she carries on with
  // what's in memory, and tries again next time.
  function update(change, now = Date.now()) {
    const current = load();
    change(current);
    current.diun = current.diun.filter((entry) => now - entry.time < DAY_MS);
    for (const [key, sentAt] of Object.entries(current.wallosSent)) {
      if (now - sentAt > 60 * DAY_MS) delete current.wallosSent[key];
    }
    save(current);
    return current;
  }

  // Forget what's in memory, so the next load reads the file again.
  function forget() {
    state = null;
  }

  return { load, update, forget };
}

// The store the bot uses: data/homelab-state.json, or GHOST_HOMELAB_STATE_PATH.
export function homelabState() {
  defaultStore ??= createStateStore();
  return defaultStore;
}

export const loadState = () => homelabState().load();
export const updateState = (change, now) => homelabState().update(change, now);

// For tests: forget what's in memory, so the next load reads the file again.
export const forgetState = () => homelabState().forget();
