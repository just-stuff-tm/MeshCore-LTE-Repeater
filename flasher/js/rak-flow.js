// RAK4631 serial DFU. The port is opened only inside this module and closed in finally.

import { flashDfu, touch1200 } from './dfu.js';
import { readZip } from './zip.js';
import { ADAFRUIT_VID, waitForClosedPort } from './ports.js';
import { describeSerialError } from './errors.js';

export { ADAFRUIT_VID };

const FILTERS = [{ usbVendorId: ADAFRUIT_VID }];

/** Pull application.bin / application.dat out of an unpacked DFU zip. */
export function dfuImagesFromZip(files) {
  const manBytes = files && files['manifest.json'];
  if (!manBytes) throw new Error('DFU zip has no manifest.json');
  let man;
  try {
    man = JSON.parse(new TextDecoder().decode(manBytes));
  } catch {
    throw new Error('DFU manifest.json is not valid JSON');
  }
  const app = man && man.manifest && man.manifest.application;
  if (!app || !app.bin_file || !app.dat_file) {
    throw new Error('DFU manifest is missing application.bin_file or application.dat_file');
  }
  const bin = files[app.bin_file];
  const dat = files[app.dat_file];
  if (!bin || !dat) throw new Error(`DFU zip is missing ${app.bin_file} or ${app.dat_file}`);
  return { bin, dat, binName: app.bin_file, datName: app.dat_file };
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// The browser may hand back a new SerialPort object or reuse the old one after the USB device
// re-enumerates, so look first for a port that is not the one we just used, then accept any
// still-connected closed port with the vendor id.
async function findPort(serial, previous, opts, signal) {
  const base = {
    vendorId: ADAFRUIT_VID,
    timeoutMs: opts.bootWaitMs ?? 6000,
    intervalMs: opts.pollMs ?? 250,
    signal,
  };
  const fresh = await waitForClosedPort(serial, { ...base, exclude: previous, timeoutMs: Math.floor(base.timeoutMs / 2) });
  if (fresh) return fresh;
  return waitForClosedPort(serial, { ...base, timeoutMs: Math.ceil(base.timeoutMs / 2) });
}

function checkAbort(signal) {
  if (signal && signal.aborted) {
    const e = new Error('Cancelled');
    e.name = 'AbortError';
    throw e;
  }
}

/**
 * Touch 1200 baud, wait for the bootloader to re-enumerate, flash, then wait
 * for the application port to come back.
 *
 * opts.requestPort(filters) defaults to navigator.serial.requestPort.
 * opts.reconnect({kind}) must be called from a click handler by the UI; it
 * resolves to a port. kind is 'bootloader' or 'app'.
 * Returns {appPort} or throws an Error whose message is safe to show.
 */
export async function flashRak(opts) {
  const serial = opts.serial || navigator.serial;
  const requestPort = opts.requestPort || ((filters) => serial.requestPort({ filters }));
  const log = opts.onLog || (() => {});
  const progress = opts.onProgress || (() => {});
  const signal = opts.signal;
  let boot = null;
  try {
    checkAbort(signal);
    log('Choose the RAK4631 serial port.');
    let appSide;
    try {
      appSide = await requestPort(FILTERS);
    } catch (err) {
      throw new Error(describeSerialError(err));
    }
    checkAbort(signal);
    log('Opening at 1200 baud so the board reboots into the bootloader.');
    try {
      await touch1200(appSide, opts.sleep);
    } catch (err) {
      throw new Error(describeSerialError(err));
    }
    log('Waiting up to 6 seconds for the bootloader USB port.');
    await (opts.sleep || sleepMs)(opts.settleMs ?? 1500); // adafruit-nrfutil also waits 1.5 s after the touch
    boot = await findPort(serial, appSide, opts, signal);
    if (!boot) {
      log('The bootloader did not appear in the port list. The USB identity changes in DFU mode, so the browser needs you to pick the port again.');
      if (!opts.reconnect) throw new Error('Bootloader port was not found. Click Reconnect to the bootloader and pick the new port.');
      try {
        boot = await opts.reconnect({ kind: 'bootloader' });
      } catch (err) {
        throw new Error(describeSerialError(err));
      }
    }
    checkAbort(signal);
    try {
      await boot.open({ baudRate: 115200 });
    } catch (err) {
      throw new Error(describeSerialError(err));
    }
    const files = await readZip(opts.zipBytes);
    const images = dfuImagesFromZip(files);
    log(`DFU package: ${images.binName} (${images.bin.length} bytes) and ${images.datName}.`);
    try {
      await flashDfu(boot, images.bin, images.dat, {
        onProgress: progress,
        onLog: log,
        signal,
        sleep: opts.sleep,
      });
    } catch (err) {
      throw new Error(describeSerialError(err));
    }
  } finally {
    if (boot) {
      try { await boot.close(); } catch { /* already closed by the reboot */ }
    }
  }
  checkAbort(signal);
  log('Image sent. Waiting for the board to reboot into the application.');
  await (opts.sleep || sleepMs)(opts.settleMs ?? 1500);
  let appPort = await findPort(serial, boot, opts, signal);
  if (!appPort) {
    log('The application port did not reappear. Pick it to continue with setup.');
    if (!opts.reconnect) return { appPort: null };
    try {
      appPort = await opts.reconnect({ kind: 'app' });
    } catch (err) {
      throw new Error(describeSerialError(err));
    }
  }
  return { appPort };
}
