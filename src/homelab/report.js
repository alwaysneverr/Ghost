// The homelab part of /status, for the people who run her. Each part is skipped if it isn't
// set up, and says so if it fails.

import { loadState } from './state.js';
import { kumaSummary, formatKuma } from './kuma.js';
import { diskFree, formatDisk, freePct, tcpReachable, ollamaAddress } from './system.js';
import { backupStatus } from './brief.js';

// brainAwake: whether Ollama already answered, so its machine needs no second check.
// Returns { kuma, disks, backup, workstation, ok }: lines of text (kuma, disks and backup null when
// not set up), and ok false when something needs looking at (a Kuma monitor down or Kuma
// unreadable, a disk low or unreadable, the backup failed or overdue). The machine
// Ollama runs on (workstation) being asleep isn't a problem.
export async function homelabReport(config, { brainAwake } = {}) {
  const report = { kuma: null, disks: null, backup: null, workstation: null, ok: true };
  if (config.kuma) {
    try {
      const summary = await kumaSummary(config.kuma);
      if (summary.down.length) report.ok = false;
      report.kuma = formatKuma(summary);
    } catch (error) {
      report.ok = false;
      report.kuma = `🔴 Kuma: can't read the status page (${error.message})`;
    }
  }
  if (config.diskPaths.length) {
    const disks = await diskFree(config.diskPaths);
    if (disks.some((disk) => disk.error || freePct(disk) < config.diskMinFreePct)) {
      report.ok = false;
    }
    report.disks = formatDisk(disks, config.diskMinFreePct);
  }
  const backup = backupStatus(config, loadState());
  report.backup = backup?.line ?? null;
  if (backup && !backup.ok) report.ok = false;

  if (brainAwake) {
    report.workstation = '🖥️ Ollama machine: awake (Ollama is answering)';
  } else {
    const { host, port } = ollamaAddress();
    report.workstation = (await tcpReachable(host, port))
      ? `🟡 Ollama machine: on, port ${port} open, but Ollama isn't answering`
      : config.workstation.mac
        ? "💤 Ollama machine: off or asleep, or Ollama isn't running. `/homelab wake` wakes it"
        : "💤 Ollama machine: off or asleep, or Ollama isn't running";
  }
  return report;
}
