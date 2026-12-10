// MeshCore serial CLI over a Web Serial-shaped port. 115200 8N1, commands end with CR.
// The readable/writable pair is the same shape node tests fake in dfu.test.mjs.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

export function waitMs(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Drop the echoed command and blank lines. `text` is the raw byte stream decoded as UTF-8.
 * Splits on CR, LF, or CRLF.
 */
export function stripReply(text, command) {
  const lines = String(text ?? '').split(/\r\n|\n|\r/);
  const cmd = String(command ?? '');
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (cmd && (t === cmd || t === `> ${cmd}` || t === `>${cmd}`)) continue;
    out.push(t);
  }
  return out;
}

export class SerialCli {
  /**
   * @param {object} port Web Serial port, already granted. Opened by start() if needed.
   * @param {{idleMs?: number, capMs?: number, baudRate?: number}} [opts]
   */
  constructor(port, opts = {}) {
    this.port = port;
    this.idleMs = opts.idleMs ?? 600;
    this.capMs = opts.capMs ?? 4000;
    this.baudRate = opts.baudRate ?? 115200;
    this.reader = null;
    this.writer = null;
    this._buf = [];
    this._notify = null;
    this._closed = false;
    this._pump = null;
  }

  async start() {
    if (!this.port.readable || !this.port.writable) {
      await this.port.open({
        baudRate: this.baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none',
      });
    }
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this._closed = false;
    this._pump = this._runPump();
  }

  async _runPump() {
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value && value.length) {
          for (let i = 0; i < value.length; i++) this._buf.push(value[i]);
          if (this._notify) {
            const n = this._notify;
            this._notify = null;
            n();
          }
        }
      }
    } catch {
      /* port closed or cancelled */
    } finally {
      this._closed = true;
      if (this._notify) {
        const n = this._notify;
        this._notify = null;
        n();
      }
    }
  }

  /**
   * Send `line` followed by a single CR (not LF). Read until the stream is idle
   * for idleMs, or until capMs, whichever comes first.
   * Returns {raw, text, lines}.
   */
  async transact(line, opts = {}) {
    if (typeof line !== 'string' || /[\r\n]/.test(line)) {
      throw new Error('Refusing to send a command that contains a line break');
    }
    const signal = opts.signal;
    if (signal && signal.aborted) throw abortError();
    const idleMs = opts.idleMs ?? this.idleMs;
    const capMs = opts.capMs ?? this.capMs;
    await this.writer.write(encoder.encode(`${line}\r`));
    const collected = [];
    const start = Date.now();
    let lastData = 0;
    let saw = false;
    while (!this._closed || this._buf.length) {
      if (signal && signal.aborted) throw abortError();
      if (this._buf.length) {
        collected.push(...this._buf.splice(0));
        saw = true;
        lastData = Date.now();
      }
      const now = Date.now();
      if (now - start >= capMs) break;
      if (saw && now - lastData >= idleMs) break;
      const remainCap = capMs - (now - start);
      const remainIdle = saw ? idleMs - (now - lastData) : remainCap;
      const wait = Math.max(1, Math.min(remainCap, remainIdle));
      const arrived = new Promise((resolve) => { this._notify = resolve; });
      try {
        await Promise.race([arrived, waitMs(wait, signal)]);
      } finally {
        if (this._notify) this._notify = null;
      }
    }
    const raw = Uint8Array.from(collected);
    const text = decoder.decode(raw);
    return { raw, text, lines: stripReply(text, line) };
  }

  async close() {
    this._closed = true;
    try { await this.reader?.cancel(); } catch { /* already cancelled */ }
    try { this.reader?.releaseLock(); } catch { /* lock already released */ }
    try { this.writer?.releaseLock(); } catch { /* lock already released */ }
    this.reader = null;
    this.writer = null;
    if (this._pump) {
      try { await this._pump; } catch { /* pump ended */ }
      this._pump = null;
    }
    try { await this.port.close?.(); } catch { /* port already closed */ }
  }
}
