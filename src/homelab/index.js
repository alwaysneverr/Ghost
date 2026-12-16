/**
 * Ghost as the homelab's voice: starts whichever parts .env turns on, once the Discord
 * client is ready, and stops them on shutdown. Everything posts to GHOST_UPDATES_CHANNEL_ID.
 *
 * - Webhooks (GHOST_WEBHOOK_PORT): POST /diun, /kuma and /wallos.
 * - The ntfy relay (GHOST_NTFY_URL, GHOST_NTFY_TOPIC). Its "Backup ok"/"Backup failed"
 *   messages are also kept as the last backup result.
 * - Every day at GHOST_BRIEF_TIME: Wallos reminders (if set up) and the daily brief.
 */

import { homelabConfig } from './config.js';
import { loadState, updateState } from './state.js';
import { createBatcher, postNotices, postText, updatesChannel } from './notify.js';
import { startWebhookServer } from './server.js';
import { startNtfyRelay } from './ntfy.js';
import { diunNotice, isNewer, newestPerImage } from './diun.js';
import { kumaAlert } from './kuma.js';
import {
  dueReminders,
  fetchSubscriptions,
  todayIn,
  wallosNotice,
  wallosWebhookPayload,
  reminderDay,
  reminderKey,
} from './wallos.js';
import { assembleBrief, gatherBrief, scheduleDaily, validTime } from './brief.js';

// A ntfy message titled like the backup script's is also the last backup result.
export function backupResult(notice) {
  const match = /^backup\s+(ok|failed)/i.exec(notice.title ?? '');
  if (!match) return null;
  return { ok: match[1].toLowerCase() === 'ok', message: notice.message ?? '', time: notice.time };
}

export async function remindPayments(config, batcher, now = Date.now()) {
  const subs = await fetchSubscriptions(config.wallos);
  const today = todayIn(config.brief.timeZone, now);
  const due = dueReminders(subs, { today, days: config.wallos.days, sent: loadState().wallosSent });
  for (const { sub, until, key } of due) {
    updateState((state) => {
      state.wallosSent[key] = now;
    }, now);
    await batcher.add(wallosNotice(sub, until));
  }
  if (due.length) console.log(`💳 ${due.length} Wallos reminder(s) queued.`);
  return due.length;
}

export async function briefText(config, now = Date.now()) {
  return assembleBrief(await gatherBrief(config, loadState(), { now }));
}

let running = null;

export function startHomelab(client, env = process.env) {
  const config = homelabConfig(env);
  if (!config.channelId) {
    if (config.webhook || config.ntfy || config.wallos) {
      console.warn("⚠️  Homelab notices are off: GHOST_UPDATES_CHANNEL_ID isn't set.");
    }
    return null;
  }

  const batcher = createBatcher({
    send: (items) =>
      postNotices(client, config.channelId, newestPerImage(items), { roleId: config.urgentRoleId }),
    delayMs: config.batchMs,
  });
  // Checked before saying yes to a webhook, so a wrong channel shows up in that service's log.
  const queue = async (notice) => {
    await updatesChannel(client, config.channelId);
    await batcher.add(notice);
    return true;
  };
  const stops = [];

  if (config.webhook) {
    const server = startWebhookServer({
      ...config.webhook,
      routes: {
        '/diun': async (body) => {
          const notice = diunNotice(body);
          if (!notice || !isNewer(notice, loadState().diunNewest[notice.repo])) return false;
          const { line, repo, tag, created } = notice;
          updateState((state) => {
            state.diun.push({ source: 'diun', line, repo, tag, created, time: Date.now() });
            if (repo) state.diunNewest[repo] = { tag, created };
          });
          return queue(notice);
        },
        '/kuma': async (body) => {
          const { notice, key, record } = kumaAlert(body, loadState().kuma);
          if (key) updateState((state) => (state.kuma[key] = record));
          return notice ? queue(notice) : false;
        },
        '/wallos': async (body) => {
          const today = todayIn(config.brief.timeZone);
          const payment = wallosWebhookPayload(body, today);
          if (!payment || payment.until < 0) return false;
          const days = config.wallos?.days ?? [7, 1];
          const key = reminderKey(payment.sub, reminderDay(payment.until, days) ?? payment.until);
          if (loadState().wallosSent[key]) return false; // the poller already said it
          updateState((state) => (state.wallosSent[key] = Date.now()));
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
          if (backup) updateState((state) => (state.backup = backup));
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
  const daily = async () => {
    if (config.wallos) {
      await remindPayments(config, batcher).catch((error) =>
        console.error(`⚠️  Wallos reminders: ${error.message}`)
      );
    }
    if (briefOn && validTime(config.brief.time)) {
      if (await postText(client, config.channelId, await briefText(config), { what: 'brief' })) {
        console.log('☀️ Posted the daily brief.');
      }
    }
  };
  const at = validTime(config.brief.time) ? config.brief.time : '07:00';
  if (config.wallos || (briefOn && validTime(config.brief.time))) {
    stops.push(scheduleDaily(at, config.brief.timeZone, daily));
    console.log(`☀️ Daily homelab jobs at ${at} ${config.brief.timeZone}.`);
  }
  if (config.wallos) {
    remindPayments(config, batcher).catch((error) =>
      console.error(`⚠️  Wallos reminders: ${error.message}`)
    );
  }

  running = { batcher, stops };
  return running;
}

// On shutdown: stop listening, then post whatever's waiting (a "shutting down" notice).
export async function stopHomelab() {
  if (!running) return;
  const { batcher, stops } = running;
  running = null;
  await Promise.all(stops.map((stop) => stop()));
  await batcher.flush();
}
