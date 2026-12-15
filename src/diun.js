/**
 * Diun's webhook: Diun (the Docker image update notifier) POSTs here when one of the
 * homelab's images has a new version. Node's own http server, one route, a bearer token.
 *
 * Diun's payload (https://crazymax.dev/diun/notif/webhook/) has status, image, hub_link,
 * created, platform and metadata.ctn_names, among others. Any of them may be missing.
 */

import { createServer } from 'http';
import { createHash, timingSafeEqual } from 'crypto';
import { escapeMarkdown } from 'discord.js';

const MAX_BODY_BYTES = 32 * 1024;

// "docker.io/library/nginx:1.27" → { repo: "nginx", tag: "1.27" }
export function splitImage(image) {
  const name = String(image)
    .replace(/^docker\.io\//, '')
    .replace(/^library\//, '')
    .replace(/@sha256:[0-9a-f]+$/, '');
  const colon = name.lastIndexOf(':');
  return colon > name.lastIndexOf('/')
    ? { repo: name.slice(0, colon), tag: name.slice(colon + 1) }
    : { repo: name, tag: null };
}

// The notice for one Diun call, or null for statuses that aren't news (unchange, skip).
export function diunNotice(body) {
  if (!body || typeof body !== 'object') return null;
  const status = body.status ?? 'new';
  if (status !== 'new' && status !== 'update') return null;

  const { repo, tag } = body.image ? splitImage(body.image) : { repo: 'an image', tag: null };
  const names = typeof body.metadata?.ctn_names === 'string' ? body.metadata.ctn_names : '';
  const created = Date.parse(body.created);
  const link = /^https?:\/\//.test(body.hub_link ?? '') ? body.hub_link : null;

  let line = `**${escapeMarkdown(repo)}**`;
  if (tag) line += ` \`${tag.replace(/`/g, '')}\``;
  line += status === 'new' ? ' is out' : ' was rebuilt';
  const details = [
    names && `for ${escapeMarkdown(names)}`,
    !Number.isNaN(created) && `built ${new Date(created).toISOString().slice(0, 10)}`,
  ].filter(Boolean);
  if (details.length) line += ` (${details.join(', ')})`;
  if (link) line += ` · [details](<${link}>)`;

  return { source: 'diun', urgent: false, emoji: '📦', line };
}

// Compares hashes, so the comparison takes as long whatever was sent.
function sameSecret(given, expected) {
  const hash = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

// The server, not yet listening. onNotice(notice) queues it; if it throws, Diun gets a 500.
export function createDiunServer({ token, onNotice, maxBytes = MAX_BODY_BYTES }) {
  const expected = `Bearer ${token}`;

  return createServer((req, res) => {
    const reply = (code, text) => {
      if (res.headersSent) return;
      res.writeHead(code, { 'content-type': 'text/plain' }).end(`${text}\n`);
    };
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || path !== '/diun') {
      req.resume();
      return reply(404, 'not found');
    }
    if (!sameSecret(req.headers.authorization ?? '', expected)) {
      req.resume();
      return reply(401, 'unauthorized');
    }
    if (Number(req.headers['content-length']) > maxBytes) {
      req.resume();
      return reply(413, 'too large');
    }

    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
    });
    req.on('error', () => reply(400, 'bad request'));
    req.on('end', async () => {
      if (size > maxBytes) return reply(413, 'too large');
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(400, 'not JSON');
      }
      const notice = diunNotice(body);
      if (!notice) return reply(204, 'nothing to post');
      try {
        await onNotice(notice);
        reply(202, 'queued');
      } catch (error) {
        console.error(`⚠️  Diun webhook: couldn't queue the notice: ${error.message}`);
        reply(500, 'could not post');
      }
    });
  });
}

// Listens, if the settings make sense. Returns the server, or null if it didn't start.
export function startDiunWebhook({ port, host, token, onNotice }) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.warn(`⚠️  Diun webhook is off: GHOST_WEBHOOK_PORT isn't a port number.`);
    return null;
  }
  if (!token || token.length < 16) {
    console.warn(
      '⚠️  Diun webhook is off: GHOST_WEBHOOK_TOKEN needs to be at least 16 characters.'
    );
    return null;
  }
  const server = createDiunServer({ token, onNotice });
  server.on('error', (error) => console.error(`⚠️  Diun webhook stopped: ${error.message}`));
  server.listen(port, host, () => console.log(`📦 Diun webhook listening on ${host}:${port}/diun`));
  return server;
}
