// Build the post-flash CLI script. Pure: no DOM, no serial, no logging.

export const US_CANADA_RADIO = '910.525,62.5,7,5';

export const RADIO_PRESETS = [
  { id: 'us-ca', label: 'US/Canada', radio: US_CANADA_RADIO },
  { id: 'custom', label: 'Custom', radio: null },
];

/** Canonical bandwidth strings the repeater CLI accepts, in kHz. */
export const BANDWIDTHS = ['7.8', '10.4', '15.6', '20.8', '31.25', '41.7', '62.5', '125', '250', '500'];

const BW_NUMBERS = BANDWIDTHS.map(Number);

export function hasControlChar(value) {
  const s = String(value);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32 || c === 127 || c === 0x2028 || c === 0x2029) return true;
  }
  return false;
}

function formatMhz(n) {
  return n.toFixed(6).replace(/\.?0+$/, '');
}

function canonicalBandwidth(n) {
  for (let i = 0; i < BW_NUMBERS.length; i++) {
    if (Math.abs(BW_NUMBERS[i] - n) < 1e-6) return BANDWIDTHS[i];
  }
  return null;
}

/**
 * Validate freq,bw,sf,cr and return the canonical `set radio` argument.
 * Pushes human-readable errors and returns '' when the value is unusable.
 */
export function canonicalRadio(freq, bw, sf, cr, errors) {
  const bad = (msg) => { errors.push(msg); };
  const freqN = typeof freq === 'number' ? freq : Number(String(freq).trim());
  const bwN = typeof bw === 'number' ? bw : Number(String(bw).trim());
  const sfS = String(sf).trim();
  const crS = String(cr).trim();
  if (hasControlChar(freq) || hasControlChar(bw) || hasControlChar(sf) || hasControlChar(cr)) {
    bad('Radio fields contain a control character.');
  }
  if (!Number.isFinite(freqN) || freqN < 150 || freqN > 960) {
    bad('Frequency must be between 150 and 960 MHz.');
  }
  const bwCanon = canonicalBandwidth(bwN);
  if (!bwCanon) bad('Bandwidth must be one of ' + BANDWIDTHS.join(', ') + ' kHz.');
  if (!/^\d+$/.test(sfS) || Number(sfS) < 5 || Number(sfS) > 12) {
    bad('Spreading factor must be an integer from 5 to 12.');
  }
  if (!/^\d+$/.test(crS) || Number(crS) < 5 || Number(crS) > 8) {
    bad('Coding rate must be an integer from 5 to 8.');
  }
  if (errors.length) return '';
  return `${formatMhz(freqN)},${bwCanon},${Number(sfS)},${Number(crS)}`;
}

function validateRadioString(radio, errors) {
  const parts = String(radio).split(',');
  if (parts.length !== 4) {
    errors.push('Radio must look like freq,bw,sf,cr.');
    return '';
  }
  return canonicalRadio(parts[0], parts[1], parts[2], parts[3], errors);
}

function exactChoice(value, allowed, label, errors) {
  const s = String(value ?? '').trim();
  if (!/^\d+$/.test(s) || !allowed.includes(Number(s))) {
    errors.push(`${label} must be ${allowed.join(' or ')}.`);
    return null;
  }
  return Number(s);
}

/**
 * @param {object} values
 * @returns {{commands: {line: string, redact: boolean}[], errors: string[]}}
 * On any error, commands is empty so a caller cannot send a partial script.
 */
export function buildSetupCommands(values) {
  const errors = [];
  const v = values || {};
  const name = String(v.name ?? '');
  if (hasControlChar(name)) errors.push('Name contains a control character.');
  const nameChars = Array.from(name).length;
  if (nameChars < 1 || nameChars > 31) errors.push('Name must be 1 to 31 characters.');
  if (name.includes(',')) errors.push('Name must not contain a comma.');

  let radio = '';
  const preset = v.preset || v.radioPreset;
  if (preset === 'custom') {
    radio = canonicalRadio(v.freq, v.bw, v.sf, v.cr, errors);
  } else if (preset === 'us-ca') {
    radio = validateRadioString(US_CANADA_RADIO, errors);
  } else if (typeof v.radio === 'string' && v.radio) {
    radio = validateRadioString(v.radio, errors);
  } else {
    errors.push('Choose a radio preset.');
  }

  const mode = exactChoice(v.pathHashMode, [0, 1, 2], 'Path hash mode', errors);
  const acks = exactChoice(v.multiAcks, [0, 1], 'Multi-acks', errors);

  const password = String(v.password ?? '');
  if (hasControlChar(password)) errors.push('Password contains a control character.');

  const url = String(v.otaUrl ?? '').trim();
  if (url) {
    if (hasControlChar(url) || /\s/.test(url)) errors.push('OTA URL must not contain spaces or control characters.');
    if (!url.startsWith('https://')) errors.push('OTA URL must start with https://.');
    if (url.length > 200) errors.push('OTA URL must be at most 200 characters.');
  }

  const pubRaw = String(v.otaPubkey ?? '').trim();
  let pub = '';
  if (pubRaw) {
    if (!/^[0-9a-fA-F]{64}$/.test(pubRaw)) errors.push('OTA public key must be 64 hex characters.');
    else pub = pubRaw.toLowerCase();
  }

  // Any other string field the caller passed (guards a future form control).
  for (const [key, val] of Object.entries(v)) {
    if (typeof val === 'string' && hasControlChar(val) && !errors.some((e) => e.toLowerCase().includes(key.toLowerCase()))) {
      errors.push(`${key} contains a control character.`);
    }
  }

  if (errors.length) return { commands: [], errors };

  const commands = [
    { line: `set name ${name}`, redact: false },
    { line: `set radio ${radio}`, redact: false },
    { line: `set path.hash.mode ${mode}`, redact: false },
    { line: `set multi.acks ${acks}`, redact: false },
  ];
  if (password) commands.push({ line: `password ${password}`, redact: true });
  if (url) commands.push({ line: `set lte.ota.url ${url}`, redact: false });
  if (pub) commands.push({ line: `set lte.ota.pubkey ${pub}`, redact: false });
  if (v.reboot) commands.push({ line: 'reboot', redact: false });
  return { commands, errors: [] };
}

/** What the on-screen log is allowed to show. The password never appears. */
export function displayCommand(cmd) {
  if (cmd && cmd.redact) return 'password ********';
  return cmd ? cmd.line : '';
}

/** Replace a secret inside a device reply before it is shown. */
export function redactSecret(text, secret) {
  const s = String(text ?? '');
  if (!secret) return s;
  return s.split(String(secret)).join('********');
}

export function passwordFromCommand(cmd) {
  if (!cmd || !cmd.redact) return '';
  const line = cmd.line || '';
  return line.startsWith('password ') ? line.slice('password '.length) : '';
}
