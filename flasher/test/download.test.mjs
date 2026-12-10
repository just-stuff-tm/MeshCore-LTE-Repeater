import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchVerified, verifyBytes } from '../js/download.js';

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function responseFor(bytes, status = 200) {
  const chunks = [bytes];
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h === 'content-length' ? String(bytes.length) : null) },
    body: {
      getReader() {
        let i = 0;
        return {
          async read() {
            if (i >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: chunks[i++] };
          },
          releaseLock() {},
        };
      },
    },
  };
}

test('verifyBytes accepts a matching body and refuses a bad hash or size', async () => {
  const data = new TextEncoder().encode('firmware-bytes');
  const good = { name: 'app.bin', size: data.length, sha256: sha(data) };
  const ok = await verifyBytes(data, good);
  assert.equal(ok.ok, true);
  assert.equal(ok.sha256, good.sha256);

  const badHash = await verifyBytes(data, { ...good, sha256: '0'.repeat(64) });
  assert.equal(badHash.ok, false);
  assert.match(badHash.error, /SHA-256 mismatch/);
  assert.match(badHash.error, /Refusing to continue/);
  assert.equal(badHash.sha256, good.sha256);

  const badSize = await verifyBytes(data, { ...good, size: data.length + 1 });
  assert.equal(badSize.ok, false);
  assert.match(badSize.error, /Size mismatch/);
});

test('fetchVerified streams the body and throws when the index hash does not match', async () => {
  const data = new TextEncoder().encode('zip-bytes');
  const expected = { name: 'fw.zip', role: 'dfu-zip', size: data.length, sha256: sha(data) };
  let progress = 0;
  const got = await fetchVerified('firmware/fw.zip', expected, {
    fetchImpl: async () => responseFor(data),
    onProgress: (n) => { progress = n; },
  });
  assert.equal(got.sha256, expected.sha256);
  assert.equal(progress, data.length);

  await assert.rejects(
    () => fetchVerified('firmware/fw.zip', { ...expected, sha256: 'ab'.repeat(32) }, {
      fetchImpl: async () => responseFor(data),
    }),
    (err) => /Refusing to continue/.test(err.message) && err.verify && err.verify.ok === false,
  );

  await assert.rejects(
    () => fetchVerified('firmware/fw.zip', expected, { fetchImpl: async () => responseFor(data, 404) }),
    /Download failed \(404\)/,
  );
});
