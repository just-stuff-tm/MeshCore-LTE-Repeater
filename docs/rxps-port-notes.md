# RXPS port notes (stock 1.19 + serial.ondemand)

Port of EasySkyMesh PowerSaving18 receive duty cycle (`radio.rxps`) onto
`stock-1.19.0-serial`. Source tree: `/workspace/ps18-serial`, stock base
`81dbae59`. Only the SX1262 duty-cycle path, its CLI/prefs, and the repeater
default were brought over. Other radios stay in continuous RX
(`supportsRxPowerSaving()` defaults to false).

Repeater default is **not** PS18's: `enabled=1`, `level=11` (lean), `preamble=16`
(PS18 used level 6; this tree previously used level 5). US preset is SF7/BW62.5.
Stock senders through 1.15 use a 16-symbol preamble. Lean keeps level 5's catch
(11 symbols) and shortens the RX window; see `docs/rxps-us-timing.md` and
`examples/simple_repeater/MyMesh.cpp`. Fallback: `set radio.rxps level 5`.

## Conflicts with stock 1.19, and how they were resolved

1. **No-CRC packet drop (`recvRaw`)**
   Stock 1.19 (`c79500e6`) rejects a packet whose LoRa header says no CRC
   (`lastRxHadCRC()`, `RADIOLIB_ERR_LORA_HEADER_DAMAGED`). PS18's RXPS
   `recvRaw` was written against `81dbae59` and does not.
   Kept the stock check, after `readData`. RSSI/SNR are still snapshotted
   before `readData`, which is what RXPS needs so a duty-cycle stop does not
   lose them. `lastRxHadCRC()` stays on `CustomSX1262Wrapper` and as a
   default on `RadioLibWrapper`.

2. **`supportsRxBoostedGain`**
   Stock 1.19 added the virtual and the SX1262 override. PS18's
   `RadioLibWrappers.h` does not have it.
   Kept both. `setRxBoostedGainMode` still calls `prepareForRadioConfig()` so
   a gain change while duty-cycling disarms and restarts RX.

3. **AGC reset and runtime boosted gain**
   Stock 1.19 (`a94f510f`, `SX126xReset.h`) always reapplies the runtime RX
   boosted-gain bit inside `sx126xResetAGC`. The old `#ifdef SX126X_RX_BOOSTED_GAIN`
   gate is gone. PS18 never changed that header; its base still had the ifdef.
   `SX126xReset.h` is unchanged. SX1262 `doResetAGC()` still calls
   `sx126xResetAGC(..., getRxBoostedGainMode())`.
   PS18 also rewrote `RadioLibWrapper::resetAGC` to stop the duty cycle and
   resample the noise floor synchronously (the async sampler cannot read RSSI
   during the sleep phase). That rewrite is used only when RXPS is enabled or
   armed. When RXPS is off, `resetAGC` is the stock 1.19 body: skip if a
   packet is pending, `doResetAGC()`, `state = STATE_IDLE`, zero the floor
   and let `loop()` reconverge.

4. **`preambleLengthForSF` / `updatePreamble`**
   Same in stock 1.19 and PS18: SF ≤ 8 programs a 32-symbol TX preamble, else
   16. Left as-is. That is this node's own transmit preamble.
   RXPS `preamble` is the *sender* preamble the duty cycle is sized for.
   The repeater default is 16 so a 1.15-or-older sender is still heard. The
   two numbers are independent.

5. **`getLastRSSI` / `getLastSNR` on the SX1262 wrapper**
   Stock still overrides these and queries the chip (they were already in
   `81dbae59`; 1.19 did not add them). PS18 removed the overrides so the
   cache taken before `readData` is what callers see. Querying the chip
   during an armed sleep is wrong, and `readData` can clear the live values.
   Removed the SX1262 overrides. The base returns the cache when it is valid,
   the chip when RXPS is not armed, and 0 when armed and nothing has been
   cached yet. Other radios keep their overrides and stay on the stock query
   path (they never arm RXPS).

6. **LR1110**
   Stock 1.19 caches `_rx_boosted` only when `setRxBoostedGainMode` succeeds,
   adds `lastRxHadCRC` and `supportsRxBoostedGain` on the wrapper, and sets
   the DC/DC regulator in `begin()`.
   PS18 adds a full LR1110 duty cycle (TCXO delay, LF RC restore, BUSY guard,
   capture cost of 8 symbols). Not ported. Nothing in the SX1262 path needs
   it to compile. LR1110 stays in continuous RX. Stock 1.19 LR1110 files are
   untouched. Same for LR1121.

7. **LR2021 boosted gain**
   Stock 1.19 tracks gain per RF path and, on failure, restores the level
   RadioLib cached before the command. PS18's small `CustomLR2021.h` change
   sets a bool `_rx_boosted` that stock no longer has.
   Kept stock 1.19. LR2021 is not an RXPS radio.
   Both trees call `idle()` before `setOutputPower()` on LR2021 (stock
   `b0bacf8a`). PS18's comment names `checkRecv()` and
   `applySideDetectorConfig()`, which are not functions in this tree. The
   `idle()` call is unchanged; the comment was kept as the reason the chip
   is dropped to standby before a standby-only PA write.

8. **Dispatcher / MeshCore virtuals**
   Stock added `ERR_EVENT_DIAG1`. Kept.
   PS18 added `PacketManager::getInboundTotal()`, `Dispatcher::isTransmitting()`,
   `MainBoard::enterDeepSleep()`, and `POWERSAVING_DEBUG_*`. The RXPS radio
   code does not call those. `isTransmitting()` was added because repeater
   `hasPendingWork()` must not sleep the MCU mid-transmit or during the RXPS
   noise-floor window (that window is continuous RX). `getInboundTotal()`,
   `enterDeepSleep()`, and the debug macros were not added. `hasUsbPendingWork`
   and the other ESP32 PowerSaving hooks were not ported.
   Existing `SerialWake` handling in `CommonCLI.cpp` / `ESP32Board.h`
   (`serial.ondemand`) is untouched.

9. **Prefs file layout**
   Stock 1.19 `NodePrefs` has fields PS18's base does not (`ro_password`, GPS
   period / fence / first-fix / guard, signed TX power). RXPS is appended at
   the end of `RadioPrefs::structure()`: `rxps_en`, `rxps_rx_us`,
   `rxps_sleep_us`, `rxps_level`, `rxps_preamble`. `ConfigSerializer` matches
   by name, so a shorter stock 1.19 `prefs.json` leaves the missing keys at
   the constructor defaults. The legacy `/com_prefs` binary loader was not
   extended (PS18 did not extend it either); an upgrade from that file also
   keeps the constructor defaults.
   The repeater constructor sets `enabled=1`, `level=11` (lean), `preamble=16`
   before `loadPrefs`, so an upgrade whose file has no `rxps_*` keys gets
   that default. A file that already has the keys wins.
   Room server and sensor share this `NodePrefs`. Their default stays off
   (`enabled=0`). They do call `applyRxPowerSaving` on boot and when temporary
   radio params are applied, so a saved `set radio.rxps` comes back after
   reboot. Companions were not changed; their prefs have no RXPS object, and
   `radio.rxps` replies `Error: unsupported`.

10. **`set af` / `set dutycycle` NaN guard, and signed TX power**
    Stock 1.19 rejects non-numeric text before `strtof` (`looksLikeANumber`)
    because nRF `-ffast-math` folds NaN checks away. PS18's copies of those
    commands do not. Left the stock checks in place.
    `CommonRadioPrefs::getTxPower` stays `int8_t` (stock signed-TX-power fix).
    PS18's header still says `uint8_t`.
    The RXPS timing recalc is inserted only into the stock `set radio`
    success path. If the new SF/BW cannot arm the saved level, the reply is
    `OK - reboot to apply; RXPS continuous: invalid timing` and the radio is
    put in continuous RX immediately.

11. **`get cad` busy counter**
    PS18 prints `radio_driver.getCADBusyCount()` from `get cad`. Not ported,
    so that CLI line stays stock. The counter still exists on the wrapper
    (`getCADBusyCount()`).

12. **TCXO delay on every SX1262 init**
    No textual conflict: stock `CustomSX1262.h` matched `81dbae59`.
    `begin()` now writes `MC_TCXO_DELAY_US` (1600, from `arduino_base`) and
    recalibrates, including when RXPS is off. That is the PS18 behaviour and
    is what makes the sleep floor match the part. RadioLib's own default is
    5000 µs. A board can override the macro in its own `build_flags`.

## Not ported

BLE tuning, companion prefs/UI, `UITask`, ESP32 `PowerSaving` (`hasUsbPendingWork`,
USB-CDC sleep, reboot interval), buzzer, e-ink, Heltec RC52, GPS power
profiles, and the LR1110/LR2021 duty-cycle edits above.
