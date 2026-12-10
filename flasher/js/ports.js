// Pure predicates for Web Serial port lists. The objects only need getInfo() and readable/writable.

export const ADAFRUIT_VID = 0x239a;
export const ESPRESSIF_VID = 0x303a;

export function portVid(port) {
  if (!port || typeof port.getInfo !== 'function') return undefined;
  try {
    const info = port.getInfo() || {};
    return info.usbVendorId;
  } catch {
    return undefined;
  }
}

/** A port is open when Web Serial has attached a readable or writable stream. */
export function isPortOpen(port) {
  return !!(port && (port.readable || port.writable));
}

/**
 * Closed ports whose vendor id matches. `exclude` is a port object to skip
 * (the one we just closed with the 1200-baud touch, which is not the bootloader).
 */
export function matchingClosedPorts(ports, { vendorId, exclude } = {}) {
  const list = Array.isArray(ports) ? ports : [];
  return list.filter((p) => {
    if (!p || p === exclude) return false;
    if (isPortOpen(p)) return false;
    if (p.connected === false) return false; // Chrome marks unplugged ports (stale after re-enumeration)
    return portVid(p) === vendorId;
  });
}

function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

/**
 * Poll getPorts() until a closed port with `vendorId` shows up, or `timeoutMs`.
 * Also resolves immediately on a serial 'connect' event for a matching port.
 * Returns null on timeout. Rejects AbortError if `signal` aborts.
 */
export function waitForClosedPort(serial, {
  vendorId,
  exclude,
  timeoutMs = 6000,
  intervalMs = 250,
  signal,
} = {}) {
  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (serial && typeof serial.removeEventListener === 'function') {
        serial.removeEventListener('connect', onConnect);
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, abortError());
    const onConnect = (ev) => {
      const port = ev && (ev.target || ev.port);
      const hits = matchingClosedPorts(port ? [port] : [], { vendorId, exclude });
      if (hits.length) finish(resolve, hits[0]);
    };
    const poll = async () => {
      if (settled) return;
      if (signal && signal.aborted) return onAbort();
      let ports = [];
      try {
        ports = await serial.getPorts();
      } catch {
        ports = [];
      }
      const hits = matchingClosedPorts(ports, { vendorId, exclude });
      if (hits.length) return finish(resolve, hits[0]);
      if (timeoutMs <= 0) return finish(resolve, null);
      const started = poll.t0 || (poll.t0 = Date.now());
      if (Date.now() - started >= timeoutMs) return finish(resolve, null);
      timer = setTimeout(poll, intervalMs);
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort);
    }
    if (serial && typeof serial.addEventListener === 'function') {
      serial.addEventListener('connect', onConnect);
    }
    poll();
  });
}
