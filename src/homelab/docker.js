/**
 * Asking Docker about the container a Diun notice is for: the tag it runs, and its image's
 * org.opencontainers.image.source label. Off unless GHOST_DOCKER_URL is set, either to the
 * socket ("/var/run/docker.sock", which needs her user in the docker group: root, in all
 * but name) or to a read-only socket proxy ("http://127.0.0.1:2375"). For the daily brief she
 * also asks which tags run now, to leave out updates that are already in. Only ever GETs
 * /containers/<id>/json and /containers/json. Failing is fine: she goes by what she knew.
 */

import { request } from 'http';
import { splitImage } from './diun.js';

export function dockerGet(base, path, timeoutMs = 3000) {
  const socket = base.startsWith('/') || base.startsWith('unix:');
  const target = socket
    ? { socketPath: base.replace(/^unix:(\/\/)?/, ''), path }
    : (() => {
        const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
        return { host: url.hostname, port: url.port || 80, path: url.pathname };
      })();
  return new Promise((resolve, reject) => {
    const req = request({ ...target, method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`Docker answered ${res.statusCode}`));
        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error('Docker answered with something other than JSON'));
        }
      });
    });
    req.on('timeout', () =>
      req.destroy(new Error(`no answer from Docker in ${timeoutMs / 1000}s`))
    );
    req.on('error', reject);
    req.end();
  });
}

let warned = false;

// { tag, source } for a container, or null if Docker isn't set up or can't say.
export async function runningContainer(base, containerId) {
  if (!base || !/^[0-9a-f]{12,64}$/i.test(String(containerId ?? ''))) return null;
  try {
    const info = await dockerGet(base, `/containers/${containerId}/json`);
    warned = false;
    const image = info?.Config?.Image ?? '';
    const source = info?.Config?.Labels?.['org.opencontainers.image.source'] ?? null;
    return { tag: image.startsWith('sha256:') ? null : splitImage(image).tag, source };
  } catch (error) {
    if (!warned) console.warn(`⚠️  Couldn't ask Docker about a container: ${error.message}`);
    warned = true; // once until it works again, not once per tag of a catch-up
    return null;
  }
}

// The tags each image's containers run right now, repo → [tags], from Docker's list of running
// containers; null if Docker isn't set up or can't say. An image whose tag has since moved to a
// newer build is listed by its id alone, which says nothing about its tag: left out.
export async function runningTags(base) {
  if (!base) return null;
  try {
    const tags = new Map();
    for (const container of await dockerGet(base, '/containers/json')) {
      const image = String(container?.Image ?? '');
      if (!image || image.startsWith('sha256:')) continue;
      const { repo, tag } = splitImage(image);
      if (tag) tags.set(repo, [...(tags.get(repo) ?? []), tag]);
    }
    return tags;
  } catch (error) {
    console.warn(`⚠️  Couldn't ask Docker what's running: ${error.message}`);
    return null;
  }
}
