/**
 * Wallos payment reminders. She asks Wallos's API once a day (and at startup),
 * so its own notifications aren't needed, and reminds GHOST_WALLOS_DAYS before each payment (7 and 1
 * by default). Reminders already sent are kept in the homelab state, so a restart or a
 * Wallos webhook (POST /wallos) never repeats one.
 *
 * API (Wallos's api/ folder): POST api/subscriptions/get_subscriptions.php and
 * api/currencies/get_currencies.php, with api_key in the form body so it isn't in a URL.
 */

import { escapeMarkdown } from 'discord.js';
import { getJson } from './http.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Today's date where the brief is, as YYYY-MM-DD.
export function todayIn(timeZone, now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export async function fetchSubscriptions({ url, apiKey }) {
  const form = { method: 'POST', body: new URLSearchParams({ api_key: apiKey }) };
  const [subs, currencies] = await Promise.all([
    getJson(`${url}/api/subscriptions/get_subscriptions.php`, {
      ...form,
      body: new URLSearchParams({ api_key: apiKey, state: '0' }),
    }),
    getJson(`${url}/api/currencies/get_currencies.php`, form).catch(() => null),
  ]);
  if (!subs?.success) throw new Error(`Wallos said: ${subs?.title ?? 'no'}`);
  const byId = new Map(
    (currencies?.success ? currencies.currencies : []).map((c) => [String(c.id), c])
  );
  return (subs.subscriptions ?? [])
    .filter((sub) => !Number(sub.inactive))
    .map((sub) => ({
      name: String(sub.name ?? 'something'),
      price: Number(sub.price),
      currency: byId.get(String(sub.currency_id))?.code ?? '',
      date: String(sub.next_payment ?? ''),
    }));
}

export function money(price, currency) {
  if (!Number.isFinite(price)) return '';
  if (/^[A-Z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(price);
    } catch {
      // an unknown code: fall through
    }
  }
  return `${price}${currency ? ` ${currency}` : ''}`;
}

// The reminder for a payment `until` days away: the smallest reminder day it's within.
// Being late (the bot was off on day 7) sends one reminder, not a backlog.
function reminderDay(until, days) {
  const within = days.filter((day) => until <= day);
  return within.length ? Math.min(...within) : null;
}

export const reminderKey = (sub, day) => `${sub.name.toLowerCase()}|${sub.date}|${day}`;

// Payments due a reminder today that haven't had it.
export function dueReminders(subs, { today, days, sent }) {
  const due = [];
  for (const sub of subs) {
    if (!DATE.test(sub.date)) continue;
    const until = daysBetween(today, sub.date);
    if (until < 0) continue;
    const day = reminderDay(until, days);
    if (day === null || sent[reminderKey(sub, day)]) continue;
    due.push({ sub, until, key: reminderKey(sub, day) });
  }
  return due;
}

// The next reminder for each payment that still has one coming, soonest first: { sub, until, on },
// on being its date, or null when it goes out at the next daily check.
export function upcomingReminders(subs, { today, days, sent }) {
  const due = new Set(dueReminders(subs, { today, days, sent }).map(({ sub }) => sub));
  const next = [];
  for (const sub of subs) {
    if (!DATE.test(sub.date)) continue;
    const until = daysBetween(today, sub.date);
    const later = days.filter((day) => day < until);
    if (due.has(sub)) next.push({ sub, until, on: null });
    else if (later.length) {
      const day = Math.max(...later);
      const on = new Date(Date.parse(`${sub.date}T00:00:00Z`) - day * 86_400_000);
      next.push({ sub, until, on: on.toISOString().slice(0, 10) });
    }
  }
  return next.sort((a, b) => (a.on ?? '').localeCompare(b.on ?? '') || a.until - b.until);
}

export function wallosLine(sub, until) {
  const when =
    until < 0
      ? `overdue by ${-until} day${until === -1 ? '' : 's'}`
      : until === 0
        ? 'today'
        : until === 1
          ? 'tomorrow'
          : `in ${until} days`;
  const price = money(sub.price, sub.currency);
  return `**${escapeMarkdown(sub.name)}**${price ? `: ${price}` : ''} on ${sub.date} (${when})`;
}

export const wallosNotice = (sub, until) => ({
  source: 'wallos',
  urgent: false,
  emoji: '💳',
  line: wallosLine(sub, until),
});

// Wallos's own webhook, if it's set up. Its payload is whatever its template says;
// HOSTING.md gives one with these names. Returns { sub, until } or null.
export function wallosWebhookPayload(body, today) {
  if (!body || typeof body !== 'object') return null;
  const name = body.name ?? body.subscription_name;
  const date = body.date ?? body.subscription_date;
  if (!name || !DATE.test(String(date ?? ''))) return null;
  const sub = {
    name: String(name),
    price: Number(body.price ?? body.subscription_price),
    currency: String(body.currency ?? body.subscription_currency ?? ''),
    date: String(date),
  };
  return { sub, until: daysBetween(today, sub.date) };
}

export { reminderDay };
