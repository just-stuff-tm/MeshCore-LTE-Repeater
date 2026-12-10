# RAK section: RAK4631 + RAK5860 (Quectel BG77) LTE repeater

> **Status: in development.** The RAK LTE repeater firmware is being built on the `rak-lte-repeater` branch, which has not been pushed to this repo yet. There is **no published release** for it. The branch and a release will be added here when they are ready. Until then, the plain `RAK_4631_repeater` builds in the [firmware section](../firmware/README.md) are ordinary MeshCore repeaters with no LTE support.

This section covers a MeshCore repeater on a RAK4631 (nRF52840 + SX1262) WisBlock core with a RAK5860 LTE-M/NB-IoT + GNSS module (Quectel BG77) in the IO slot. The repeater uses the modem to check in over LTE. The build environment is `RAK_4631_repeater_lte`; the stock `RAK_4631_repeater` environment is unchanged.

For the project overview, see the [main README](../../README.md).

## Hardware notes (verified on the bench)

- **Antennas on the RAK5860:**
  - **J1** is the **main LTE antenna**. It is the lower U.FL socket, next to the bottom screw hole.
  - **J2** is **GNSS**. It is the upper U.FL socket, next to the LEDs.
- **A battery is required.** USB power alone is not enough for the modem. Connect a 1S Li-ion battery before running any LTE command.
- A SIM is **not** needed for `lte test` or `lte gps`. It is needed to attach to the network and check in.

### Pin map

| Signal | nRF52840 pin | Notes |
|---|---|---|
| Modem serial (Serial1) | TX P0.16 / RX P0.15 | 115200 baud |
| WIS_PWRKEY | IO1 / P0.17 | Active high |
| GNSS antenna bias (3V3_S) | IO2 / P1.02 | Powers the active GNSS antenna on J2 |

## LTE CLI

Over the serial console (115200 baud) or remote admin. `lte help` lists everything.

| Command | What it does |
|---|---|
| `lte help` | List the LTE commands |
| `lte test` | Non-blocking modem self-test: power on, `AT`, IMEI, modem firmware, SIM and network state, then power off. `lte test scan` adds an operator scan (`AT+COPS=?`, about 180 s, needs the LTE antenna) |
| `lte gps` | GNSS fix test. Turns on the J2 antenna bias (IO2) and waits up to about 120 s for a fix. Needs a GNSS antenna on J2 and a view of the sky |
| `lte status` | Mode, interval, whether check-in is configured, last result and its age, failures and next try, modem power, signal, battery. Never prints secrets |
| `lte at <cmd>` | Send a raw AT command. The modem stays on for 120 s of idle, then powers off |
| `lte at! <sec> <cmd>` | Raw AT command with its own timeout (1–180 s) |
| `lte off` | Power the modem off now |
| `lte abort` | Stop a running test, check-in, GPS test or AT session and power off |
| `lte checkin` | Queue one HTTPS check-in now (refused if not configured or busy) |
| `set lte.url <url>` | Check-in server URL |
| `set lte.id <id>` | Device id for the check-in server |
| `set lte.token <token>` | Device token. `get lte.token` only prints `(set)` or `(empty)`, never the value |
| `set lte.apn <apn>` | Carrier APN. Default `hologram` |
| `set lte.interval <sec>` | Check-in interval, 60–604800 s. Default 3600 s (60 min) |

Defaults:

- Check-in mode is **periodic**, every **60 minutes**. The modem stays off between check-ins.
- APN is `hologram`. Change it for another carrier.
- Until `lte.url`, `lte.id` and `lte.token` are all set, check-in is "not configured" and the modem stays off.

## Radio settings on this fork

The usual MeshCore repeater settings apply. Two names differ on this fork:

- `set path.hash.mode 1` turns on 2-byte path hashes (the hash size is mode + 1).
- `set multi.acks 1` turns on multi-ack.

Example for the USA/Canada preset: `set radio 910.525,62.5,7,5`, then `reboot`. Check with `get radio`, `get path.hash.mode` and `get multi.acks`.

## Updates

### Repeater firmware OTA (planned, not done)

The RAK4631 has a single application bank, so the current firmware cannot update itself over LTE. The plan:

- Add a **RAK15001** flash module (GD25Q16, 2 MB SPI flash) in WisBlock sensor slot **A or B** to stage the new image. One module is enough.
- Use a **forked bootloader** that copies the staged image into place.

This is not implemented yet. Until it is, flash the RAK over USB (double-tap reset and copy the `.uf2` onto the drive, or use the `.zip` DFU package with <https://flasher.meshcore.io>).

### BG77 modem firmware

The BG77 updates its own firmware through **Quectel DFOTA** (`AT+QFOTADL`), using delta packages supplied by Quectel. This does not need the RAK15001 or the forked bootloader.

## Known limits of the bench build

- The bench build does not check the server's TLS certificate. Use it only against a server you trust; this will change before a release.
- SMS wake is compiled out.
