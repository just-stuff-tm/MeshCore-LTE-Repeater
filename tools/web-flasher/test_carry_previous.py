import hashlib, json, os, sys, tempfile, unittest, urllib.error
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import importlib.util
spec = importlib.util.spec_from_file_location("carry", os.path.join(os.path.dirname(os.path.abspath(__file__)), "carry-previous.py"))
carry = importlib.util.module_from_spec(spec); spec.loader.exec_module(carry)


def make(files, bad=False):
    data = b"firmware-bytes"
    sha = hashlib.sha256(b"other" if bad else data).hexdigest()
    idx = {"schema": 1, "boards": [{"id": "rak4631-rak5860-lte", "method": "nrf52-dfu", "versions": [
        {"version": "v1.0.0", "build": "abc", "files": [{"role": "ota-bin", "name": "a.bin", "path": "rak4631-rak5860-lte/v1.0.0-abc/a.bin", "size": len(data), "sha256": sha}]}]}]}
    return idx, data


class T(unittest.TestCase):
    def run_it(self, idx, data, manifest=True):
        d = tempfile.mkdtemp()
        ip = os.path.join(d, "i.json"); json.dump(idx, open(ip, "w"))
        def fetcher(url):
            if url.endswith("a.bin"): return data
            if url.endswith(".manifest"):
                if manifest: return b"m"
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)
            raise AssertionError(url)
        carry.main(["--index", ip, "--site-url", "https://example.invalid", "--out", d + "/site"], fetcher)
        return d

    def test_ok(self):
        idx, data = make(1)
        d = self.run_it(idx, data)
        self.assertEqual(open(d + "/site/firmware/rak4631-rak5860-lte/v1.0.0-abc/a.bin", "rb").read(), data)
        self.assertTrue(os.path.exists(d + "/site/ota/rak4631-rak5860-lte/v1.0.0-abc.manifest"))

    def test_missing_manifest_only_warns(self):
        idx, data = make(1)
        self.run_it(idx, data, manifest=False)

    def test_hash_mismatch_stops(self):
        idx, data = make(1, bad=True)
        with self.assertRaises(SystemExit): self.run_it(idx, data)

    def test_traversal_refused(self):
        idx, data = make(1)
        idx["boards"][0]["versions"][0]["files"][0]["path"] = "../../x"
        with self.assertRaises(SystemExit): self.run_it(idx, data)


if __name__ == "__main__":
    unittest.main()
