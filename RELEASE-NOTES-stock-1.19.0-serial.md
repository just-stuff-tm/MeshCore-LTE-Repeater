# DRAFT – Stock MeshCore 1.19.0 + serial on demand (+ optional RXPS) for Heltec V3 repeater

Base: meshcore-dev/MeshCore tag repeater-v1.19.0. Not published. Not hardware-tested.

## Variant A – `stock-1.19.0-serial`
- Only addition: `serial.ondemand` (from MeshCore-TSim-Powersaving ps18-serial). While `powersaving on`
  light-sleeps the ESP32, UART0 RX wakes it; it stays awake 15 s after the last byte.
  Controllers (LilyGO T-SIM) send a bare CR, wait ~100 ms, then the command.
- `set serial.ondemand on|off`, `get serial.ondemand` (NVS, default **on**).
- Stock `powersaving` default is unchanged (**off**). Run `powersaving on` once (takes effect after 2 min).
  Optional build flag `-D POWERSAVING_DEFAULT_ON` (not set in these builds) defaults it on for fresh installs.
- Extra env `Heltec_v3_repeater_headless` (no OLED, display held in reset).

## Variant B – `stock-1.19.0-serial-rxps`
- Variant A + EasySkyMesh PS18 RXPS (SX1262 receive duty cycle, `get/set radio.rxps`).
- Default: **on, level 5, preamble profile 16** (PS18 used level 6). Lossless by design for the US preset
  (910.525/SF7/BW62.5/CR5) against senders using a 16-symbol preamble (stock ≤1.15) and 32 (stock ≥1.16).
  Timing math: docs/rxps-port-notes.md and docs/rxps-us-timing.md.
- Do not use levels 9/10 (overdrive/riskyWorkingMax) or the 32-symbol profile on a mixed-version US mesh.

## Files
`<env>-<version>-upgrade.bin` (OTA / app update), `<env>-<version>-freshInstall-merged.bin` (flash at 0x0).
