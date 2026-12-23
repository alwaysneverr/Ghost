// The machines themselves: free disk space on the server, waking the workstation with a
// Wake-on-LAN packet, and checking whether it's up. Node's own fs, dgram and net only.

import { statfs } from 'fs/promises';
import { createSocket } from 'dgram';
import { connect } from 'net';
import { OLLAMA_URL } from '../brain/ollama.js';

export async function diskFree(paths) {
  return Promise.all(
    paths.map(async (path) => {
      try {
        const stats = await statfs(path);
        return { path, free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
      } catch (error) {
        return { path, error: error.code ?? error.message };
      }
    })
  );
}

export const gb = (bytes) =>
  bytes >= 1e12 ? `${(bytes / 1e12).toFixed(2)} TB` : `${(bytes / 1e9).toFixed(1)} GB`;

export const freePct = (disk) => (disk.total ? (disk.free / disk.total) * 100 : 0);

export function formatDisk(disks, minFreePct = 10) {
  return disks
    .map((disk) => {
      if (disk.error) return `⚪ ${disk.path}: can't read it (${disk.error})`;
      const share = Math.round(freePct(disk));
      return `${freePct(disk) < minFreePct ? '⚠️' : '💽'} ${disk.path}: ${gb(disk.free)} free of ${gb(disk.total)} (${share}%)`;
    })
    .join('\n');
}

// 6 bytes of 0xFF, then the MAC 16 times: 102 bytes.
export function magicPacket(mac) {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error(`"${mac}" isn't a MAC address`);
  const address = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => address)]);
}

export function sendMagicPacket(mac, broadcast, port = 9) {
  const packet = magicPacket(mac);
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', (error) => {
      socket.close();
      reject(error);
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, port, broadcast, (error) => {
        socket.close();
        if (error) reject(error);
        else resolve();
      });
    });
  });
}

export function tcpReachable(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

export function ollamaAddress(url = OLLAMA_URL) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
  };
}

// The brain (Ollama on the workstation) answering, within 3 seconds.
export async function brainAwake() {
  try {
    const response = await globalThis.fetch(`${OLLAMA_URL}/api/version`, {
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

// After a wake-up: checks every few seconds until Ollama answers. Returns the seconds it
// took, or null if it never did.
export async function waitForBrain({
  timeoutMs = 180_000,
  everyMs = 5000,
  check = brainAwake,
} = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return Math.round((Date.now() - started) / 1000);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
  return null;
}
