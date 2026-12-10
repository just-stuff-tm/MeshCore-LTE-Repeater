# MeshCore LTE Repeater web flasher

A same-origin page that downloads a release, checks its size and SHA-256, and writes it over USB from the browser. It is the USB recovery path for a RAK4631 that lost its application during an LTE update. The bootloader is never overwritten.

Two boards:

- RAK4631 + RAK5860 (BG77 LTE), Adafruit nRF52 serial DFU, plus a UF2 drag-and-drop fallback.
- LilyGO T-SIM7670G / T-SIM7672G (ESP32-S3), via the vendored esptool-js bundle.

Chrome and Edge on desktop work. Firefox and Safari do not provide Web Serial. Android Chrome is experimental and untested in this first version. The RAK UF2 download works in any browser.

## Run it locally

From the repository root:

```sh
tools/web-flasher/preview.sh
```

That stages sample firmware into `flasher/firmware/` (git-ignored) and serves the page at <http://127.0.0.1:8788/>. It uses `wrangler pages dev` only when wrangler is already installed and can run offline. Otherwise it uses `tools/web-flasher/serve.mjs`. It does not log in and it does not deploy.

Sample paths can be overridden with `RAK_ZIP`, `RAK_UF2`, `RAK_BIN`, `RAK_MANIFEST`, `TSIM_BOOTLOADER`, `TSIM_PARTITIONS`, `TSIM_BOOT_APP0`, and `TSIM_FIRMWARE`.

```sh
tools/web-flasher/preview.sh --stage-only   # write flasher/firmware/ and stop
tools/web-flasher/run-tests.sh               # unit tests, DFU vectors, headless Chrome
```

`run-tests.sh` regenerates the synthetic DFU fixture with `/workspace/mcl-web-flasher-venv/bin/python` when that interpreter exists, and runs the headless check when `/usr/bin/google-chrome` exists.

## File map

| Path | Role |
| --- | --- |
| `index.html`, `css/flasher.css`, `js/app.js` | The page. No framework, no bundler, no CDN. |
| `js/browser-support.js` | Web Serial and `crypto.subtle` check. |
| `js/firmware-index.js` | Parse `firmware/index.json`, pick the default version, build safe URLs. |
| `js/sha256.js`, `js/download.js` | Stream a file and refuse it when the size or SHA-256 does not match. |
| `js/rak-flow.js`, `js/dfu.js`, `js/zip.js` | 1200-baud touch, DFU unzip, serial DFU. |
| `js/esp-flow.js`, `vendor/esptool-js/bundle.js` | ESP32-S3 flash. The bundle is esptool-js 0.7.1. |
| `js/serial-cli.js`, `js/setup.js`, `js/selftest.js` | RAK CLI after flashing. |
| `js/ports.js`, `js/errors.js` | Port polling and the messages shown for a cancelled picker, a busy port, or no bootloader ack. |
| `boards.json` | Board ids, methods, and the filename globs the index tool matches. |
| `_headers` | Cloudflare Pages security and cache rules. |
| `../tools/make-firmware-index.py` | Copy a release into `firmware/<board>/<version>-<build>/` and merge `index.json`. |
| `../tools/web-flasher/validate-index.mjs` | Check that every indexed file exists and matches its size and SHA-256. |
| `../.github/workflows/release.yml` | Draft tag pipeline. It does not deploy unless `PAGES_DEPLOY` is `true`. |

`firmware/` is generated. It is not part of the source tree.

## Add a board

1. Add an object to `boards.json`: `id`, `name`, `method` (`nrf52-dfu` or `esptool`), and `roles`. Each role has a `glob`. An esptool image also has an `offset` such as `"0x10000"`. Set `"required": false` only for a file the release may omit.
2. Put the release files in one directory. Names must be a single path component and must match exactly one file per role. The RAK globs are broad (`*.bin`, `*.uf2`), so index one board at a time with `--board`.
3. Run `tools/make-firmware-index.py --boards flasher/boards.json --board <id> --assets <dir> --out <site>/firmware --previous <index.json> --version <v> --build <b> --channel <stable|beta> --released <ISO>`.
4. A new `method` needs a flow module and a panel in `app.js`. `nrf52-dfu` and `esptool` are already wired. Keep command building and index parsing free of DOM code, and add a `flasher/test/*.test.mjs` file.

The T-SIM setup step stays a short note. That board is configured by its dashboard Worker.

## Security

- The page is plain HTML, CSS, and same-origin ES modules. `_headers` sets `Content-Security-Policy` to `'self'` for scripts, styles, and connections, with no inline script or style. `frame-ancestors` and `base-uri` are `'none'`.
- Nothing is loaded from a third party. esptool-js is the file under `vendor/esptool-js/`, pinned at 0.7.1.
- Download continues only when the byte length and SHA-256 equal the index. The hash is shown on the page.
- The admin password is not written to `localStorage`, not put in the URL, and not written to the log. The log line is `password ********`, and a reply that echoes the password is masked the same way. Fewer than 8 characters is a warning; the field is still sent if you apply it. Leaving it blank skips the `password` command.
- `buildSetupCommands` rejects control characters, and the serial CLI refuses a command that contains CR or LF.
- `firmware/index.json` and `/ota/*` are `Cache-Control: no-cache`. The immutable cache rule matches only the versioned blobs under `/firmware/<board>/<version>-<build>/`.
- `Access-Control-Allow-Origin` is not set. The browser loads these files same-origin. The repeater that fetches an OTA manifest is not a browser and does not send `Origin`.

## Signed OTA

An LTE update installs a `.bin` only when a manifest says so and the ed25519 signature checks out. The signature covers a canonical message that includes the versioned URL, for example `https://<site>/firmware/rak4631-rak5860-lte/<version>-<build>/<file>.bin`. `ota/rak4631-rak5860-lte/latest.manifest` is a copy of that versioned manifest. It is not signed again, because the signature would not match a different URL.

The setup form offers that latest URL only when the page itself is served over HTTPS, and it offers the public key from `ota_pubkey` in `firmware/index.json` when the index has one. Both are optional. The key in the index is a public key.

A power loss during the LTE update can leave the board with no application. This page is how you put one back over USB. The bootloader is not part of the image that is written.

The release workflow (`release.yml`) is a draft. A tag push signs with the `OTA_SIGNING_KEY` secret, written to a mode-0600 file that is shredded at the end of the job. A manual dry run (the default) signs with a throwaway key from `tools/rak-lte/ota-keygen.py` and does not create a release or deploy. Cloudflare Pages is used only when the tag pipeline runs and the repo variable `PAGES_DEPLOY` is `true`. No account id, token, or host is stored in this repository.
