// LilyGO T-SIM7670G / T-SIM7672G (ESP32-S3) flash via the vendored esptool-js.
// The bundle is imported only when a flash starts, so the rest of the page
// does not depend on it.

import { ESPRESSIF_VID } from './ports.js';
import { describeSerialError } from './errors.js';

export { ESPRESSIF_VID };

export const ESP_BAUD_DEFAULT = 460800;
export const ESP_BAUD_FALLBACK = 115200;
export const ESP_ROLE_ORDER = ['bootloader', 'partitions', 'boot_app0', 'app'];

export function parseOffset(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`Offset must be a hex string like 0x10000 (got ${hex})`);
  }
  return Number.parseInt(hex, 16);
}

/** Metadata for the four images, in flash order. Bytes are attached by the caller. */
export function espPlan(files) {
  const byRole = new Map((files || []).map((f) => [f.role, f]));
  return ESP_ROLE_ORDER.map((role) => {
    const f = byRole.get(role);
    if (!f) throw new Error(`This version has no ${role} image`);
    return { role, name: f.name, address: parseOffset(f.offset), offset: f.offset };
  });
}

/**
 * Flash the four images. `images` is [{data: Uint8Array, address: number}].
 * esptool-js opens the port itself via Transport.connect.
 */
export async function flashEsp(opts) {
  const serial = opts.serial || navigator.serial;
  const requestPort = opts.requestPort || ((filters) => serial.requestPort({ filters }));
  const log = opts.onLog || (() => {});
  const signal = opts.signal;
  const baud = opts.baudrate === ESP_BAUD_FALLBACK ? ESP_BAUD_FALLBACK : ESP_BAUD_DEFAULT;
  if (signal && signal.aborted) {
    const e = new Error('Cancelled');
    e.name = 'AbortError';
    throw e;
  }
  log('Choose the ESP32-S3 serial port. If it is not listed, hold BOOT, tap RESET (or plug in while holding BOOT), then click Connect again.');
  let port;
  try {
    port = await requestPort([{ usbVendorId: ESPRESSIF_VID }]);
  } catch (err) {
    throw new Error(describeSerialError(err));
  }
  const { ESPLoader, Transport } = await import('../vendor/esptool-js/bundle.js');
  const transport = new Transport(port);
  const terminal = {
    clean() {},
    writeLine(s) { if (s) log(String(s)); },
    write(s) { if (s) log(String(s)); },
  };
  const loader = new ESPLoader({ transport, baudrate: baud, terminal });
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    log('Cancelling. Closing the serial port.');
    transport.disconnect().catch(() => {});
  };
  if (signal) signal.addEventListener('abort', onAbort);
  try {
    const chip = await loader.main();
    log(`Connected to ${chip} at ${baud} baud. Flash mode dio, 80 MHz, 16 MB. Regions outside the four files are not erased.`);
    if (aborted || (signal && signal.aborted)) throw new Error('Cancelled');
    await loader.writeFlash({
      fileArray: opts.images.map((img) => ({ data: img.data, address: img.address })),
      flashMode: 'dio',
      flashFreq: '80m',
      flashSize: '16MB',
      compress: true,
      eraseAll: false,
      reportProgress(fileIndex, written, total) {
        if (opts.onProgress) opts.onProgress({ fileIndex, written, total, fileCount: opts.images.length });
      },
    });
    log('Write finished. Hard reset.');
    await loader.after('hard_reset');
    log('The board is resetting. T-SIM settings are not applied from this page.');
  } catch (err) {
    if (aborted || (err && err.name === 'AbortError') || (err && err.message === 'Cancelled')) {
      throw new Error('Cancelled.');
    }
    const msg = err && err.message ? String(err.message) : String(err);
    if (/failed to connect|invalid head|sync|not supported/i.test(msg)) {
      throw new Error(`${msg} Hold BOOT, tap RESET (or plug the board in while holding BOOT), release BOOT, then click Connect again.`);
    }
    throw new Error(describeSerialError(err));
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    try { await transport.disconnect(); } catch { /* already closed */ }
  }
}
