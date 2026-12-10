// Byte-for-byte check of js/dfu.js against adafruit-nrfutil output.
// Fixtures come from tools/web-flasher/gen-dfu-vectors.py (runs the real nrfutil transport).
//   node --test "flasher/test/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { crc16, buildDfuPackets, flashDfu, parseAck, eraseWaitSeconds, PAGE_WRITE_SECONDS, ACTIVATE_WAIT_SECONDS } from '../js/dfu.js';
import { readZip } from '../js/zip.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const hex = (u8) => Buffer.from(u8).toString('hex');

function loadCases() {
  const cases = [];
  const synth = path.join(here, 'fixtures/dfu-synthetic.json');
  const synthZip = path.join(here, 'fixtures/dfu-synthetic.zip');
  cases.push({ name: 'synthetic', vec: JSON.parse(readFileSync(synth)), zip: readFileSync(synthZip) });
  // Optional: real release image, vectors made on the fly by CI/local run (not committed: ~1 MB).
  const realVec = process.env.DFU_REAL_VECTORS, realZip = process.env.DFU_REAL_ZIP;
  if (realVec && realZip && existsSync(realVec) && existsSync(realZip)) {
    cases.push({ name: 'real-release', vec: JSON.parse(readFileSync(realVec)), zip: readFileSync(realZip) });
  }
  return cases;
}

async function unpack(zipBytes) {
  const files = await readZip(new Uint8Array(zipBytes));
  const man = JSON.parse(new TextDecoder().decode(files['manifest.json'])).manifest.application;
  return { bin: files[man.bin_file], dat: files[man.dat_file] };
}

test('crc16 matches nrfutil on known data', () => {
  // value computed with nordicsemi.dfu.crc16.calc_crc16(b"123456789")
  assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);
  assert.equal(crc16(new Uint8Array([])), 0xffff);
});

for (const c of loadCases()) {
  test(`${c.name}: zip reader hash matches generator input`, async () => {
    assert.equal(createHash('sha256').update(c.zip).digest('hex'), c.vec.source_zip_sha256);
  });

  test(`${c.name}: every HCI/SLIP frame is byte-identical to adafruit-nrfutil`, async () => {
    const { bin, dat } = await unpack(c.zip);
    assert.equal(bin.length, c.vec.bin_size);
    const frames = buildDfuPackets(bin, dat);
    assert.equal(frames.length, c.vec.packet_count);
    for (let i = 0; i < frames.length; i++) {
      assert.equal(hex(frames[i].bytes), c.vec.packets[i], `frame ${i} (${frames[i].kind})`);
    }
    const all = createHash('sha256');
    frames.forEach((f) => all.update(f.bytes));
    assert.equal(all.digest('hex'), c.vec.stream_sha256);
  });

  test(`${c.name}: flashDfu writes that exact stream with nrfutil's pacing`, async () => {
    const { bin, dat } = await unpack(c.zip);
    const sleeps = [];
    const written = [];
    let queue = [], waiter = null, closed = false;
    const port = {
      writable: { getWriter: () => ({
        write: async (b) => { written.push(Buffer.from(b)); const seq = b[1] & 7; queue.push(...[0xc0, (((seq + 1) % 8) << 3), 0xc0]); if (waiter) { const w = waiter; waiter = null; w(); } },
        releaseLock() {} }) },
      readable: { getReader: () => ({
        read: () => new Promise((res) => {
          const go = () => { if (closed) return res({ done: true }); if (queue.length) { const v = Uint8Array.from(queue); queue = []; return res({ value: v, done: false }); } waiter = go; };
          go(); }),
        cancel: async () => { closed = true; if (waiter) { const w = waiter; waiter = null; w(); } },
        releaseLock() {} }) },
    };
    const progress = [];
    await flashDfu(port, bin, dat, { sleep: async (ms) => { if (ms >= 10) sleeps.push(ms / 1000); }, onProgress: (d, t) => progress.push([d, t]) });
    assert.equal(hex(Buffer.concat(written)), c.vec.packets.join(''));
    // nrfutil sleeps (erase wait, per-8 page waits, final page wait) + activate wait, ms-accurate
    const want = [...c.vec.sleeps_seconds, c.vec.activate_wait_seconds];
    assert.equal(sleeps.length, want.length);
    sleeps.forEach((s, i) => assert.ok(Math.abs(s - want[i]) < 1e-6, `sleep ${i}: ${s} vs ${want[i]}`));
    assert.deepEqual(progress.at(-1), [progress.at(-1)[1], progress.at(-1)[1]]);
  });
}

test('parseAck decodes escaped ACK frames like nrfutil.get_ack_nr', () => {
  assert.equal(parseAck([0xc0, 3 << 3, 0xc0]), 3);
  assert.equal(parseAck([0xc0, 0xdb, 0xdc, 0xc0]), (0xc0 >> 3) & 7);   // escaped C0 header byte
  assert.equal(parseAck([]), null);
  assert.equal(parseAck([0xc0]), null);
});

test('erase/activate waits match nrfutil constants', () => {
  assert.equal(eraseWaitSeconds(100), 0.5);
  assert.ok(Math.abs(eraseWaitSeconds(497812) - 122 * 0.0897) < 1e-9);
  assert.ok(Math.abs(PAGE_WRITE_SECONDS - 0.1024) < 1e-9);
  assert.ok(Math.abs(ACTIVATE_WAIT_SECONDS - (0.0897 + 0.1024)) < 1e-9);
});
