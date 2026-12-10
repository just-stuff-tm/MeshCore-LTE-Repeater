#!/usr/bin/env python3
"""Unit tests for tools/make-firmware-index.py."""

import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools" / "make-firmware-index.py"
BOARDS = ROOT / "flasher" / "boards.json"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class IndexToolTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)

    def run_tool(self, *args):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            capture_output=True, text=True,
        )

    def write_assets(self, dest, files):
        dest.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            (dest / name).write_bytes(data)

    def rak_files(self):
        return {
            "RAK4631_repeater_lte_v1.0.0-aaa.zip": b"zip-bytes",
            "RAK4631_repeater_lte_v1.0.0-aaa.uf2": b"uf2-bytes",
            "RAK4631_repeater_lte_v1.0.0-aaa.bin": b"bin-bytes",
        }

    def base_args(self, assets, out, **kw):
        args = [
            "--boards", str(BOARDS),
            "--assets", str(assets),
            "--out", str(out),
            "--board", kw.get("board", "rak4631-rak5860-lte"),
            "--version", kw.get("version", "v1.0.0"),
            "--build", kw.get("build", "aaa"),
            "--channel", kw.get("channel", "stable"),
            "--released", kw.get("released", "2024-01-01T00:00:00Z"),
            "--generated", kw.get("generated", "2024-01-02T03:04:05Z"),
        ]
        if kw.get("previous"):
            args += ["--previous", str(kw["previous"])]
        if kw.get("pubkey"):
            args += ["--ota-pubkey", kw["pubkey"]]
        if kw.get("notes"):
            args += ["--notes-url", kw["notes"]]
        return args

    def test_schema_hashes_and_optional_manifest(self):
        assets = self.root / "assets"
        files = self.rak_files()
        files["RAK4631_repeater_lte_v1.0.0-aaa.manifest.txt"] = b"board=x\n"
        self.write_assets(assets, files)
        out = self.root / "firmware"
        proc = self.run_tool(*self.base_args(assets, out, notes="https://example.com/notes"))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        self.assertEqual(doc["schema"], 1)
        self.assertEqual(doc["generated"], "2024-01-02T03:04:05Z")
        self.assertNotIn("ota_pubkey", doc)
        self.assertEqual(len(doc["boards"]), 1)
        board = doc["boards"][0]
        self.assertEqual(board["id"], "rak4631-rak5860-lte")
        self.assertEqual(board["method"], "nrf52-dfu")
        self.assertEqual(board["name"], "RAK4631 + RAK5860 (BG77 LTE)")
        version = board["versions"][0]
        self.assertEqual(version["notes_url"], "https://example.com/notes")
        roles = [f["role"] for f in version["files"]]
        self.assertEqual(roles, ["dfu-zip", "uf2", "ota-bin", "ota-manifest"])
        for rec, blob in (
            (version["files"][0], b"zip-bytes"),
            (version["files"][2], b"bin-bytes"),
        ):
            self.assertEqual(rec["size"], len(blob))
            self.assertEqual(rec["sha256"], sha256(blob))
            self.assertFalse(rec["path"].startswith("/"))
            self.assertNotIn("..", rec["path"].split("/"))
            on_disk = out / rec["path"]
            self.assertEqual(on_disk.read_bytes(), blob)
            self.assertEqual(rec["name"], on_disk.name)

    def test_tsim_offsets_and_names(self):
        assets = self.root / "tsim"
        blobs = {
            "tsim7672g-bootloader.bin": b"boot",
            "tsim7672g-partitions.bin": b"part",
            "tsim7672g-boot_app0.bin": b"app0",
            "tsim7672g-firmware.bin": b"firm",
        }
        self.write_assets(assets, blobs)
        out = self.root / "firmware"
        proc = self.run_tool(*self.base_args(
            assets, out, board="tsim7672g", version="v0.0.0-sample", build="sample",
            channel="beta", released="2026-12-10T00:00:00Z",
        ))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        files = doc["boards"][0]["versions"][0]["files"]
        self.assertEqual(
            [(f["role"], f["offset"]) for f in files],
            [("bootloader", "0x0"), ("partitions", "0x8000"), ("boot_app0", "0xe000"), ("app", "0x10000")],
        )
        self.assertEqual(files[3]["sha256"], sha256(b"firm"))

    def test_merge_orders_newest_first_and_replaces_same_build(self):
        assets_old = self.root / "old"
        self.write_assets(assets_old, self.rak_files())
        out = self.root / "firmware"
        first = self.run_tool(*self.base_args(assets_old, out, version="v1.2.0", build="bbb", released="2024-06-01T00:00:00Z"))
        self.assertEqual(first.returncode, 0, first.stderr)

        assets_new = self.root / "new"
        newer = self.rak_files()
        newer["RAK4631_repeater_lte_v1.19.0-ccc.zip"] = newer.pop("RAK4631_repeater_lte_v1.0.0-aaa.zip")
        newer["RAK4631_repeater_lte_v1.19.0-ccc.uf2"] = newer.pop("RAK4631_repeater_lte_v1.0.0-aaa.uf2")
        newer.pop("RAK4631_repeater_lte_v1.0.0-aaa.bin")
        newer["RAK4631_repeater_lte_v1.19.0-ccc.bin"] = b"newer-bin"
        self.write_assets(assets_new, newer)
        second = self.run_tool(*self.base_args(
            assets_new, out, version="v1.19.0", build="ccc",
            released="2024-06-01T00:00:00Z", previous=out / "index.json",
        ))
        self.assertEqual(second.returncode, 0, second.stderr)
        doc = json.loads((out / "index.json").read_text())
        versions = [v["version"] + "+" + v["build"] for v in doc["boards"][0]["versions"]]
        # Same release date: 1.19.0 sorts ahead of 1.2.0.
        self.assertEqual(versions, ["v1.19.0+ccc", "v1.2.0+bbb"])

        replaced = self.root / "repl"
        self.write_assets(replaced, {
            "RAK4631_repeater_lte_v1.19.0-ccc.zip": b"zip2",
            "RAK4631_repeater_lte_v1.19.0-ccc.uf2": b"uf2",
            "RAK4631_repeater_lte_v1.19.0-ccc.bin": b"bin-replaced",
        })
        third = self.run_tool(*self.base_args(
            replaced, out, version="v1.19.0", build="ccc",
            released="2024-06-01T00:00:00Z", previous=out / "index.json",
        ))
        self.assertEqual(third.returncode, 0, third.stderr)
        doc = json.loads((out / "index.json").read_text())
        rows = doc["boards"][0]["versions"]
        self.assertEqual([v["build"] for v in rows if v["version"] == "v1.19.0"], ["ccc"])
        bin_row = next(f for f in rows[0]["files"] if f["role"] == "ota-bin")
        self.assertEqual(bin_row["sha256"], sha256(b"bin-replaced"))
        self.assertEqual((out / bin_row["path"]).read_bytes(), b"bin-replaced")

    def test_keeps_other_boards_and_pubkey(self):
        previous = {
            "schema": 1,
            "generated": "2020-01-01T00:00:00Z",
            "ota_pubkey": "ab" * 32,
            "boards": [{
                "id": "other-board",
                "name": "Other",
                "method": "esptool",
                "versions": [{
                    "version": "v9.0.0",
                    "build": "zzzzzzzz",
                    "released": "2030-01-01T00:00:00Z",
                    "channel": "stable",
                    "files": [],
                }],
            }],
        }
        prev_path = self.root / "prev.json"
        prev_path.write_text(json.dumps(previous))
        assets = self.root / "assets"
        self.write_assets(assets, self.rak_files())
        out = self.root / "firmware"
        proc = self.run_tool(*self.base_args(assets, out, previous=prev_path))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        self.assertEqual(doc["ota_pubkey"], "ab" * 32)
        self.assertEqual([b["id"] for b in doc["boards"]], ["rak4631-rak5860-lte", "other-board"])

        new_pub = "cd" * 32
        proc = self.run_tool(*self.base_args(assets, out, previous=out / "index.json", pubkey=new_pub.upper()))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        self.assertEqual(doc["ota_pubkey"], new_pub)
        self.assertEqual(len(doc["boards"][0]["versions"]), 1)

    def test_older_date_sorts_after_a_newer_release(self):
        assets = self.root / "a"
        self.write_assets(assets, self.rak_files())
        out = self.root / "firmware"
        self.assertEqual(self.run_tool(*self.base_args(
            assets, out, version="v2.0.0", build="new", released="2025-01-01T00:00:00Z",
        )).returncode, 0)
        old_assets = self.root / "b"
        old = {
            "RAK4631_repeater_lte_old.zip": b"z",
            "old.uf2": b"u",
            "old.bin": b"b",
        }
        self.write_assets(old_assets, old)
        proc = self.run_tool(*self.base_args(
            old_assets, out, version="v1.0.0", build="old",
            released="2020-01-01T00:00:00Z", previous=out / "index.json",
        ))
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        self.assertEqual([v["version"] for v in doc["boards"][0]["versions"]], ["v2.0.0", "v1.0.0"])

    def test_missing_role_fails(self):
        assets = self.root / "assets"
        self.write_assets(assets, {"only.uf2": b"u"})
        proc = self.run_tool(*self.base_args(assets, self.root / "out"))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("missing required", proc.stderr)
        self.assertFalse((self.root / "out" / "index.json").exists())

    def test_ambiguous_glob_fails(self):
        assets = self.root / "assets"
        files = self.rak_files()
        files["second.bin"] = b"other"
        self.write_assets(assets, files)
        proc = self.run_tool(*self.base_args(assets, self.root / "out"))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("matched", proc.stderr)

    def test_path_traversal_is_rejected(self):
        assets = self.root / "assets"
        self.write_assets(assets, self.rak_files())
        out = self.root / "out"
        for flag, value in (("--version", "../x"), ("--build", ".."), ("--version", "a/b"), ("--build", "a\\b")):
            args = self.base_args(assets, out)
            # replace the flag we want to poison
            idx = args.index(flag)
            args[idx + 1] = value
            proc = self.run_tool(*args)
            self.assertNotEqual(proc.returncode, 0, flag)
            self.assertTrue("path" in proc.stderr or "component" in proc.stderr, proc.stderr)

    def test_bad_pubkey_is_rejected(self):
        assets = self.root / "assets"
        self.write_assets(assets, self.rak_files())
        proc = self.run_tool(*self.base_args(assets, self.root / "out", pubkey="abcd"))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("64 hex", proc.stderr)

    def test_idempotence(self):
        assets = self.root / "assets"
        self.write_assets(assets, self.rak_files())
        out = self.root / "firmware"
        args = self.base_args(assets, out, pubkey="11" * 32)
        first = self.run_tool(*args)
        self.assertEqual(first.returncode, 0, first.stderr)
        snapshot = (out / "index.json").read_bytes()
        copied = {}
        for path in out.rglob("*"):
            if path.is_file() and path.name != "index.json":
                copied[path.relative_to(out).as_posix()] = path.read_bytes()
        second = self.run_tool(*self.base_args(assets, out, pubkey="11" * 32, previous=out / "index.json"))
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual((out / "index.json").read_bytes(), snapshot)
        doc = json.loads(snapshot)
        self.assertEqual(len(doc["boards"][0]["versions"]), 1)
        again = {}
        for path in out.rglob("*"):
            if path.is_file() and path.name != "index.json":
                again[path.relative_to(out).as_posix()] = path.read_bytes()
        self.assertEqual(again, copied)

    def test_skips_a_board_with_no_matching_files(self):
        assets = self.root / "assets"
        self.write_assets(assets, self.rak_files())
        out = self.root / "firmware"
        args = [
            "--boards", str(BOARDS),
            "--assets", str(assets),
            "--out", str(out),
            "--version", "v1.0.0",
            "--build", "aaa",
            "--channel", "stable",
            "--released", "2024-01-01T00:00:00Z",
            "--generated", "2024-01-02T03:04:05Z",
        ]
        proc = self.run_tool(*args)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        doc = json.loads((out / "index.json").read_text())
        self.assertEqual([b["id"] for b in doc["boards"]], ["rak4631-rak5860-lte"])


if __name__ == "__main__":
    unittest.main()
