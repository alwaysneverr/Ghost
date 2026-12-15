/**
 * The one HTTP listener homelab services call: Node's own http server, a POST route per
 * service (/diun, /kuma, /wallos), and one bearer token for all of them. Never logs the
 * token or a body.
 *
 * A route handler gets the parsed JSON and returns true if it queued something, false if
 * there was nothing to post (204). If it throws, the caller gets a 500, so the failure shows
 * in that service's own log.
 */

import { createServer } from 'http';
import { createHash, timingSafeEqual } from 'crypto';

const MAX_BODY_BYTES = 32 * 1024;
export const MIN_TOKEN_LENGTH = 16;

// Compares hashes, so the comparison takes as long whatever was sent.
function sameSecret(given, expected) {
  const hash = (text) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

export function createWebhookServer({ token, routes, maxBytes = MAX_BODY_BYTES }) {
  const expected = `Bearer ${token}`;

  return createServer((req, res) => {
    const reply = (code, text) => {
      if (res.headersSent) return;
      res.writeHead(code, { 'content-type': 'text/plain' }).end(`${text}\n`);
    };
    const path = (req.url ?? '').split('?')[0];
    if (req.method !== 'POST' || !Object.hasOwn(routes, path)) {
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
      try {
        reply(...((await routes[path](body)) ? [202, 'queued'] : [204, 'nothing to post']));
      } catch (error) {
        console.error(`⚠️  Webhook ${path}: couldn't handle it: ${error.message}`);
        reply(500, 'could not post');
      }
    });
  });
}

// Listens, if the settings make sense. Returns the server, or null if it didn't start.
export function startWebhookServer({ port, host, token, routes }) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.warn("⚠️  Webhooks are off: GHOST_WEBHOOK_PORT isn't a port number.");
    return null;
  }
  if (!token || token.length < MIN_TOKEN_LENGTH) {
    console.warn(
      `⚠️  Webhooks are off: GHOST_WEBHOOK_TOKEN needs to be at least ${MIN_TOKEN_LENGTH} characters.`
    );
    return null;
  }
  const server = createWebhookServer({ token, routes });
  server.on('error', (error) => console.error(`⚠️  Webhooks stopped: ${error.message}`));
  server.listen(port, host, () =>
    console.log(`📦 Webhooks listening on ${host}:${port} (${Object.keys(routes).join(', ')})`)
  );
  return server;
}
