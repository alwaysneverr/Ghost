/**
 * The daily brief: weather and air for the day, then the homelab (last backup, anything
 * down in Kuma, disk space, new image versions, payments coming up). Each part is left out
 * if it isn't set up or doesn't answer, so one broken service never stops the rest.
 *
 * Weather is Open-Meteo, which needs no key: the forecast API for the day's high, low, rain
 * chance and weather, and the air-quality API for the US AQI.
 */

import { escapeMarkdown } from 'discord.js';
import { getJson } from './http.js';
import { lines } from './lines.js';
import { compareVersions, newestPerImage, worthSaying } from './diun.js';
import { runningTags } from './docker.js';
import { kumaSummary, formatKuma, howLong } from './kuma.js';
import { diskFree, formatDisk } from './system.js';
import { fetchSubscriptions, daysBetween, todayIn, wallosLine } from './wallos.js';
import { systemTimeZone } from '../config.js';

const pickAny = (list) => list[Math.floor(Math.random() * list.length)];

const WEATHER = {
  0: 'clear',
  1: 'mostly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'foggy',
  48: 'foggy',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  80: 'showers',
  81: 'showers',
  82: 'violent showers',
  95: 'thunderstorms',
  96: 'thunderstorms with hail',
  99: 'thunderstorms with hail',
};

// The US scale, since many air-quality apps show that one.
export function aqiWord(aqi) {
  if (aqi <= 50) return 'good';
  if (aqi <= 100) return 'moderate';
  if (aqi <= 150) return 'unhealthy for sensitive groups';
  if (aqi <= 200) return 'unhealthy';
  if (aqi <= 300) return 'very unhealthy';
  return 'hazardous';
}

const RAIN_WORTH_TIMING = 30; // %: below this, the likeliest hour says nothing useful

// The hour rain is likeliest, "15:00", from the hourly forecast (local times, one day), looking
// only at the hours that aren't over. The first one on a tie; null when rain is unlikely.
export function likeliestRain(hourly, timeZone, now = Date.now()) {
  const hourNow = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now)
  );
  let best = null;
  (hourly?.time ?? []).forEach((time, i) => {
    const at = String(time).slice(11, 16);
    const chance = hourly.precipitation_probability?.[i];
    if (!Number.isFinite(chance) || chance < RAIN_WORTH_TIMING) return;
    if (Number(at.slice(0, 2)) < hourNow) return;
    if (!best || chance > best.chance) best = { at, chance };
  });
  return best?.at ?? null;
}

export async function weather({ place: { lat, lon }, timeZone }, now = Date.now()) {
  const where = `latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(timeZone)}`;
  const [forecast, air] = await Promise.all([
    getJson(
      `https://api.open-meteo.com/v1/forecast?${where}&forecast_days=1&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&hourly=precipitation_probability`
    ),
    getJson(`https://air-quality-api.open-meteo.com/v1/air-quality?${where}&current=us_aqi`).catch(
      () => null
    ),
  ]);
  const day = forecast.daily ?? {};
  return {
    high: day.temperature_2m_max?.[0],
    low: day.temperature_2m_min?.[0],
    rain: day.precipitation_probability_max?.[0],
    rainAt: likeliestRain(forecast.hourly, timeZone, now),
    code: day.weather_code?.[0],
    aqi: air?.current?.us_aqi ?? null,
  };
}

export function formatWeather(w) {
  if (!Number.isFinite(w.high)) throw new Error('no forecast for today');
  const sky = WEATHER[w.code] ? `, ${WEATHER[w.code]}` : '';
  const rainAt = w.rainAt ? `, likeliest around ${w.rainAt}` : '';
  const rain = Number.isFinite(w.rain) ? `, ${w.rain}% chance of rain${rainAt}` : '';
  const air = Number.isFinite(w.aqi)
    ? `\n🌫️ Air: US AQI ${Math.round(w.aqi)}, ${aqiWord(w.aqi)}`
    : '';
  return `🌤️ Today: ${Math.round(w.high)}° / ${Math.round(w.low)}°${sky}${rain}${air}`;
}

// The last backup result. Backups run weekly, so one older than maxAgeMs (8 days) means the
// timer or its ntfy message broke, and she says so on a line of its own.
export function formatBackup(
  backup,
  now = Date.now(),
  timeZone = systemTimeZone(),
  maxAgeMs = 8 * 86_400_000
) {
  if (!backup) return null;
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(backup.time);
  const age = now - backup.time;
  const stale =
    age > maxAgeMs
      ? `\n⚠️ No backup report for ${howLong(age)}. The backup timer or its ntfy message may be broken.`
      : '';
  const detail = backup.message ? `: ${escapeMarkdown(backup.message).slice(0, 200)}` : '';
  return `${backup.ok ? '✅' : '❌'} Last backup ${backup.ok ? 'ok' : 'FAILED'}, ${when}${detail}${stale}`;
}

// The backup line, and whether it's a problem. No report yet is only a problem once a backup
// was due: maxAgeMs after she started keeping track. Null without the ntfy relay: reports only
// come that way, so there's nothing to expect.
export function backupStatus(config, state, now = Date.now()) {
  if (!config.ntfy?.topic) return null;
  const { backup, since } = state;
  if (!backup) {
    const tracking = now - (since ?? now);
    return tracking > config.backupMaxAgeMs
      ? {
          line: `⚠️ No backup has reported in for ${howLong(tracking)}. The backup timer or its ntfy message may be broken.`,
          ok: false,
        }
      : { line: `⚪ ${lines.noBackup}`, ok: true };
  }
  const ok = backup.ok && now - backup.time <= config.backupMaxAgeMs;
  return {
    line: formatBackup(backup, now, config.brief.timeZone, config.backupMaxAgeMs),
    ok,
  };
}

const TEST_IMAGE = 'diun/testnotif'; // what `diun notif test` sends

// One line per image, the same rules as the posts: its newest tag, nothing that isn't newer
// than the running one, no test notifications. "ntfy v2.28.0 → v2.38.4", or just the new tag
// when the running one isn't known. At most `max` images, then "…and N more".
// tagsNow (runningTags in docker.js) is what runs now: it replaces the tag that ran when the
// notice came, so an update that's already in is left out. With several containers of an image,
// the oldest counts.
export function formatUpdates(diun, { max = 15, tagsNow = null } = {}) {
  const known = diun.filter((update) => update.repo && update.tag && update.repo !== TEST_IMAGE);
  const runningNow = ({ repo, running }) =>
    tagsNow?.get(repo)?.reduce((a, b) => (compareVersions(b, a) < 0 ? b : a)) ?? running;
  const newest = newestPerImage(known.map((update) => ({ ...update, source: 'diun' })))
    .map((update) => ({ ...update, running: runningNow(update) }))
    .filter((update) => worthSaying(update, { running: update.running }));
  if (!newest.length) return null;
  const rows = newest.map((update) => {
    const name = escapeMarkdown(update.repo.split('/').pop());
    const tag = escapeMarkdown(update.tag);
    return update.running && update.running !== update.tag
      ? `- **${name}** ${escapeMarkdown(update.running)} → ${tag}`
      : `- **${name}** ${tag}`;
  });
  const more = rows.length > max ? [`…and ${rows.length - max} more`] : [];
  return ['📦 New versions in the last day:', ...rows.slice(0, max), ...more].join('\n');
}

export const PAYMENT_DAYS = 7; // how far ahead the brief lists payments

// Payments in the next `withinDays`, after any whose date has passed and that Wallos still
// hasn't renewed.
export function formatPayments(subs, today, withinDays = PAYMENT_DAYS) {
  const soon = subs
    .map((sub) => ({ sub, until: daysBetween(today, sub.date) }))
    .filter(({ until }) => until <= withinDays)
    .sort((a, b) => a.until - b.until);
  if (!soon.length) return '💳 No payments in the next week';
  return [
    '💳 Payments this week:',
    ...soon.map(({ sub, until }) => `- ${wallosLine(sub, until)}`),
  ].join('\n');
}

// Runs each part, skipping any that aren't set up (null) or fail.
export async function gatherBrief(config, state, { now = Date.now() } = {}) {
  const { timeZone } = config.brief;
  const today = todayIn(timeZone, now);
  const parts = [
    [
      'weather',
      config.brief.place && (async () => formatWeather(await weather(config.brief, now))),
    ],
    [
      'backup',
      () => {
        // Nothing seen yet, and none due: left out rather than a daily "no backup" line.
        const backup = backupStatus(config, state, now);
        return backup && (state.backup || !backup.ok) ? backup.line : null;
      },
    ],
    ['kuma', config.kuma && (async () => formatKuma(await kumaSummary(config.kuma)))],
    [
      'disk',
      config.diskPaths.length &&
        (async () => formatDisk(await diskFree(config.diskPaths), config.diskMinFreePct)),
    ],
    [
      'updates',
      state.diun.length &&
        (async () => formatUpdates(state.diun, { tagsNow: await runningTags(config.docker) })),
    ],
    [
      'payments',
      config.wallos && (async () => formatPayments(await fetchSubscriptions(config.wallos), today)),
    ],
  ];
  return Promise.all(
    parts.map(async ([name, read]) => {
      if (!read) return { name, text: null };
      try {
        return { name, text: (await read()) || null };
      } catch (error) {
        console.warn(`⚠️  Daily brief: left out ${name} (${error.message})`);
        return { name, text: null, error: error.message };
      }
    })
  );
}

export function assembleBrief(parts, { pick = pickAny } = {}) {
  const texts = parts.map((part) => part.text).filter(Boolean);
  if (!texts.length) return lines.briefEmpty;
  return [pick(lines.briefGreeting), ...texts].join('\n\n');
}

// How long until the next HH:MM in a time zone.
export function msUntil(time, timeZone, now = Date.now()) {
  const [hours, minutes] = time.split(':').map(Number);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value])
  );
  const nowSeconds = Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second);
  let wait = hours * 3600 + minutes * 60 - nowSeconds;
  if (wait <= 0) wait += 86_400;
  return wait * 1000 - (now % 1000);
}

export const validTime = (time) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(time));

// Runs job every day at time, in timeZone. Returns a function that stops it.
export function scheduleDaily(time, timeZone, job) {
  let timer = null;
  const next = () => {
    timer = setTimeout(
      async () => {
        try {
          await job();
        } catch (error) {
          console.error(`⚠️  Daily job failed: ${error.message}`);
        }
        next();
      },
      msUntil(time, timeZone)
    );
  };
  next();
  return () => clearTimeout(timer);
}
