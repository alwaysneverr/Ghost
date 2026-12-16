// The homelab part of /status, for the people who run her, and the same pieces on their own
// for /homelab. Each part is skipped if it isn't set up, and says so if it fails.

import { loadState } from './state.js';
import { kumaSummary, formatKuma } from './kuma.js';
import { diskFree, formatDisk, tcpReachable, ollamaAddress } from './system.js';
import { formatBackup } from './brief.js';
import { lines } from './lines.js';

// brainAwake: whether Ollama already answered, so the workstation needs no second check.
export async function homelabReport(config, { brainAwake } = {}) {
  const parts = ['🏠 **Homelab**'];
  if (config.kuma) {
    try {
      parts.push(formatKuma(await kumaSummary(config.kuma)));
    } catch (error) {
      parts.push(`🔴 Kuma: can't read the status page (${error.message})`);
    }
  }
  if (config.diskPaths.length)
    parts.push(formatDisk(await diskFree(config.diskPaths), config.diskMinFreePct));
  parts.push(
    formatBackup(loadState().backup, Date.now(), config.brief.timeZone, config.backupMaxAgeMs) ??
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
  return parts.join('\n');
}
