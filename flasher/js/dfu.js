// Adafruit nRF52 serial DFU (the protocol adafruit-nrfutil speaks), in plain ES module JS.
//
// Wire format, copied from adafruit-nrfutil (nordicsemi/dfu/dfu_transport_serial.py, util.py,
// crc16.py), which is BSD-3 licensed by Nordic Semiconductor:
//   payload   = <uint32 LE packet type> <body...>
//   HCI frame = 4-byte header + payload + CRC16 (LE), SLIP-escaped, wrapped in 0xC0 ... 0xC0
//   header[0] = seq | ((seq+1)%8)<<3 | 1<<6 (data integrity) | 1<<7 (reliable)
//   header[1] = 14 (HCI packet type) | (len & 0xF)<<4 ; header[2] = (len & 0xFF0)>>4
//   header[3] = (~(h0+h1+h2) + 1) & 0xFF
//   seq starts at 1 for the first packet and counts 1..7,0,1...
// This file has no DOM or Web Serial dependency in its pure functions, so node tests can import it.

export const DFU_INIT_PACKET = 1;
export const DFU_START_PACKET = 3;
export const DFU_DATA_PACKET = 4;
export const DFU_STOP_DATA_PACKET = 5;
export const DFU_UPDATE_MODE_APP = 4;
export const DFU_PACKET_MAX_SIZE = 512;

const FLASH_PAGE_SIZE = 4096;
const FLASH_PAGE_ERASE_TIME = 0.0897;                          // seconds
const FLASH_WORD_WRITE_TIME = 0.0001;
const FLASH_PAGE_WRITE_TIME = (FLASH_PAGE_SIZE / 4) * FLASH_WORD_WRITE_TIME;

export function crc16(data, crc = 0xffff) {
  for (let i = 0; i < data.length; i++) {
    crc = ((crc >> 8) & 0x00ff) | ((crc << 8) & 0xff00);
    crc ^= data[i];
    crc ^= (crc & 0x00ff) >> 4;
    crc ^= (crc << 8) << 4;
    crc ^= ((crc & 0x00ff) << 4) << 1;
    crc &= 0xffff;
  }
  return crc & 0xffff;
}

export function int32le(v) {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}
export function int16le(v) {
  return [v & 0xff, (v >> 8) & 0xff];
}

export function slipEscape(bytes) {
  const out = [];
  for (const b of bytes) {
    if (b === 0xc0) out.push(0xdb, 0xdc);
    else if (b === 0xdb) out.push(0xdb, 0xdd);
    else out.push(b);
  }
  return out;
}

function slipHeader(seq, len) {
  const h = [0, 0, 0, 0];
  h[0] = (seq | (((seq + 1) % 8) << 3) | (1 << 6) | (1 << 7)) & 0xff;
  h[1] = (14 | ((len & 0x000f) << 4)) & 0xff;
  h[2] = (len & 0x0ff0) >> 4;
  h[3] = (~(h[0] + h[1] + h[2]) + 1) & 0xff;
  return h;
}

/** Stateful builder: one per DFU session (nrfutil's HciPacket.sequence_number is a class counter). */
export class HciPacketBuilder {
  constructor() { this.seq = 0; }
  build(payload) {
    this.seq = (this.seq + 1) % 8;
    const body = slipHeader(this.seq, payload.length).concat(Array.from(payload));
    const crc = crc16(Uint8Array.from(body), 0xffff);
    body.push(crc & 0xff, (crc >> 8) & 0xff);
    return Uint8Array.from([0xc0, ...slipEscape(body), 0xc0]);
  }
}

/** Wait times nrfutil sleeps for, given the image size. Seconds. singlebank + no SoftDevice. */
export function eraseWaitSeconds(totalSize) {
  return Math.max(0.5, (Math.floor(totalSize / FLASH_PAGE_SIZE) + 1) * FLASH_PAGE_ERASE_TIME);
}
export const PAGE_WRITE_SECONDS = FLASH_PAGE_WRITE_TIME;
export const ACTIVATE_WAIT_SECONDS = FLASH_PAGE_ERASE_TIME + FLASH_PAGE_WRITE_TIME;

/**
 * Every frame adafruit-nrfutil writes for an application-only singlebank update, in order.
 * Returns [{kind:'start'|'init'|'data'|'stop', bytes:Uint8Array}]. bin/dat are Uint8Array.
 */
export function buildDfuPackets(bin, dat) {
  const b = new HciPacketBuilder();
  const out = [];
  // start: type, mode, softdevice size, bootloader size, app size
  out.push({ kind: 'start', bytes: b.build([...int32le(DFU_START_PACKET), ...int32le(DFU_UPDATE_MODE_APP), ...int32le(0), ...int32le(0), ...int32le(bin.length)]) });
  // init packet (.dat) + 2 bytes padding
  out.push({ kind: 'init', bytes: b.build([...int32le(DFU_INIT_PACKET), ...dat, ...int16le(0)]) });
  for (let i = 0; i < bin.length; i += DFU_PACKET_MAX_SIZE) {
    out.push({ kind: 'data', bytes: b.build([...int32le(DFU_DATA_PACKET), ...bin.subarray(i, i + DFU_PACKET_MAX_SIZE)]) });
  }
  out.push({ kind: 'stop', bytes: b.build(int32le(DFU_STOP_DATA_PACKET)) });
  return out;
}

/** Parse an HCI ACK reply the way nrfutil does. Returns the ack number 0..7 or null. */
export function parseAck(buf) {
  const raw = [];
  let started = 0;
  for (const x of buf) { raw.push(x); if (x === 0xc0 && ++started >= 2) break; }
  if (raw.length < 2) return null;
  const dec = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0xdb) {
      const n = raw[++i];
      if (n === 0xdc) dec.push(0xc0); else if (n === 0xdd) dec.push(0xdb); else return null;
    } else dec.push(raw[i]);
  }
  const data = dec.slice(1, -1);
  if (!data.length) return null;
  return (data[0] >> 3) & 0x07;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run the DFU transfer over an already-open Web Serial port (115200 8N1, bootloader mode).
 * opts: {onProgress(done,total,phase), onLog(msg), signal(AbortSignal), sleep(ms) override for tests}
 * Pacing mirrors adafruit-nrfutil: erase wait after start, one page-write wait every 8 data packets.
 */
export async function flashDfu(port, bin, dat, opts = {}) {
  const log = opts.onLog || (() => {});
  const progress = opts.onProgress || (() => {});
  const wait = opts.sleep || sleep;
  const frames = buildDfuPackets(bin, dat);
  const writer = port.writable.getWriter();
  const reader = port.readable.getReader();
  const pending = [];
  let readDone = false;
  // Single background pump so a timed-out read never loses bytes.
  const pump = (async () => {
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) pending.push(...value); } }
    catch (_) { /* port closed */ } finally { readDone = true; }
  })();
  async function readAck() {
    const t0 = Date.now();
    for (;;) {
      if (pending.filter((x) => x === 0xc0).length >= 2) break;
      if (Date.now() - t0 > 1000 || readDone) break;
      await wait(5);
    }
    const buf = pending.splice(0, pending.length);
    const ack = parseAck(buf);
    if (ack === null) throw new Error('No acknowledgement from the bootloader. Is the board in DFU/bootloader mode?');
    return ack;
  }
  try {
    for (let i = 0; i < frames.length; i++) {
      if (opts.signal && opts.signal.aborted) throw new Error('Cancelled');
      const f = frames[i];
      await writer.write(f.bytes);
      await readAck();
      if (f.kind === 'start') { log('DFU start sent, waiting for flash erase'); await wait(eraseWaitSeconds(bin.length) * 1000); }
      else if (f.kind === 'init') log('Init packet sent');
      else if (f.kind === 'data') {
        const n = i - 2;                       // 0-based data packet index
        progress(n + 1, frames.length - 3, 'write');
        if (n % 8 === 0) await wait(PAGE_WRITE_SECONDS * 1000);
        if (i === frames.length - 2) await wait(PAGE_WRITE_SECONDS * 1000); // before stop packet
      } else if (f.kind === 'stop') log('Image sent, device is activating it');
    }
    await wait(ACTIVATE_WAIT_SECONDS * 1000);
  } finally {
    try { await reader.cancel(); } catch (_) {}
    reader.releaseLock(); writer.releaseLock();
    await pump;
  }
}

/** 1200-baud touch. Leaves the port closed. Caller then waits for the bootloader port. */
export async function touch1200(port, sleepFn = sleep) {
  await port.open({ baudRate: 1200 });
  try { await port.setSignals({ dataTerminalReady: true, requestToSend: false }); } catch (_) {}
  await sleepFn(150);
  try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch (_) {}
  await sleepFn(100);
  await port.close();
}
