import test from 'node:test';
import assert from 'node:assert/strict';
import { SerialCli, stripReply } from '../js/serial-cli.js';

const enc = new TextEncoder();

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function fakePort() {
  let queue = [];
  let waiter = null;
  let closed = false;
  const written = [];
  const port = {
    readable: {
      getReader() {
        return {
          read: () => new Promise((resolve) => {
            const go = () => {
              if (queue.length) {
                const value = Uint8Array.from(queue);
                queue = [];
                resolve({ value, done: false });
                return;
              }
              if (closed) {
                resolve({ value: undefined, done: true });
                return;
              }
              waiter = go;
            };
            go();
          }),
          cancel: async () => {
            closed = true;
            if (waiter) {
              const w = waiter;
              waiter = null;
              w();
            }
          },
          releaseLock() {},
        };
      },
    },
    writable: {
      getWriter() {
        return {
          write: async (bytes) => { written.push(Buffer.from(bytes)); },
          releaseLock() {},
        };
      },
    },
    close: async () => {},
  };
  return {
    port,
    written,
    push(bytes) {
      const u8 = bytes instanceof Uint8Array ? bytes : enc.encode(bytes);
      queue.push(...u8);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w();
      }
    },
  };
}

test('stripReply drops the echo, prompt echo, and blank lines', () => {
  assert.deepEqual(stripReply('ver\r\n\r\n> 1.19.0\n\n', 'ver'), ['> 1.19.0']);
  assert.deepEqual(stripReply('> ver\rOK\r', 'ver'), ['OK']);
  assert.deepEqual(stripReply('>ver\nready\n', 'ver'), ['ready']);
  assert.deepEqual(stripReply('', 'ver'), []);
});

test('transact sends CR, not LF, and strips the echoed command', async () => {
  const fake = fakePort();
  const cli = new SerialCli(fake.port, { idleMs: 40, capMs: 500 });
  try {
    await cli.start();
    const pending = cli.transact('ver');
    await delay(15);
    fake.push('ver\r\n\r\n1.19.0\r\n');
    const reply = await pending;
    assert.equal(Buffer.concat(fake.written).toString('utf8'), 'ver\r');
    assert.equal(Buffer.concat(fake.written).includes(10), false);
    assert.deepEqual(reply.lines, ['1.19.0']);
  } finally {
    await cli.close();
  }
});

test('idle silence ends the read, so a later line is left for the next command', async () => {
  const fake = fakePort();
  const cli = new SerialCli(fake.port, { idleMs: 40, capMs: 1000 });
  try {
    await cli.start();
    const pending = cli.transact('set name Tower');
    await delay(10);
    fake.push('set name Tower\r\nOK\r\n');
    await delay(120);
    fake.push('LATE\r\n');
    const reply = await pending;
    assert.deepEqual(reply.lines, ['OK']);
    const next = cli.transact('ver', { idleMs: 40, capMs: 300 });
    await delay(10);
    fake.push('ver\r\n');
    const second = await next;
    assert.ok(second.lines.includes('LATE') || second.text.includes('LATE'));
  } finally {
    await cli.close();
  }
});

test('the cap returns what has arrived without waiting out the idle window', async () => {
  const fake = fakePort();
  const cli = new SerialCli(fake.port, { idleMs: 5000, capMs: 80 });
  try {
    await cli.start();
    const started = Date.now();
    const pending = cli.transact('lte test');
    await delay(15);
    fake.push('lte test\r\nstill going\r\n');
    const reply = await pending;
    const elapsed = Date.now() - started;
    assert.ok(reply.lines.includes('still going'), reply.lines.join('|'));
    assert.ok(elapsed < 1000, `elapsed ${elapsed}`);
  } finally {
    await cli.close();
  }
});

test('a command containing a line break is refused before any write', async () => {
  const fake = fakePort();
  const cli = new SerialCli(fake.port);
  try {
    await cli.start();
    await assert.rejects(() => cli.transact('ver\rreboot'), /line break/);
    assert.equal(fake.written.length, 0);
  } finally {
    await cli.close();
  }
});
