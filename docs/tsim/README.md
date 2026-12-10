# T-SIM section: LilyGO T-SIM7672G + Heltec V3

This section covers the T-SIM setup: a Heltec V3 MeshCore repeater with a LilyGO T-SIM7672G next to it. The T-SIM gives the repeater an LTE link for telemetry, settings, the CLI and over-the-air firmware updates through [tsim-remote-updater](https://github.com/just-stuff-tm/tsim-remote-updater).

For the release files built for this setup, see the [firmware section](../firmware/README.md). For the project overview, see the [main README](../../README.md).

## How the pieces fit

- **Heltec V3** runs this fork's repeater firmware (`Heltec_v3_repeater` or the screenless `Heltec_v3_repeater_headless`) with power saving on.
- **LilyGO T-SIM7672G** runs [tsim-remote-updater](https://github.com/just-stuff-tm/tsim-remote-updater). It talks to the Heltec over the Heltec's serial console (UART0, 115200 baud) and to a web dashboard over LTE.
- The T-SIM installs Heltec firmware over the air. It always uses the `Heltec_v3_repeater…-upgrade.bin` file (never `-freshInstall-merged`), so the node keeps its identity and settings. By default it installs `Heltec_v3_repeater_headless-…-upgrade.bin`; stock MeshCore is the other choice.

## Serial on demand (`serial.ondemand`)

With power saving on, the ESP32 light-sleeps between radio work, which would normally make the serial CLI deaf. `serial.ondemand` fixes that for a T-SIM (or any other controller) on the serial line:

- On an ESP32 whose console is UART0 (not native USB CDC), UART0 RX wakes the chip from light sleep, and the board stays awake for 15 seconds after the last byte. Heltec V3 is that case.
- `set serial.ondemand on|off` (default **on**, stored in NVS, kept across reboots and updates) and `get serial.ondemand`.
- The byte that wakes the board is lost. Send a bare CR or LF, wait about 100 ms, then send the command.
- The stay-awake timer measures elapsed time, so it keeps working after 24.8 days of uptime.
- On any other board, `set` returns `Error: not needed on this board (serial is always serviced)` and `get` prints `> on (always)`.

Source: `src/helpers/SerialWake.*`, with hooks in `ESP32Board.h` and `CommonCLI.cpp`.

## Screenless Heltec V3 builds

`Heltec_v3_repeater` keeps the OLED. `Heltec_v3_repeater_headless` is the screenless repeater: the OLED is held in reset from boot to save power. The same headless variant exists for the room server and the USB and BLE companion radios (`Heltec_v3_room_server_headless`, `Heltec_v3_companion_radio_usb_headless`, `Heltec_v3_companion_radio_ble_headless`). Source: `variants/heltec_v3_headless`.

## Wiring

| Link | From (Heltec V3) | To (T-SIM7672G) | Notes |
|---|---|---|---|
| Serial (CLI, telemetry, updates) | TX (GPIO43) | RX (GPIO41) | 115200 baud |
| Serial (replies) | RX | T-SIM TX | 115200 baud |
| Wake pulse (`tsim wake`) | TX (GPIO43) through a 1N5817 diode | GPIO6 | 100 nF from GPIO6 to ground, GPIO6 internal pull-up; the T-SIM wakes on GPIO6 going low |

Check the T-SIM side of the wiring (including any reset/power lines the T-SIM firmware drives) against the [tsim-remote-updater](https://github.com/just-stuff-tm/tsim-remote-updater) docs for the T-SIM firmware version you run.

## `tsim wake` and `tsim last`

Wake a sleeping T-SIM from the Heltec and send it a command. Works over the serial CLI or remote admin, on an ESP32 whose console is UART0 (Heltec V3), with `serial.ondemand` on or off.

> Availability: these commands are in the source on the default branch and in the `MeshCore-TSim-Powersaving18.1` release builds. The `18.2` release and the stock 1.19 serial prereleases were built without them; check the release notes of the build you flash.

`tsim wake [status|modem_reset|<word>]`

1. Flushes the console, then inverts UART0 TX inside the UART (`uart_set_line_inverse`) three times for 20 ms, with 100 ms between pulses. The pin stays on the UART (GPIO43 on Heltec V3), so the console keeps working.
2. Replies at once, for example `OK - tsim wake STATUS seq 4711: woke, sending; result in ~8 s (tsim last)`. The `~8 s` is the 1 s boot wait plus five tries at 1.5 s. The sequence number is the one for this attempt.
3. After 1 second a task sends `@TSIM <CMD> <seq>` every 1.5 s, up to 5 times, until the T-SIM answers `@TSIM ACK <seq>`. That answer is taken silently (no reply line). The board stays out of light sleep until the attempt finishes.
4. Prints `TSIM-WAKE: <CMD> seq <n>: ACK after <ms> ms (<sent> sent)`, or `TSIM-WAKE: <CMD> seq <n>: no ACK after 5 tries (T-SIM asleep, wire, or old firmware)`. The time and the send count are measured.

`tsim last` prints that same line, prefixed with `> `. While a wake is still running it prints `> (running) ` and the last result (or `none yet` if nothing has finished). On a board whose console is not UART0, `tsim wake` returns `Error: tsim wake needs an ESP32 with the serial console on UART0` and `tsim last` prints `> n/a`.

The command word: a bare `tsim wake` sends `WAKE`; `status` sends `STATUS`; `modem_reset` sends `MODEM_RESET`. Any other word of letters, digits, and `_`, up to 15 characters, is sent in upper case. The T-SIM allowlist decides which words it accepts. The sequence number starts at a random value at boot and then counts up. A second `tsim wake` while one is running returns `Error: tsim wake already running (tsim last)`.

The repeater echoes serial input, so the T-SIM sees its own `@TSIM ACK` come back and must ignore that echo.

On the T-SIM, [tsim-remote-updater](https://github.com/just-stuff-tm/tsim-remote-updater) [v1.7.7](https://github.com/just-stuff-tm/tsim-remote-updater/releases/tag/v1.7.7) or newer answers these frames: `WAKE` leaves the modem asleep, `STATUS` sends a status report, `MODEM_RESET` runs modem recovery, and a pulse with no frame is ignored. T-SIM firmware through v1.7.6 treats the GPIO6 pulse as a Heltec reboot and ignores `@TSIM` frames. Install v1.7.7 or newer from the dashboard (**Update T-SIM firmware**) before using `tsim wake`.

Build-time knobs, with their defaults: `TSIM_WAKE_PULSES` 3, `TSIM_WAKE_LOW_MS` 20, `TSIM_WAKE_GAP_MS` 100, `TSIM_WAKE_BOOT_MS` 1000, `TSIM_WAKE_RETRY_MS` 1500, `TSIM_WAKE_TRIES` 5.

**Field note:** if `tsim wake` always reports `no ACK` and the T-SIM sees no GPIO6 pulses, check the wake wire and diode first. A broken wake wire cannot be fixed remotely.

## Flashing a Heltec V3 for this setup

- Over LTE: use the T-SIM dashboard (Heltec update). It uses the `-upgrade.bin` file and keeps identity and settings.
- Over USB: <https://flasher.meshcore.io> (Chrome or Edge) → **Custom Firmware** → pick the file → **Flash**. `-upgrade.bin` keeps identity and settings; `-freshInstall-merged.bin` erases them.

After flashing (serial console at 115200 baud, or remote admin): `powersaving on` if it is not already on, then `get serial.ondemand` should answer `> on`.
