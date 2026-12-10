# Web flasher and release pipeline: plan

Status: first version built on branch `web-flasher` (this PR). Nothing is deployed. No Cloudflare
project exists yet. This document is the plan, the architecture as built, and the list of things
that still need a decision or a real board.

Related: PR #2 (`docs-sections`) adds `docs/tsim`, `docs/rak` and `docs/firmware`. This branch is
based on `tsim` and only adds new paths (`flasher/`, `docs/web-flasher/`, `tools/web-flasher/`,
`.github/workflows/release.yml`), so it does not conflict with that PR in either merge order.

## 1. Goal

One place to get the firmware for the MeshCore LTE repeater boards:

* a **web flasher** (a static site) for first flashes and USB recovery, run from the browser,
* **signed LTE update files** that the devices fetch themselves (`lte update check|start`),
* a **release pipeline** that builds every board, signs, and publishes both from one git tag.

After the first flash, devices update over LTE or by mesh command. The flasher is for the first
install and for recovery, and it is the only recovery path if an LTE update loses power halfway
(the RAK bootloader is never touched, so USB always works).

## 2. Architecture

```
git tag  lte-vX.Y.Z[-n]
   |
   v
GitHub Actions  release.yml
   |-- test        : node tests (DFU encoder vs adafruit-nrfutil), python tests, index tool
   |-- build (matrix of boards)
   |       RAK4631 + RAK5860  : pio run -e RAK_4631_repeater_lte  -> .bin .zip(DFU) .uf2
   |       T-SIM7670G/7672G   : assets from the tsim-remote-updater release (ESP32-S3 images)
   '-- publish
           1. sign OTA manifest(s) (ed25519), verify with the public key
           2. tools/make-firmware-index.py -> site/firmware/index.json + hashed files
           3. copy flasher/ -> site/
           4. validate (tools/web-flasher/validate-index.mjs)
           5. GitHub *draft* release (human publishes)
           6. optional Cloudflare Pages deploy (off unless PAGES_DEPLOY == 'true')

Cloudflare Pages site  https://<site>/
   /                               the web flasher (flasher/)
   /firmware/index.json            boards, versions, files, sizes, sha256
   /firmware/<board>/<ver>-<build>/<file>      firmware files, same origin as the page
   /ota/<board>/latest.manifest    signed manifest the devices poll (stable)
   /ota/<board>/<ver>-<build>.manifest   immutable per-version manifests

Browser  --Web Serial-->  board          (flash, then configure over the same USB port)
Device   --HTTPS (BG77)-> /ota/...      (lte update check / start)
```

Repository layout (the repo root stays the MeshCore firmware tree, so upstream merges stay easy):

```
src/ variants/ examples/ ...        firmware (existing; RAK 1.19 code arrives via the rak-lte-1.19 branch, see 8)
flasher/                            static site (plain HTML/JS/CSS, vendored esptool-js)
  index.html  css/  js/  vendor/  _headers  boards.json
  test/                             node:test unit tests + byte-exact fixtures
  firmware/                         NOT in git: built by CI / preview.sh
docs/web-flasher/PLAN.md            this file
docs/tsim docs/rak docs/firmware    from PR #2
tools/make-firmware-index.py        builds firmware/index.json from release assets
tools/web-flasher/                  preview, headless check, test runner, nrfutil vector generator
tools/rak-lte/                      OTA signing tools (arrive with rak-lte-1.19)
.github/workflows/release.yml       DRAFT tag-triggered pipeline
```

### 2.1 Why the firmware is served from the Pages site and not from GitHub releases

A browser page may only read a cross-origin response if the server sends CORS headers. GitHub
release asset downloads (a redirect to `objects.githubusercontent.com`) do not send
`Access-Control-Allow-Origin`, so `fetch()` from the flasher page fails. A proxy would add a moving
part. Serving the files from the same origin as the page removes the problem, lets the page
verify them against the same-origin `index.json`, and lets the CSP stay `connect-src 'self'`.

The same site also serves the manifests and `.bin` images the LTE devices download, so first
flash and LTE updates come from one place and are signed by one key.

Pages deploys replace the whole site, so the publish job re-downloads every file listed in the
live `index.json` (and the per-version OTA manifests) with `tools/web-flasher/carry-previous.py`,
checks each size and sha256, and puts them in the new deploy. A prune policy can come later. Limits: 25 MiB per file, 20,000 files per deployment. The images
are about 0.5 to 0.6 MB each, so this is far below the limits; R2 is the escape hatch later.

### 2.2 `firmware/index.json` (schema 1)

```json
{
  "schema": 1,
  "generated": "2026-12-10T06:00:00Z",
  "ota_pubkey": "<64 hex, optional, prefilled in the setup form>",
  "boards": [
    {
      "id": "rak4631-rak5860-lte",
      "name": "RAK4631 + RAK5860 (BG77 LTE)",
      "method": "nrf52-dfu",
      "versions": [
        {
          "version": "v1.19.0", "build": "be423d5f", "released": "2026-12-10",
          "channel": "stable", "notes_url": "https://...",
          "files": [
            {"role": "dfu-zip", "name": "RAK4631_repeater_lte_v1.19.0-be423d5f.zip",
             "path": "rak4631-rak5860-lte/v1.19.0-be423d5f/RAK4631_repeater_lte_v1.19.0-be423d5f.zip",
             "size": 498291, "sha256": "..."}
          ]
        }
      ]
    },
    {"id": "tsim7672g", "method": "esptool", "versions": [{"files": [
      {"role": "bootloader", "offset": "0x0"}, {"role": "partitions", "offset": "0x8000"},
      {"role": "boot_app0", "offset": "0xe000"}, {"role": "app", "offset": "0x10000"}]}]}
  ]
}
```

`path` is relative to `/firmware/`. The page refuses to flash a file whose size or SHA-256 does not
match the index. (The index and the files come from the same origin, so this catches truncated or
corrupted downloads and a mismatched deploy. It does not protect against a compromised Pages
account; the OTA path has its own signature for that, see 6.)

### 2.3 What the flasher does

**RAK4631 + RAK5860** (the sequence that works on the bench with `adafruit-nrfutil`):

1. Open the port at 1200 baud, assert DTR, drop DTR, close. The board reboots into the Adafruit
   bootloader (USB 239a:002a) and the serial port re-enumerates.
2. Re-select the port (the browser may need a new permission grant because the USB device
   re-enumerated; the page polls `navigator.serial.getPorts()` and falls back to a
   **Reconnect** button).
3. Speak the Adafruit serial DFU protocol at 115200 (`flasher/js/dfu.js`): SLIP-framed HCI packets
   (start, init packet, 512-byte data packets, stop), with nrfutil's erase and page-write pacing,
   application only, single bank. About 30 s. Settings are preserved.
4. Wait for the board to come back as the repeater and run the setup form over the same USB
   connection (name, radio preset, admin password, OTA URL and public key, then the modem
   self-test).
5. Fallback with no Web Serial: download the `.uf2`, double-tap reset, drag it onto the drive.

**T-SIM (ESP32-S3)**: esptool-js (vendored, pinned 0.7.1) writes bootloader 0x0, partitions
0x8000, boot_app0 0xe000 and the app at 0x10000. The T-SIM is configured through the dashboard
Worker, so there is no setup form for it.

### 2.4 Tests

* `flasher/test/dfu.test.mjs`: the JS encoder's output is compared byte for byte, frame for frame,
  with what the real `adafruit-nrfutil` transport writes. `tools/web-flasher/gen-dfu-vectors.py`
  runs nrfutil's own `DfuTransportSerial` against a fake serial port and records every write and
  every sleep. The committed fixture is a small synthetic image that contains every byte value,
  including the SLIP escapes 0xC0 and 0xDB. The same check also passes on the real
  `RAK4631_repeater_lte_v1.19.0-be423d5f.zip` (976 frames, 497,812 byte app).
* CI regenerates the fixture with the pinned nrfutil and fails if it drifts.
* Pure-logic modules (setup command builder and validation, index loading, CLI framing) have unit tests.
* A headless Chrome check loads the page from a local server, fails on any console error or CSP
  violation, and checks the sha256 refusal on a corrupted index.
* Local preview: `tools/web-flasher/preview.sh` (wrangler Pages dev, or a tiny node server).

## 3. Release pipeline

* **Tag**: `lte-v<upstream>-<n>` for example `lte-v1.19.0-1`. (A different prefix from the
  existing `MeshCore-TSim-Powersaving*` tags so nothing old triggers it.)
* **Build**: one matrix entry per board env. Each entry names its source ref, because the RAK
  firmware is 1.19-based and the T-SIM/Heltec fork on `tsim` is 1.18-based (see 8).
* **Sign**: `tools/rak-lte/make-ota-manifest.py <bin> --board ... --version ... --build ... --url
  https://<site>/firmware/<board>/<ver>-<build>/<bin> --key <seed>` writes the manifest
  (ed25519 over the canonical message). The pipeline verifies it with the public key before
  publishing, writes `ota/<board>/<ver>-<build>.manifest`, and copies the same bytes to
  `ota/<board>/latest.manifest` (the signature covers the versioned URL inside, so `latest` needs
  no second signature).
* **Index**: `tools/make-firmware-index.py` copies the files into
  `firmware/<board>/<ver>-<build>/`, computes size and sha256, and merges with the previous
  `index.json`.
* **Publish**: GitHub draft release with all files, then (only when `PAGES_DEPLOY == 'true'`)
  `wrangler pages deploy`. The workflow uses repo secrets/variables by name only:
  `OTA_SIGNING_KEY` (secret), `OTA_PUBKEY`, `FLASHER_SITE`, `PAGES_PROJECT`, `PAGES_DEPLOY`,
  `TSIM_RELEASE_TAG` (variables), `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (secrets).
  No account id, token or host is in the repo.
* `workflow_dispatch` with `dry_run=true` signs with a throwaway key and never deploys or releases.

The workflow is a **draft**: it is not expected to pass until the RAK source branch is in the
repo (see 8) and the variables above are set.

## 4. LTE OTA manifest URLs the devices use

| Purpose | URL | Device setting |
|---|---|---|
| Latest stable | `https://<site>/ota/rak4631-rak5860-lte/latest.manifest` | `set lte.ota.url ...` |
| Pin a version | `https://<site>/ota/rak4631-rak5860-lte/v1.19.0-be423d5f.manifest` | same |
| Image named in the manifest | `https://<site>/firmware/rak4631-rak5860-lte/v1.19.0-be423d5f/<bin>` | `url=` line, signed |
| Later: beta | `https://<site>/ota/rak4631-rak5860-lte/beta.manifest` | same, with a beta key |

The setup form prefills `set lte.ota.url` with the first row when the page is served over HTTPS,
and `set lte.ota.pubkey` from `ota_pubkey` in `index.json`. Both fit within the CLI limits
(`https` only, manifest at most 1 KB).

## 5. Browser support

| Browser | Status |
|---|---|
| Chrome, Edge, Opera, Brave on desktop (Windows, macOS, Linux, ChromeOS) | Supported (Web Serial) |
| Chrome for Android 148+ | Web Serial for wired USB shipped in 148 (May 2026), but it needs system support that arrives with Android 17, and it is not tested here. esptool-js also ships a WebUSB path for ESP32. Mark experimental. |
| Firefox, Safari (desktop and iOS) | Not supported (no Web Serial). Use the UF2 drag-and-drop download for the RAK, or a desktop Chrome/Edge. |

Web Serial needs a secure context (HTTPS or localhost), which Pages provides. The page checks for
`navigator.serial` and `crypto.subtle` and says what to do instead.

Linux note: the user needs permission on `/dev/ttyACM*` (dialout/uucp group). ModemManager can
grab the port on some distros; mention it in the page help.

## 6. Security work needed before a public release

1. **Production signing key, kept offline.** Today's key is a throwaway test key. For stable
   releases, generate a new key on an offline machine (`tools/rak-lte/ota-keygen.py`), keep the
   seed offline, and sign manifests there: CI builds the images and the unsigned canonical
   message, the owner signs the manifest locally (a one-line command), and the publish step takes
   the signed manifest. Recommended split: a **beta key** in the CI secret `OTA_SIGNING_KEY`
   (convenient, lower trust, set on beta devices) and a **stable key** offline. Devices hold one
   public key (`set lte.ota.pubkey`), so a beta device and a stable device are separated by key
   as well as by manifest URL. Rotation = `set lte.ota.pubkey` on each device while it still
   trusts the old path, so document a rotation step before first public use.
2. **Rollback protection.** Today the device installs any validly signed image whose hash differs
   from the running one, so an old signed build (or a replayed old manifest) can be installed.
   Plan: add a signed monotonic `seq=<uint32>` line to the manifest (canonical message
   `rak-lte-ota-v2`), keep the highest installed `seq` in device settings, and refuse
   `seq <= stored`. Needs a firmware change in the 1.19 RAK tree, `make-ota-manifest.py`,
   and the native test. Release `seq` comes from the tag counter.
3. **TLS certificate checking on the BG77.** The BG77 is currently at `seclevel 0`, so it completes
   TLS with any peer. The signature stops a forged or edited image, but with no cert check an
   on-path attacker can still (a) read and steal the device check-in token (`lte.token`), (b)
   replay an older signed manifest (see 2), or (c) just block updates, and nothing authenticates
   the host the device thinks it is talking to. Plan: load a CA root (the root(s) that sign the
   Pages and Worker hostnames, with a fallback) into modem storage, set the SSL context to
   server-auth with that CA, and make a failed verify a hard failure with a clear `lte last`
   message. Include a CA-bundle update path via the same signed OTA mechanism, because roots
   expire. Check the BG77 firmware revision supports the chosen cipher suites and TLS 1.2 SNI.
4. **The web page itself.** Strict CSP (no inline script, `connect-src 'self'`, no third-party JS),
   esptool-js vendored and pinned with its hash recorded, hashes checked before flashing,
   password never logged or stored (only shown masked), Pages deploy token scoped to one
   project. Consider Subresource Integrity or a signed `index.json` later so a compromised Pages
   deploy is detectable by the browser.
5. **T-SIM images must be generic.** The sample T-SIM image used for local preview came from a
   bench build and contains a device name. Release images must have no baked-in device id, key,
   token or Worker URL.
6. **Never commit keys.** Seeds only in the offline machine or the CI secret store. The workflow
   writes the seed to a `umask 077` temp file, masks it, and shreds it.

## 7. Phases

| # | Milestone | Needs | State |
|---|---|---|---|
| 0 | Plan, DFU encoder + tests, static flasher, index tool, draft workflow, preview, headless check | nothing | **this PR** |
| 1 | Hardware test of the RAK flow on the bench RAK (Chrome on the laptop): flash, reconnect, setup form, self-test | the bench board | next |
| 2 | Hardware test of the T-SIM flow (esptool-js) on a spare T-SIM | a T-SIM | next |
| 3 | Push the RAK 1.19 source as a branch, get CI building the RAK env | user yes (push) | open |
| 4 | Create the Pages project and custom subdomain, set repo variables/secrets, first deploy of a beta | user yes (deploy) | open |
| 5 | Rollback protection (`seq`) and production key ceremony | firmware change + offline key | before public |
| 6 | Real TLS verification on the BG77 | firmware change | before public |
| 7 | Public release: stable channel, notes, docs link from the README | 1 to 6 | |
| 8 | Optional: Heltec V3 repeater image via esptool-js; Android Chrome tested; signed `index.json`; observer/MQTT firmware as another board | | later |

## 8. The RAK 1.19 source is not on GitHub yet

The RAK LTE firmware lives only in a local clone (branch `rak-lte-1.19`, commit `be423d5f`, which
is upstream MeshCore v1.19.0 plus the RAK LTE commits). The release pipeline cannot build it until
it is on GitHub. Proposal (needs a yes): push it as a **new branch** `rak-lte-1.19` on
`just-stuff-tm/MeshCore-LTE-Repeater`, not to `tsim` or the default branch, and let `release.yml`
check it out by ref for the RAK matrix entry. The repo's `tsim` branch stays the 1.18-based T-SIM
and Heltec fork, so each board names its own `source_ref` in `flasher/boards.json`.
`tools/rak-lte/` (signing tools) and `docs/rak-lte/` arrive with that branch.

## 9. Open questions

1. **Hostname.** A custom subdomain on one of your domains (for example `flash.<yourdomain>`), or
   the default `<project>.pages.dev`? A custom domain is better because the device manifest URL
   is burned into every deployed RAK, and moving it later means touching every device.
2. **Pages project name** (default suggestion: `meshcore-lte-flasher`).
3. **Repo layout.** Keep the repo root as the firmware tree (recommended, easiest to merge
   upstream), rather than a `firmware/` subfolder as discussed in chat.
4. **Where the T-SIM image is built.** Today the T-SIM updater source is in the separate
   `just-stuff-tm/tsim-remote-updater` repo. This plan pulls its release assets. Alternative:
   move that source here.
5. **Push `rak-lte-1.19` as a branch** (section 8)?
6. **Stable and beta keys** (6.1): one offline key, or beta in CI plus stable offline?
7. **Versioning scheme** for tags and the `seq` counter.
8. **Heltec V3** repeater images in the flasher too (same esptool path, small add)?
9. **First RAK flash and OTA preflight.** The RAK firmware's `lte update` preflight can reply
   `Err - bootloader locks settings; flash once by UF2 to enable OTA`. It is not known yet whether
   a first flash by serial DFU (what this page does) always satisfies that check on a factory-fresh
   RAK4631, or whether the UF2 route is needed in that case. Test on hardware and put the answer on
   the page.
