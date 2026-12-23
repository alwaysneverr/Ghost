import { chatConfig } from '../config.js';
/**
 * How often one person can get a reply out of the model. One GPU serves everyone, and
 * without a limit one person (or a script) could keep it busy for the whole server.
 * RATE_LIMIT_PER_MINUTE sets it (default 8, about one every 7 seconds); 0 turns it off.
 * Canned replies, like her answer to a bare ping, don't count: they cost nothing.
 */

const WINDOW_MS = 60_000;
const recent = new Map(); // userId → when their last replies were allowed
const told = new Map(); // userId → when they were last told to slow down

const perMinute = () => chatConfig().ratePerMinute;

// Whether this person may have another reply now. Counts it if so.
export function allowReply(userId, now = Date.now()) {
  const limit = perMinute();
  if (!(limit > 0)) return true;
  const times = (recent.get(userId) ?? []).filter((time) => now - time < WINDOW_MS);
  if (times.length >= limit) {
    recent.set(userId, times);
    return false;
  }
  times.push(now);
  recent.set(userId, times);
  if (recent.size > 1000) forgetIdle(now);
  return true;
}

// Whether to tell them they're over the limit: once a minute, so spam isn't answered
// with more spam.
export function shouldTellToSlowDown(userId, now = Date.now()) {
  if (now - (told.get(userId) ?? -Infinity) < WINDOW_MS) return false;
  told.set(userId, now);
  return true;
}

function forgetIdle(now) {
  for (const [userId, times] of recent) {
    if (times.every((time) => now - time >= WINDOW_MS)) recent.delete(userId);
  }
  for (const [userId, time] of told) {
    if (now - time >= WINDOW_MS) told.delete(userId);
  }
}
