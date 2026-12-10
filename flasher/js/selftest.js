// Modem self-test polling. `transact` is SerialCli.transact or a fake.

/**
 * PASS if the text contains "pass", FAIL if it contains "fail" or "err".
 * FAIL wins when both appear. Matching is case-insensitive.
 * `running` is true while the reply still says the test is in progress.
 */
export function classifySelfTest(text) {
  const t = String(text ?? '').toLowerCase();
  const running = t.includes('running') || t.includes('started');
  let hint = null;
  if (t.includes('fail') || t.includes('err')) hint = 'FAIL';
  else if (t.includes('pass')) hint = 'PASS';
  return { running, hint };
}

/**
 * Send `lte test`, then `lte last` every intervalMs until the reply no longer
 * says running/started, or capMs is exhausted. Always returns the raw text.
 */
export async function runModemSelfTest(transact, opts = {}) {
  const intervalMs = opts.intervalMs ?? 3000;
  const capMs = opts.capMs ?? 90000;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const signal = opts.signal;
  const readCap = opts.readCapMs ?? capMs;
  const started = Date.now();
  const notify = opts.onReply || (() => {});
  const first = await transact('lte test', { capMs: readCap, signal });
  notify('lte test', first);
  let last = first;
  let polls = 0;
  while (Date.now() - started < capMs) {
    if (signal && signal.aborted) {
      const e = new Error('Cancelled');
      e.name = 'AbortError';
      throw e;
    }
    const remain = capMs - (Date.now() - started);
    await sleep(Math.min(intervalMs, Math.max(0, remain)), signal);
    if (Date.now() - started >= capMs && polls > 0) break;
    last = await transact('lte last', { capMs: readCap, signal });
    notify('lte last', last);
    polls += 1;
    const judged = classifySelfTest(last.text);
    if (!judged.running) {
      return { text: last.text, lines: last.lines, hint: judged.hint, timedOut: false, polls };
    }
  }
  const judged = classifySelfTest(last.text);
  return { text: last.text, lines: last.lines, hint: judged.hint, timedOut: true, polls };
}

export const VERSION_COMMANDS = ['ver', 'lte ver', 'get pwrmgt.support'];

export async function readVersionCommands(transact, opts = {}) {
  const out = [];
  for (const command of VERSION_COMMANDS) {
    const reply = await transact(command, opts);
    out.push({ command, text: reply.text, lines: reply.lines });
  }
  return out;
}
