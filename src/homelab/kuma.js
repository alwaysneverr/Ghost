/**
 * Uptime Kuma: alerts from its Webhook notification (POST /kuma), and a summary from a
 * status page's public JSON (GET /api/status-page/<slug> and /api/status-page/heartbeat/<slug>).
 *
 * Webhook body: { heartbeat, monitor, msg }. heartbeat.status is 0 down, 1 up, 2 pending,
 * 3 maintenance; heartbeat.time is UTC, "YYYY-MM-DD HH:mm:ss.SSS". A test notification
 * may have no heartbeat or monitor, only msg.
 */

import { escapeMarkdown } from 'discord.js';
import { getJson } from './http.js';

const DOWN = 0;
const UP = 1;
const MAINTENANCE = 3;

function kumaTime(time, now) {
  if (!time) return now;
  const parsed = Date.parse(
    /[zZ]|[+-]\d\d:?\d\d$/.test(time) ? time : `${String(time).replace(' ', 'T')}Z`
  );
  return Number.isNaN(parsed) ? now : parsed;
}

export function howLong(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

// What one webhook call means. previous is the state's last status per monitor. Returns
// { notice, key, record }: notice to post (or null), and what to remember for the monitor.
export function kumaAlert(body, previous = {}, now = Date.now()) {
  if (!body || typeof body !== 'object') return { notice: null };
  const { heartbeat, monitor } = body;
  if (!heartbeat || !monitor) {
    return body.msg
      ? {
          notice: {
            source: 'kuma',
            urgent: false,
            emoji: '🧪',
            line: escapeMarkdown(String(body.msg)),
          },
        }
      : { notice: null };
  }

  const status = Number(heartbeat.status);
  const name = escapeMarkdown(String(monitor.name ?? `monitor ${monitor.id ?? '?'}`));
  const key = String(monitor.id ?? monitor.name);
  const at = kumaTime(heartbeat.time, now);
  const message = heartbeat.msg ? escapeMarkdown(String(heartbeat.msg)).slice(0, 300) : '';
  const record = { name: monitor.name ?? null, status, since: at };
  const before = previous[key];

  if (status === DOWN) {
    return {
      key,
      record: before?.status === DOWN ? before : record, // still down: keep when it started
      notice: {
        source: 'kuma',
        urgent: true,
        emoji: '🔴',
        line: `**${name}** is down${message ? `: ${message}` : ''}`,
      },
    };
  }
  if (status === UP) {
    const downFor = before?.status === DOWN ? ` (down for ${howLong(at - before.since)})` : '';
    return {
      key,
      record,
      notice: {
        source: 'kuma',
        urgent: false,
        emoji: '🟢',
        line: `**${name}** is back up${downFor}`,
      },
    };
  }
  if (status === MAINTENANCE) {
    return {
      key,
      record,
      notice: { source: 'kuma', urgent: false, emoji: '🔧', line: `**${name}** is in maintenance` },
    };
  }
  return { key, record, notice: null }; // pending: not news yet
}

// Up/down counts from a status page, and the names of anything down. sleepers are the names
// (lowercase) of monitors whose machine sleeps on purpose: when down, they count as asleep.
export async function kumaSummary({ url, slug, sleepers = [] }) {
  const page = encodeURIComponent(slug);
  const [config, beats] = await Promise.all([
    getJson(`${url}/api/status-page/${page}`),
    getJson(`${url}/api/status-page/heartbeat/${page}`),
  ]);
  const monitors = (config.publicGroupList ?? []).flatMap((group) => group.monitorList ?? []);
  const summary = {
    total: monitors.length,
    up: 0,
    down: [],
    asleep: [],
    maintenance: 0,
    unknown: 0,
  };
  for (const monitor of monitors) {
    const list = beats.heartbeatList?.[monitor.id] ?? [];
    const last = Array.isArray(list) ? list.at(-1) : list; // oldest first
    const status = last ? Number(last.status) : null;
    if (status === UP) summary.up++;
    else if (status === DOWN) {
      const name = String(monitor.name ?? `monitor ${monitor.id}`);
      const sleeps = sleepers.includes(name.trim().toLowerCase());
      (sleeps ? summary.asleep : summary.down).push(name);
    } else if (status === MAINTENANCE) summary.maintenance++;
    else summary.unknown++;
  }
  return summary;
}

export function formatKuma(summary) {
  if (!summary.total) return '⚪ Kuma: the status page has no monitors on it';
  const extra = [
    summary.maintenance && `${summary.maintenance} in maintenance`,
    summary.unknown && `${summary.unknown} not checked yet`,
  ].filter(Boolean);
  const tail = extra.length ? `, ${extra.join(', ')}` : '';
  const named = (label, names) =>
    names.length ? `. ${label}: ${names.map((name) => escapeMarkdown(name)).join(', ')}` : '';
  const names = named('Down', summary.down) + named('Asleep', summary.asleep);
  return `${summary.down.length ? '🔴' : '🟢'} Kuma: ${summary.up}/${summary.total} up${names}${tail}`;
}
