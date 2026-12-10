# MeshCore-LTE-Repeater: release automation

EasySkyMesh power-saving MeshCore with a small delta on top (branch `tsim`). Upstream power saving is used as is (not re-ported). This file covers the sync and release workflow. What the delta adds, and the T-SIM specifics (serial on demand, headless Heltec V3 envs, wiring, `tsim wake`), are in the [T-SIM section](../docs/tsim/README.md); releases and files are in the [firmware section](../docs/firmware/README.md).

## Release automation
`.github/workflows/easyskymesh-sync.yml`, on demand (Actions → Run workflow; inputs: release, force, publish, envs regex). The daily schedule (11:23 UTC) is commented out until publishing is approved. A manual run leaves a DRAFT unless `publish` is ticked; scheduled runs publish.
- Reads the newest IoTThinks/EasySkyMesh release and the `IoTThinks/MeshCore/tree/<branch>` it names. If that branch head differs from `.tsim/upstream.sha`, `.tsim/sync.sh` re-applies our delta (diff from `.tsim/upstream.sha` to `tsim`, outside `.github`/`.tsim`) 3-way onto it and commits it as one commit on `tsim` (upstream workflow files are not imported, so the Actions token can push it), pushed first to `sync/<release>-<sha>`.
- Builds envs matching `repeater|room_server|^heltec_v3` (about 260) in up to 20 parallel jobs.
- Publishes only if `Heltec_v3_repeater` and `Heltec_v3_repeater_headless` built (plain + merged) and at least half the envs built; publishes it marked Latest (or leaves a draft), then fast-forwards `tsim` (publish only). Release notes list not-built envs by family.
- Conflicts or failures: nothing is published, the run fails, and an issue is opened.
- Firmware pushed to `tsim` without an upstream change is released on the next daily run (doc-only changes are skipped).

Version, tag and title: `MeshCore-TSim-Powersaving<N>.<B>`, e.g. `MeshCore-TSim-Powersaving18.1` (also what `ver` shows). N = the EasySkyMesh release number (PowerSaving18 → 18); B = our build on that upstream (18.1, 18.2, ...; back to .1 for PowerSaving19). Files, EasySkyMesh style: `<env>-MeshCore-TSim-Powersaving18.1-upgrade.bin` (update, keeps identity), `<env>-MeshCore-TSim-Powersaving18.1-freshInstall-merged.bin` (fresh install), nRF52 `<env>-MeshCore-TSim-Powersaving18.1.uf2`/`.zip`, plus `SHA256SUMS.txt`. No commit in file names; the release body names the commit.

Predecessor: just-stuff-tm/MeshCore (stock MeshCore + our power-saving port), archived read-only; its releases stay downloadable.
