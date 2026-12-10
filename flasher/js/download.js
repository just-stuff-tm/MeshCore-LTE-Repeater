// Download a firmware file and refuse it unless size and sha256 match the index.

import { sha256Hex } from './sha256.js';

export function concatChunks(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/**
 * Check an already-downloaded body against an index file entry.
 * Returns {ok, size, sha256, error}. sha256 is null when the size already failed
 * and we still computed it — the hash is always computed so the UI can show it.
 */
export async function verifyBytes(data, expected) {
  const name = (expected && (expected.name || expected.role)) || 'file';
  const size = data.byteLength;
  const sha256 = await sha256Hex(data);
  if (expected && expected.size != null && size !== expected.size) {
    return {
      ok: false,
      size,
      sha256,
      error: `Size mismatch for ${name}: got ${size} bytes, index says ${expected.size}. Refusing to continue.`,
    };
  }
  const want = String((expected && expected.sha256) || '').toLowerCase();
  if (sha256 !== want) {
    return {
      ok: false,
      size,
      sha256,
      error: `SHA-256 mismatch for ${name}: got ${sha256}, index says ${want}. Refusing to continue.`,
    };
  }
  return { ok: true, size, sha256, error: null };
}

async function readBody(response, onProgress, signal) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (onProgress) onProgress(buf.length, buf.length);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let got = 0;
  const total = Number(response.headers && response.headers.get && response.headers.get('content-length')) || 0;
  try {
    for (;;) {
      if (signal && signal.aborted) {
        const e = new Error('Cancelled');
        e.name = 'AbortError';
        throw e;
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length) {
        chunks.push(value);
        got += value.length;
        if (onProgress) onProgress(got, total || got);
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
  return concatChunks(chunks);
}

/**
 * Fetch `url` (same-origin path) and verify it. Throws Error with .verify set
 * when the hash or size does not match. `fetchImpl` is injectable for tests.
 */
export async function fetchVerified(url, expected, opts = {}) {
  const doFetch = opts.fetchImpl || fetch;
  const res = await doFetch(url, { cache: 'no-store', signal: opts.signal });
  if (!res || !res.ok) {
    const status = res ? res.status : 'no response';
    throw new Error(`Download failed (${status}) for ${expected && expected.name ? expected.name : url}`);
  }
  const data = await readBody(res, opts.onProgress, opts.signal);
  const result = await verifyBytes(data, expected);
  if (!result.ok) {
    const err = new Error(result.error);
    err.verify = result;
    throw err;
  }
  return { data, size: result.size, sha256: result.sha256 };
}
