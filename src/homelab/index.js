/**
 * Ghost as the homelab's voice: starts whichever parts .env turns on, once the Discord
 * client is ready, and stops them on shutdown. Everything posts to GHOST_UPDATES_CHANNEL_ID.
 *
 * - Webhooks (GHOST_WEBHOOK_PORT): POST /diun, /kuma and /wallos.
 * - The release-notes check (GHOST_RELEASE_NOTES), added to Diun's notices as they go out.
 * - The ntfy relay (GHOST_NTFY_URL, GHOST_NTFY_TOPIC). Its "Backup ok"/"Backup failed"
 *   messages are also kept as the last backup result.
 * - Every day at GHOST_BRIEF_TIME: the daily brief, then Wallos reminders (if set up) for
 *   payments the brief didn't list.
 * - Every hour: free space on GHOST_DISK_PATHS, posting once when a disk runs low.
 * - /homelab quiet: Kuma's down/up posts muted for a while, then one post for whatever's
 *   still down.
 *
 * createHomelab() returns one running homelab, which keeps its own timers, batcher and state
 * store. The bot runs one: startHomelab(), setQuiet() and stopHomelab() act on it.
 */

import { homelabState } from './state.js';
import { createBatcher, postNotices, postText, updatesChannel } from './notify.js';
import { startWebhookServer } from './server.js';
import { startNtfyRelay } from './ntfy.js';
import { diunNotice, worthSaying, newestPerImage } from './diun.js';
import { runningContainer } from './docker.js';
import { createNotesChecker, withNotes } from './releaseNotes.js';
import { diskFree, freePct, gb } from './system.js';
import { lines } from './lines.js';
import { kumaAlert } from './kuma.js';
import {
  dueReminders,
  fetchSubscriptions,
  todayIn,
  upcomingReminders,
  wallosLine,
  wallosNotice,
  wallosWebhookPayload,
  reminderDay,
  reminderKey,
} from './wallos.js';
import { PAYMENT_DAYS, assembleBrief, gatherBrief, scheduleDaily, validTime } from './brief.js';
import { homelabConfig } from '../config.js';

// A ntfy message titled like the backup script's is also the last backup result.
export function backupResult(notice) {
  const match = /^backup\s+(ok|failed)/i.exec(notice.title ?? '');
  if (!match) return null;
  return { ok: match[1].toLowerCase() === 'ok', message: notice.message ?? '', time: notice.time };
}

// listedDays: the brief that just went out listed every payment this many days ahead, so their
// reminders count as sent.
export async function remindPayments(
  config,
  batcher,
  now = Date.now(),
  store = homelabState(),
  { listedDays = -1 } = {}
) {
  const subs = await fetchSubscriptions(config.wallos);
  const today = todayIn(config.brief.timeZone, now);
  const due = dueReminders(subs, {
    today,
    days: config.wallos.days,
    sent: store.load().wallosSent,
  });
  let queued = 0;
  for (const { sub, until, key } of due) {
    store.update((state) => {
      state.wallosSent[key] = now;
    }, now);
    if (until <= listedDays) continue;
    await batcher.add(wallosNotice(sub, until));
    queued++;
  }
  if (queued) console.log(`💳 ${queued} Wallos reminder(s) queued.`);
  return queued;
}

// The daily job: the brief, then reminders for payments it didn't list (all of them, if it's
// off, couldn't be posted or couldn't reach Wallos).
export async function dailyJob(config, { client, batcher, store = homelabState() }) {
  let listedDays = -1;
  if (validTime(config.brief.time)) {
    const parts = await gatherBrief(config, store.load());
    if (await postText(client, config.channelId, assembleBrief(parts), { what: 'brief' })) {
      console.log('☀️ Posted the daily brief.');
      if (parts.some((part) => part.name === 'payments' && part.text)) listedDays = PAYMENT_DAYS;
    }
  }
  if (config.wallos) {
    await remindPayments(config, batcher, undefined, store, { listedDays }).catch((error) =>
      console.error(`⚠️  Wallos reminders: ${error.message}`)
    );
  }
}

export async function briefText(config, now = Date.now(), store = homelabState()) {
  return assembleBrief(await gatherBrief(config, store.load(), { now }));
}

// /homelab test payments: whether Wallos answers, and the reminders coming up. Sends none.
export async function paymentsText(config, now = Date.now(), store = homelabState()) {
  if (!config.wallos) return lines.paymentsOff;
  let subs;
  try {
    subs = await fetchSubscriptions(config.wallos);
  } catch (error) {
    return `❌ Wallos (${error.message}): no payment reminders until that's fixed.`;
  }
  const next = upcomingReminders(subs, {
    today: todayIn(config.brief.timeZone, now),
    days: config.wallos.days,
    sent: store.load().wallosSent,
  }).slice(0, 5);
  const count = `✅ Wallos answered: ${subs.length} active subscription${subs.length === 1 ? '' : 's'}.`;
  if (!next.length) return `${count} No reminders coming up.`;
  return [
    `${count} Next reminders:`,
    ...next.map(
      ({ sub, until, on }) => `- ${on ?? 'At the next daily check'}: ${wallosLine(sub, until)}`
    ),
  ].join('\n');
}

// Posts once when a disk's free space drops below the threshold, and again only after it
// recovered 2 points above it and dropped again. Async statfs only: a disk may be spun down.
export async function checkDisks(config, batcher, read = diskFree, store = homelabState()) {
  const min = config.diskMinFreePct;
  for (const disk of await read(config.diskPaths)) {
    if (disk.error || !disk.total) continue;
    const pct = freePct(disk);
    const low = store.load().diskLow[disk.path];
    if (!low && pct < min) {
      store.update((state) => (state.diskLow[disk.path] = Date.now()));
      await batcher.add({
        source: 'disk',
        urgent: true,
        emoji: '💽',
        line: `**${disk.path}** is down to ${gb(disk.free)} free (${pct.toFixed(1)}%, under ${min}%)`,
      });
    } else if (low && pct >= min + 2) {
      store.update((state) => delete state.diskLow[disk.path]);
    }
  }
}

// Starts whichever parts the settings turn on. Returns the running homelab, or null when
// there's no channel to post to.
export function createHomelab(client, env = process.env, { store = homelabState() } = {}) {
  const config = homelabConfig(env);
  if (!config.channelId) {
    if (config.webhook || config.ntfy || config.wallos) {
      console.warn("⚠️  Homelab notices are off: GHOST_UPDATES_CHANNEL_ID isn't set.");
    }
    return null;
  }

  if (config.brief.badTimeZone) {
    console.warn(
      `⚠️  GHOST_BRIEF_TZ "${config.brief.badTimeZone}" isn't a time zone: using ${config.brief.timeZone}.`
    );
  }
  if (!config.brief.place && (env.GHOST_BRIEF_LAT || env.GHOST_BRIEF_LON)) {
    console.warn(
      '⚠️  The brief has no weather: GHOST_BRIEF_LAT and GHOST_BRIEF_LON must both be valid.'
    );
  }

  const post = (items) =>
    postNotices(client, config.channelId, items, { roleId: config.urgentRoleId });
  const checkNotes = config.releaseNotes ? createNotesChecker() : null;
  if (checkNotes && !config.docker) {
    console.warn(
      "⚠️  Release notes can't be checked: GHOST_RELEASE_NOTES needs GHOST_DOCKER_URL too."
    );
  }
  const shutdown = new AbortController();
  const sending = new Set(); // posts still waiting for GitHub, finished before she stops

  // With the release-notes check on, Diun's notices wait for GitHub. An urgent notice never
  // does: it goes first, with everything else, and the updates follow.
  async function send(items) {
    const newest = newestPerImage(items);
    const updates = checkNotes ? newest.filter((item) => item.source === 'diun') : [];
    if (!updates.length) return post(newest);
    let others = newest.filter((item) => item.source !== 'diun');
    if (others.some((item) => item.urgent)) {
      await post(others);
      others = [];
    }
    return post([
      ...(await withNotes(updates, checkNotes, { signal: shutdown.signal })),
      ...others,
    ]);
  }

  const batcher = createBatcher({
    send: (items) => {
      const sent = send(items).finally(() => sending.delete(sent));
      sending.add(sent);
      return sent;
    },
    delayMs: config.batchMs,
  });
  // Checked before saying yes to a webhook, so a wrong channel shows up in that service's log.
  const queue = async (notice) => {
    await updatesChannel(client, config.channelId);
    await batcher.add(notice);
    return true;
  };
  const stops = [];
  let quietTimer = null;
  let stopped = false;

  const quietNow = (now = Date.now()) => {
    const quiet = store.load().quiet;
    return quiet && now < quiet.until ? quiet : null;
  };

  // Ends a /homelab quiet window: one urgent post naming the monitors that went down or up
  // during it and are still down.
  async function endQuiet() {
    clearQuietTimer();
    const quiet = store.load().quiet;
    if (!quiet) return;
    const { kuma } = store.load();
    const down = (quiet.touched ?? []).filter((key) => kuma[key]?.status === 0);
    store.update((state) => (state.quiet = null));
    console.log(`🔕 Kuma mute over, ${down.length} monitor(s) still down.`);
    if (down.length && !stopped) {
      const names = down.map((key) => `**${kuma[key].name ?? key}**`).join(', ');
      await batcher.add({
        source: 'kuma',
        urgent: true,
        emoji: '🔴',
        line: lines.stillDown(names),
      });
    }
  }

  function clearQuietTimer() {
    clearTimeout(quietTimer);
    quietTimer = null;
  }

  function scheduleQuietEnd() {
    clearTimeout(quietTimer);
    const quiet = store.load().quiet;
    if (!quiet) return;
    quietTimer = setTimeout(
      () =>
        endQuiet().catch((error) => console.error(`⚠️  Ending the Kuma mute: ${error.message}`)),
      Math.max(0, quiet.until - Date.now())
    );
    quietTimer.unref?.();
  }

  // /homelab quiet <minutes>. 0 unmutes now. Returns { until } while muted, or
  // { ended: whether a mute was on }; null once this homelab is stopped.
  async function setQuiet(minutes, now = Date.now()) {
    if (stopped) return null; // as with nothing running: nothing to mute
    if (minutes <= 0) {
      const was = Boolean(quietNow(now));
      await endQuiet();
      return { ended: was };
    }
    const until = now + minutes * 60_000;
    store.update((state) => {
      state.quiet = {
        since: state.quiet?.since ?? now,
        until,
        touched: state.quiet?.touched ?? [],
      };
    });
    scheduleQuietEnd();
    console.log(`🔕 Kuma muted for ${minutes} min.`);
    return { until };
  }

  if (config.webhook) {
    const server = startWebhookServer({
      ...config.webhook,
      routes: {
        '/diun': async (body) => {
          const container = await runningContainer(config.docker, body?.metadata?.ctn_id);
          const notice = diunNotice(body, container);
          const known = {
            running: container?.tag,
            announced: notice && store.load().diunNewest[notice.repo],
          };
          if (!notice || !worthSaying(notice, known)) return false;
          const { line, repo, tag, created, status } = notice;
          const running = container?.tag ?? null;
          store.update((state) => {
            const update = { source: 'diun', line, repo, tag, created, status, running };
            state.diun.push({ ...update, time: Date.now() });
            if (repo) state.diunNewest[repo] = { tag, created };
          });
          return queue({ ...notice, running, sourceUrl: container?.source ?? null });
        },
        '/kuma': async (body) => {
          const { notice, key, record } = kumaAlert(body, store.load().kuma);
          if (key) store.update((state) => (state.kuma[key] = record));
          if (key && quietNow()) {
            // Muted (/homelab quiet): remembered, and checked when the window ends.
            store.update((state) => {
              if (!state.quiet.touched.includes(key)) state.quiet.touched.push(key);
            });
            return false;
          }
          return notice ? queue(notice) : false;
        },
        '/wallos': async (body) => {
          const today = todayIn(config.brief.timeZone);
          const payment = wallosWebhookPayload(body, today);
          if (!payment || payment.until < 0) return false;
          const days = config.wallos?.days ?? [7, 1];
          const key = reminderKey(payment.sub, reminderDay(payment.until, days) ?? payment.until);
          if (store.load().wallosSent[key]) return false; // the poller already said it
          store.update((state) => (state.wallosSent[key] = Date.now()));
          return queue(wallosNotice(payment.sub, payment.until));
        },
      },
    });
    if (server) stops.push(() => new Promise((resolve) => server.close(() => resolve())));
  }

  if (config.ntfy) {
    if (!config.ntfy.topic) {
      console.warn("⚠️  The ntfy relay is off: GHOST_NTFY_URL is set but GHOST_NTFY_TOPIC isn't.");
    } else {
      const relay = startNtfyRelay({
        ...config.ntfy,
        onNotice: (notice) => {
          const backup = backupResult(notice);
          if (backup) store.update((state) => (state.backup = backup));
          return batcher.add(notice);
        },
      });
      stops.push(() => relay.stop());
    }
  }

  const briefOn = config.brief.time !== 'off';
  if (briefOn && !validTime(config.brief.time)) {
    console.warn(
      `⚠️  The daily brief is off: GHOST_BRIEF_TIME "${config.brief.time}" isn't HH:MM.`
    );
  }
  const daily = () => dailyJob(config, { client, batcher, store });
  const at = validTime(config.brief.time) ? config.brief.time : '07:00';
  if (config.wallos || (briefOn && validTime(config.brief.time))) {
    stops.push(scheduleDaily(at, config.brief.timeZone, daily));
    console.log(`☀️ Daily homelab jobs at ${at} ${config.brief.timeZone}.`);
  }
  if (config.wallos) {
    remindPayments(config, batcher, undefined, store).catch((error) =>
      console.error(`⚠️  Wallos reminders: ${error.message}`)
    );
  }

  if (config.diskPaths.length) {
    const check = () =>
      checkDisks(config, batcher, undefined, store).catch((error) =>
        console.error(`⚠️  Disk check: ${error.message}`)
      );
    const hourly = setInterval(check, 3600_000);
    hourly.unref?.();
    check();
    stops.push(() => clearInterval(hourly));
  }

  // On shutdown: stop listening, then post whatever's waiting (a "shutting down" notice).
  async function stop() {
    stopped = true;
    clearQuietTimer();
    await Promise.all(stops.map((each) => each()));
    shutdown.abort(); // whatever still waits for GitHub is posted now, without its notes
    await batcher.flush();
    await Promise.all(sending);
  }

  const homelab = { batcher, stops, setQuiet, stop, clearQuietTimer };
  scheduleQuietEnd(); // a mute from before a restart ends when it was meant to
  return homelab;
}

// The bot's one homelab, started when the Discord client is ready.
let current = null;

export function startHomelab(client, env = process.env) {
  const homelab = createHomelab(client, env);
  if (!homelab) return null;
  current?.clearQuietTimer(); // one mute timer at a time, as before
  current = homelab;
  return homelab;
}

// /homelab quiet <minutes>; null if homelab notices aren't running at all.
export async function setQuiet(minutes, now = Date.now()) {
  if (!current) return null;
  return current.setQuiet(minutes, now);
}

export async function stopHomelab() {
  if (!current) return;
  const homelab = current;
  current = null;
  await homelab.stop();
}
