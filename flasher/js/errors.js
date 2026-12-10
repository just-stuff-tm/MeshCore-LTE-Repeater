// Map Web Serial / DFU failures to sentences a person can act on.

export function describeSerialError(err) {
  const name = err && err.name;
  const msg = (err && err.message) ? String(err.message) : String(err || 'Unknown error');
  if (name === 'NotFoundError' || /no port selected|cancelled the chooser|user cancelled/i.test(msg)) {
    return 'The port picker was cancelled. Nothing was flashed.';
  }
  if (name === 'NetworkError' || name === 'InvalidStateError' || /already open|failed to open|resource busy|port is busy|networkerror/i.test(msg)) {
    return 'The serial port is busy. Close any other serial monitor, Arduino IDE, or browser tab using this board, then try again.';
  }
  if (/no acknowledgement from the bootloader/i.test(msg)) {
    return 'No acknowledgement from the bootloader. The board may not be in DFU mode. Use Reconnect to the bootloader and pick the new port.';
  }
  if (name === 'AbortError' || /^cancelled$/i.test(msg)) return 'Cancelled.';
  return msg;
}
