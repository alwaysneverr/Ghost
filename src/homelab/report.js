// The homelab part of /status, for the people who run her, and the same pieces on their own
// for /homelab. Each part is skipped if it isn't set up, and says so if it fails.

import { loadState } from './state.js';
import { kumaSummary, formatKuma } from './kuma.js';
import { diskFree, formatDisk, freePct, tcpReachable, ollamaAddress } from './system.js';
import { formatBackup } from './brief.js';
import { lines } from './lines.js';

// brainAwake: whether Ollama already answered, so the workstation needs no second check.
// Returns { text, ok }: ok is false when something needs looking at (a Kuma monitor down or
// Kuma unreadable, a disk low or unreadable, the last backup failed, stale or missing). A
// sleeping workstation isn't a problem.
export async function homelabReport(config, { brainAwake } = {}) {
  const parts = ['🏠 **Homelab**'];
  let ok = true;
  if (config.kuma) {
    try {
      const summary = await kumaSummary(config.kuma);
      if (summary.down.length) ok = false;
      parts.push(formatKuma(summary));
    } catch (error) {
      ok = false;
      parts.push(`🔴 Kuma: can't read the status page (${error.message})`);
    }
  }
  if (config.diskPaths.length) {
    const disks = await diskFree(config.diskPaths);
    if (disks.some((disk) => disk.error || freePct(disk) < config.diskMinFreePct)) ok = false;
    parts.push(formatDisk(disks, config.diskMinFreePct));
  }
  const { backup } = loadState();
  if (!backup || !backup.ok || Date.now() - backup.time > config.backupMaxAgeMs) ok = false;
  parts.push(
    formatBackup(backup, Date.now(), config.brief.timeZone, config.backupMaxAgeMs) ??
      `⚪ ${lines.noBackup}`
  );

  if (brainAwake) {
    parts.push('🖥️ Workstation: awake (Ollama is answering)');
  } else {
    const { host, port } = ollamaAddress();
    parts.push(
      (await tcpReachable(host, port))
        ? `🟡 Workstation: on, port ${port} open, but Ollama isn't answering`
        : config.workstation.mac
          ? '💤 Workstation: off or asleep. `/homelab wake` wakes it'
          : '💤 Workstation: off or asleep'
    );
  }
  return { text: parts.join('\n'), ok };
}
