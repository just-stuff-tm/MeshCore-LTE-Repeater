// Browser capability check for the web flasher. No DOM.

const SERIAL_MISSING = [
  'This browser does not provide Web Serial. Chrome and Edge on desktop work. Firefox and Safari do not support Web Serial.',
  'Android Chrome may work via USB. That path is experimental and untested in this first version.',
  'The universal fallback on a RAK4631 is the UF2 download: double-tap reset until a drive named like RAK4631 or WISBLOCK appears, then drag the .uf2 onto it.',
];

/**
 * @param {object} [nav] navigator-like object
 * @param {object} [subtle] crypto.subtle-like object; pass null to force "missing"
 */
export function assessSupport(nav, subtle) {
  const serialApi = nav && nav.serial;
  const serial = !!(serialApi && typeof serialApi.requestPort === 'function');
  let subtleApi = subtle;
  if (subtleApi === undefined) {
    subtleApi = globalThis.crypto && globalThis.crypto.subtle;
  }
  const hasSubtle = !!(subtleApi && typeof subtleApi.digest === 'function');
  const messages = [];
  if (serial && hasSubtle) {
    messages.push('Web Serial and SHA-256 are available in this browser.');
  } else {
    if (!serial) messages.push(...SERIAL_MISSING);
    if (!hasSubtle) {
      messages.push('This browser does not provide crypto.subtle, so firmware hashes cannot be checked here. Use a current Chrome or Edge.');
    }
  }
  return { serial, subtle: hasSubtle, ok: serial && hasSubtle, messages };
}
