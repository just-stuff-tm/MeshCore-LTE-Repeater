#!/usr/bin/env python3
"""Build firmware/index.json for the MeshCore LTE web flasher.

Copies the release files for one or more boards into

    <out>/<board id>/<version>-<build>/<filename>

and merges a schema-1 index. The same board+version+build replaces an older
row; every other row is kept. Versions are newest-first.

Stdlib only. Filenames, versions, and builds must be a single path component.
"""

from __future__ import annotations

import argparse
import datetime
import fnmatch
import hashlib
import json
import os
import re
import shutil
import sys


def die(msg):
    print("make-firmware-index: " + msg, file=sys.stderr)
    sys.exit(1)


def reject_component(label, value):
    if not isinstance(value, str) or value == "":
        die("%s is empty" % label)
    if value in (".", "..") or "/" in value or "\\" in value or "\x00" in value:
        die("%s is not a single path component: %r" % (label, value))
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        die("%s contains a control character" % label)


def reject_released(value):
    reject_component("released", value.replace(":", "-").replace("T", "t"))
    if not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        die("released must start with YYYY-MM-DD")
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        die("released contains a control character")


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def version_tuple(version):
    body = re.sub(r"^[vV]", "", version or "")
    nums = re.findall(r"\d+", body)
    return tuple(int(n) for n in nums) or (0,)


def sort_versions(versions):
    def key(row):
        return (row.get("released") or "", version_tuple(row.get("version")), row.get("build") or "")
    return sorted(versions, key=key, reverse=True)


def load_json(path, label):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        die("cannot read %s (%s)" % (label, exc))


def norm_pubkey(value):
    text = value.strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", text):
        die("ota pubkey must be 64 hex characters")
    return text


def match_names(assets, pattern):
    try:
        names = sorted(os.listdir(assets))
    except OSError as exc:
        die("cannot list assets (%s)" % exc)
    found = []
    for name in names:
        if name in (".", "..") or name.startswith("."):
            continue
        reject_component("filename", name)
        full = os.path.join(assets, name)
        if not os.path.isfile(full):
            continue
        if os.path.basename(full) != name:
            die("refusing path traversal in filename %r" % name)
        if fnmatch.fnmatchcase(name, pattern):
            found.append(name)
    return found


def match_board(board, assets):
    """Return file rows, or None when this asset dir has nothing for the board."""
    roles = board.get("roles") or []
    files = []
    required_hits = 0
    required_missing = []
    saw_anything = False
    for role in roles:
        pattern = role.get("glob") or ""
        if not pattern:
            die("%s role %s has no glob" % (board["id"], role.get("role")))
        names = match_names(assets, pattern)
        required = bool(role.get("required", True))
        if len(names) > 1:
            die("%s role %s glob %s matched %d files: %s" % (
                board["id"], role.get("role"), pattern, len(names), ", ".join(names)))
        if len(names) == 1:
            saw_anything = True
            if required:
                required_hits += 1
            files.append((role, names[0]))
        elif required:
            required_missing.append(role.get("role") or "?")
    if not saw_anything:
        return None
    if required_missing:
        die("%s is missing required role(s): %s" % (board["id"], ", ".join(required_missing)))
    return files


def copy_release(board, files, assets, out_dir, version, build):
    board_id = board["id"]
    reject_component("board id", board_id)
    rel_dir = board_id + "/" + version + "-" + build
    dest_dir = os.path.join(out_dir, board_id, version + "-" + build)
    os.makedirs(dest_dir, exist_ok=True)
    out_real = os.path.realpath(out_dir)
    dest_real = os.path.realpath(dest_dir)
    if os.path.commonpath([out_real, dest_real]) != out_real:
        die("refusing to write outside the output directory")
    records = []
    for role, name in files:
        src = os.path.join(assets, name)
        dest = os.path.join(dest_dir, name)
        if os.path.basename(dest) != name:
            die("refusing path traversal in filename %r" % name)
        shutil.copyfile(src, dest)
        size = os.path.getsize(dest)
        digest = sha256_file(dest)
        rel = rel_dir + "/" + name
        if ".." in rel.split("/"):
            die("refusing path traversal in %s" % rel)
        rec = {
            "role": role["role"],
            "name": name,
            "path": rel,
            "size": size,
            "sha256": digest,
        }
        offset = role.get("offset")
        if offset is not None:
            if not re.fullmatch(r"0x[0-9a-fA-F]+", str(offset)):
                die("offset for %s must be a hex string" % role["role"])
            rec["offset"] = str(offset)
        records.append(rec)
    return records


def merge_boards(previous, updates, spec_order):
    prev_by_id = {}
    if previous:
        for board in previous.get("boards") or []:
            if not isinstance(board, dict) or "id" not in board:
                die("previous index has a board without an id")
            prev_by_id[board["id"]] = board
    update_by_id = {board["id"]: board for board in updates}
    ids = []
    for board_id in spec_order:
        if board_id in update_by_id or board_id in prev_by_id:
            ids.append(board_id)
    for board_id in list(prev_by_id) + list(update_by_id):
        if board_id not in ids:
            ids.append(board_id)
    merged = []
    for board_id in ids:
        base = prev_by_id.get(board_id)
        upd = update_by_id.get(board_id)
        if upd and base:
            fresh = upd["versions"][0]
            kept = [
                row for row in base.get("versions") or []
                if not (row.get("version") == fresh["version"] and row.get("build") == fresh["build"])
            ]
            kept.append(fresh)
            merged.append({
                "id": board_id,
                "name": upd["name"],
                "method": upd["method"],
                "versions": sort_versions(kept),
            })
        elif upd:
            row = dict(upd)
            row["versions"] = sort_versions(upd["versions"])
            merged.append(row)
        else:
            merged.append({
                "id": base["id"],
                "name": base["name"],
                "method": base["method"],
                "versions": sort_versions(base.get("versions") or []),
            })
    return merged


def build_index(args):
    spec = load_json(args.boards, "boards file")
    boards_spec = spec.get("boards") if isinstance(spec, dict) else None
    if not isinstance(boards_spec, list) or not boards_spec:
        die("boards file has no boards")
    for board in boards_spec:
        reject_component("board id", board.get("id") or "")
        if args.board and board["id"] != args.board:
            continue
        if not board.get("name") or not board.get("method"):
            die("board %s needs a name and a method" % board.get("id"))

    reject_component("version", args.version)
    reject_component("build", args.build)
    reject_component("channel", args.channel)
    reject_released(args.released)
    if args.notes_url:
        if not (args.notes_url.startswith("https://") or args.notes_url.startswith("http://")):
            die("notes url must be http or https")
        if any(ord(c) < 32 or ord(c) == 127 for c in args.notes_url):
            die("notes url contains a control character")

    previous = load_json(args.previous, "previous index") if args.previous else None
    if previous is not None and previous.get("schema") != 1:
        die("previous index is not schema 1")

    if args.generated:
        if any(ord(c) < 32 or ord(c) == 127 for c in args.generated):
            die("generated contains a control character")
        generated = args.generated
    else:
        generated = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    if args.ota_pubkey is not None:
        pubkey = norm_pubkey(args.ota_pubkey)
    elif previous and previous.get("ota_pubkey"):
        pubkey = norm_pubkey(str(previous["ota_pubkey"]))
    else:
        pubkey = None

    selected = []
    for board in boards_spec:
        if args.board and board["id"] != args.board:
            continue
        matched = match_board(board, args.assets)
        if args.board and matched is None:
            die("%s is missing required roles (no files matched in %s)" % (board["id"], args.assets))
        if matched is None:
            continue
        records = copy_release(board, matched, args.assets, args.out, args.version, args.build)
        version_row = {
            "version": args.version,
            "build": args.build,
            "released": args.released,
            "channel": args.channel,
            "files": records,
        }
        if args.notes_url:
            version_row = {
                "version": args.version,
                "build": args.build,
                "released": args.released,
                "channel": args.channel,
                "notes_url": args.notes_url,
                "files": records,
            }
        selected.append({
            "id": board["id"],
            "name": board["name"],
            "method": board["method"],
            "versions": [version_row],
        })

    if args.board and not selected:
        die("board %s was not found in %s" % (args.board, args.boards))
    if not selected and previous is None:
        die("no board matched the asset directory")

    spec_order = [board["id"] for board in boards_spec]
    doc = {"schema": 1, "generated": generated}
    if pubkey:
        doc["ota_pubkey"] = pubkey
    doc["boards"] = merge_boards(previous, selected, spec_order)

    os.makedirs(args.out, exist_ok=True)
    dest = os.path.join(args.out, "index.json")
    tmp = dest + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(doc, fh, indent=2)
        fh.write("\n")
    os.replace(tmp, dest)
    return dest


def parse_args(argv):
    p = argparse.ArgumentParser(description="Build firmware/index.json for the web flasher.")
    p.add_argument("--boards", required=True, help="flasher/boards.json")
    p.add_argument("--assets", required=True, help="directory of release files for this version")
    p.add_argument("--out", required=True, help="firmware output directory (index.json is written here)")
    p.add_argument("--previous", help="existing index.json to merge")
    p.add_argument("--board", help="only index this board id (other boards come from --previous)")
    p.add_argument("--ota-pubkey", help="64 hex ed25519 public key stored in the index")
    p.add_argument("--version", required=True)
    p.add_argument("--build", required=True)
    p.add_argument("--channel", required=True)
    p.add_argument("--released", required=True, help="ISO date, newest sorts first")
    p.add_argument("--generated", help="ISO timestamp for the index (default: now, UTC)")
    p.add_argument("--notes-url", help="optional http(s) link stored on this version")
    return p.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    path = build_index(args)
    print(path)


if __name__ == "__main__":
    main()
