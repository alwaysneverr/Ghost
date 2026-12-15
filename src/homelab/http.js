// Calls to the homelab's services. A short timeout, and errors that never contain the URL,
// since some URLs carry a key.

export async function getJson(url, { method = 'GET', headers, body, timeoutMs = 8000 } = {}) {
  let response;
  try {
    response = await globalThis.fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      error.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000}s` : 'unreachable',
      { cause: error }
    );
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error('answered with something other than JSON');
  }
}
