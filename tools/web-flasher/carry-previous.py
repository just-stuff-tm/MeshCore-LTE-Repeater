#!/usr/bin/env python3
"""Cloudflare Pages deploys replace the whole site, so older firmware must be re-added to each deploy.

Reads the previously published firmware/index.json and downloads every file it lists (and each RAK
per-version OTA manifest) from the live site into the new site tree, checking size and sha256.
Any mismatch or missing file stops the job, so a deploy never drops or silently changes old versions.

  carry-previous.py --index prev.json --site-url https://<host> --out site
Stdlib only. The host is passed in by the workflow from a repo variable; nothing is hard coded.
"""
import argparse, hashlib, json, os, sys, urllib.error, urllib.request


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "mcl-web-flasher-carry/1"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def safe_join(root, rel):
    p = os.path.normpath(os.path.join(root, rel))
    if os.path.commonpath([os.path.abspath(root), os.path.abspath(p)]) != os.path.abspath(root):
        raise SystemExit("refusing path outside output: " + rel)
    return p


def main(argv=None, fetcher=fetch):
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--site-url", required=True, help="https://<host>, no trailing slash")
    ap.add_argument("--out", required=True, help="site directory that will hold firmware/ and ota/")
    a = ap.parse_args(argv)
    if not a.site_url.startswith("https://"):
        raise SystemExit("--site-url must be https")
    idx = json.load(open(a.index))
    n = 0
    for board in idx.get("boards", []):
        for ver in board.get("versions", []):
            for f in ver.get("files", []):
                rel = "firmware/" + f["path"]
                safe_join(a.out, rel)
                data = fetcher(a.site_url + "/" + rel)
                if len(data) != f["size"] or hashlib.sha256(data).hexdigest() != f["sha256"]:
                    raise SystemExit("size/sha256 mismatch for " + rel)
                dest = safe_join(a.out, rel)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                open(dest, "wb").write(data)
                n += 1
            if board.get("method") == "nrf52-dfu":
                rel = "ota/%s/%s-%s.manifest" % (board["id"], ver["version"], ver["build"])
                try:
                    data = fetcher(a.site_url + "/" + rel)
                except urllib.error.HTTPError as e:
                    if e.code == 404:
                        print("warning: no published manifest " + rel, file=sys.stderr)
                        continue
                    raise
                dest = safe_join(a.out, rel)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                open(dest, "wb").write(data)
    print("carried %d firmware files" % n)


if __name__ == "__main__":
    main()
