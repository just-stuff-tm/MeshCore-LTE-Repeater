# MeshCore-LTE-Repeater

MeshCore repeater firmware for LTE-backed repeaters: power saving, plus a serial console that keeps working while the board sleeps (serial on demand), so an LTE controller or modem next to the repeater can manage it remotely.

This repo was previously named `MeshCore-TSim-Powersaving`. Old links redirect here, and release tags and file names keep the old name.

The tree is [EasySkyMesh](https://github.com/IoTThinks/EasySkyMesh) power-saving MeshCore, from [IoTThinks/MeshCore](https://github.com/IoTThinks/MeshCore) branch `PowerSaving-vNN`, plus this repo's changes. Power saving is EasySkyMesh's and is used as shipped. Some builds use stock MeshCore instead (see the firmware section). MeshCore's own docs are at [docs.meshcore.io](https://docs.meshcore.io) and [meshcore-dev/MeshCore](https://github.com/meshcore-dev/MeshCore).

## Sections

| Section | What's in it |
|---|---|
| [T-SIM](docs/tsim/README.md) | Heltec V3 repeater with a LilyGO T-SIM7672G: serial on demand, headless builds, wiring, `tsim wake`, and the [tsim-remote-updater](https://github.com/just-stuff-tm/tsim-remote-updater) dashboard and over-the-air updates |
| [RAK](docs/rak/README.md) | RAK4631 + RAK5860 (Quectel BG77) LTE repeater: antennas, pins, LTE CLI, update plans. In development |
| [Firmware](docs/firmware/README.md) | Every available release and file, which board or setup each is for, and how to flash |

## Boards

[`.github/workflows/easyskymesh-sync.yml`](.github/workflows/easyskymesh-sync.yml) builds environments whose names match `repeater`, `room_server`, or `heltec_v3`:

- **ESP32** (ESP32, ESP32-C3, ESP32-S3)
- **ESP32-C6**
- **nRF52**
- **RP2040**
- **STM32**

Tested: Heltec V3 (with a LilyGO T-SIM7672G). The RAK4631 + RAK5860 LTE build is on the bench. Other boards build from the same source but are untested; reports welcome.

## Features

- **EasySkyMesh power saving.** `powersaving on` turns it on. ESP32 and ESP32-C6 repeaters light-sleep between radio work. nRF52 repeaters sleep whenever they can. On RP2040 and STM32 the flag is stored and `sleep()` does nothing.
- **serial.ondemand.** On an ESP32 whose console is UART0, serial input wakes the board and keeps it awake 15 s after the last byte. Other boards always service serial. Details in the [T-SIM section](docs/tsim/README.md#serial-on-demand-serialondemand).
- **Headless Heltec V3 builds** with the OLED held in reset. See the [T-SIM section](docs/tsim/README.md#screenless-heltec-v3-builds).
- **isReadBusy() serial fixes.** The Ethernet serial path (CH390 and RAK13800) stays busy while a frame is only partly received. RP2040 BLE implements `isReadBusy()`. A `NONE` macro from meshsolar's headers is undefined around `InterfaceType::NONE` so that enum still compiles.
- **`tsim wake` and `tsim last`** for waking a LilyGO T-SIM over the serial line. See the [T-SIM section](docs/tsim/README.md#tsim-wake-and-tsim-last).
- **LTE check-in on RAK4631 + RAK5860** (in development). See the [RAK section](docs/rak/README.md).

## Downloads and flashing

Builds are on [Releases](https://github.com/just-stuff-tm/MeshCore-LTE-Repeater/releases). The [firmware section](docs/firmware/README.md) lists each release, its files and how to flash them.

## How releases are built

[`.github/workflows/easyskymesh-sync.yml`](.github/workflows/easyskymesh-sync.yml) runs from Actions → Run workflow. It reads the newest EasySkyMesh release and the `IoTThinks/MeshCore` `PowerSaving-vNN` branch named in that release. When that branch has moved, [`.tsim/sync.sh`](.tsim/sync.sh) reapplies this repo's changes on it, then the workflow builds the repeater, room server, and Heltec V3 environments (the families in [Boards](#boards)). A manual run leaves a draft unless publish is selected. The daily schedule in the workflow file is commented out. Inputs, the publish checks, and the rest of the flow are in [`.tsim/README.md`](.tsim/README.md).

## License

MIT. The upstream copyright stays in [license.txt](license.txt): Copyright (c) 2025 Scott Powell / rippleradios.com, with the MIT permission text.

## Credits

- **EasySkyMesh** (IoTThinks), <https://github.com/IoTThinks/EasySkyMesh>. Power saving is from that project. Source: [IoTThinks/MeshCore](https://github.com/IoTThinks/MeshCore) `PowerSaving-vNN`.
- **MeshCore** (meshcore-dev/MeshCore), <https://github.com/meshcore-dev/MeshCore>. MIT, [license.txt](license.txt). Docs: <https://docs.meshcore.io>.
