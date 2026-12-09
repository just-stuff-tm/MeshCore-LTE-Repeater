# MeshCore-TSim-Powersaving-Stock1.19.0-Serial (pre-release)

> ⚠️ **Not tested on hardware yet.** These builds compile, but none has run on a real Heltec V3. Bench-test before putting one on a remote site. Pre-release: MeshCore-TSim-Powersaving18.2 stays the Latest release.

Base: stock MeshCore **v1.19.0** (meshcore-dev/MeshCore tag `repeater-v1.19.0`), Heltec V3 repeater only. No EasySkyMesh changes, apart from the duty-cycle code in build B.

## Two builds
| Build | Branch / commit | What it is |
|---|---|---|
| **Serial** | `stock-1.19.0-serial-only` @ 320bbc36 | stock 1.19.0 + serial on demand, `powersaving` on by default. No radio duty cycle. |
| **Serial + DutyCycle** | `stock-1.19.0-serial` @ d569fdf6 | the Serial build + SX1262 receive duty cycle (`radio.rxps`), default level 11 `lean`. |

Each build comes as `Heltec_v3_repeater` (with OLED) and `Heltec_v3_repeater_headless` (no OLED, display held in reset), each in two files:
- `…-upgrade.bin`: update an existing node and keep its identity (flasher.meshcore.io → Custom Firmware, or OTA).
- `…-freshInstall-merged.bin`: fresh install at 0x0. **Erases identity and settings.**

## Defaults
- `powersaving`: **on** (stock default is off). ESP32 light sleep starts 2 minutes after boot.
- `serial.ondemand`: **on**. A byte on UART0 wakes the ESP32, and the board stays awake 15 s after the last byte. A controller such as the LilyGO T-SIM sends a bare CR, waits about 100 ms, then sends the command. Commands: `get serial.ondemand`, `set serial.ondemand on|off`.
- DutyCycle build only: `radio.rxps` **on, level 11 (lean), 16-symbol profile**. Fallback: `set radio.rxps level 5` (EasySkyMesh's timing), or `set radio.rxps off` for continuous RX. On radios other than the SX1262 it stays in continuous RX.

## Expected idle current (Heltec V3, estimates, not measured)
- Serial: about **9 mA**, the same as stock `powersaving on` (IoTThinks measured this with the same sleep code). Serial wake adds nothing while the serial line is quiet.
- Serial + DutyCycle, level 11 lean: about **7.3 mA**. The radio averages about 3.6 mA instead of 5.3 mA in continuous RX, and listens about 66% of the time.
- For comparison, EasySkyMesh's level 5 timing is about 7.7 mA (radio about 4.0 mA).

## Duty-cycle timing (US preset 910.525 MHz / SF7 / BW62.5 / CR5)
- Symbol time: 2.048 ms.
- Assumed sender preamble: **16 symbols**, because stock MeshCore up to 1.15 sends 16. 1.16+ sends 32 at SF≤8.
- Sleep phase: 9.835 ms total (4.80 symbols). That includes 2.6 ms for the TCXO and PLL to start back up.
- RX window: 19.02 ms (9.29 symbols).
- Assumed capture (measured on SX1262 by EasySkyMesh, not by the datasheet): the radio needs about 6 symbols to latch a preamble when a window opens, or about 2 symbols before a window closes.
- Worst case, a preamble starts just under 2 symbols before a window closes. 16 − 2 − 4.80 = **9.2 symbols** are left when the next window opens, a **3.2-symbol** margin over the 6 needed. A window opening onto a preamble has 9.29 − 6 = **3.3 symbols** of margin.
- Header timeout: covered by EasySkyMesh's measured SX1262 post-preamble timer handling, the same mechanism that already covers 32-symbol senders.
- Level 11 keeps level 5's sleep and only drops level 5's datasheet "2R+S" window padding.
- Caveat: under the strict datasheet assumption (8 contiguous symbols inside one window), no duty-cycle setting is guaranteed lossless against 16-symbol senders. If you see missed packets, use `set radio.rxps off`.
- Settings that are **not** lossless here:
  - levels 7, 8 and `max`: margin below 2 symbols
  - 9 / `overdrive`: no margin
  - 10 / `riskyWorkingMax`: drops some packets by design
  - any `preamble 32` profile: misses senders on stock 1.15 and older
- Full table: docs/rxps-us-timing.md. Port notes: docs/rxps-port-notes.md.

## After flashing
`get radio` (should show 910.525,62.5,7,5), `powersaving`, `get serial.ondemand`, and `get radio.rxps` on the DutyCycle build.

Remote update over LTE: https://github.com/just-stuff-tm/tsim-remote-updater
