#!/usr/bin/env python3
"""Fill the Fundy download page's release values from the real APK.

Usage:  python3 fundy/fill-release.py <path/to/fundy.apk> <proof_txid>

Computes the APK's SHA-256 and size, writes them (and the Proof of Creation
txid) into fundy/index.html in every place they appear, then refuses to exit 0
if any TODO-RELEASE placeholder is left or the hash isn't identical in the
visible chunks and the copy button. Run it on the EXACT file uploaded to
github.com/onebender137/fundy-releases (download it back and run on that).
"""
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "index.html")
HISTORY = os.path.join(HERE, "releases.json")


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    apk, txid = sys.argv[1], sys.argv[2].strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", txid):
        print("proof txid must be 64 hex chars")
        return 2
    data = open(apk, "rb").read()
    sha = hashlib.sha256(data).hexdigest()
    size = len(data)
    mb = f"{size / 1_000_000:.1f}"

    s = open(PAGE, encoding="utf-8").read()
    chunks = " ".join(f"<span>{sha[i:i + 8]}</span>" for i in range(0, 64, 8))
    s = (s.replace("TODO-RELEASE-SHA-CHUNKS", chunks)
          .replace("TODO-RELEASE-SHA256", sha)
          .replace("TODO-RELEASE-SIZE-MB", mb)
          .replace("TODO-RELEASE-SIZE-BYTES", f"{size:,}")
          .replace("TODO-RELEASE-PROOF-TXID", txid)
          .replace("TODO-RELEASE-PROOF-SHORT", f"{txid[:8]}&hellip;{txid[-8:]}"))

    left = re.findall(r"TODO-RELEASE-[A-Z0-9-]+", s)
    if left:
        print("placeholders left:", sorted(set(left)))
        return 1
    m = re.search(r'id="sha">(.*?)</div>', s)
    shown = "".join(re.findall(r"<span>([0-9a-f]{8})</span>", m.group(1))) if m else ""
    if shown != sha or f'data-copy="{sha}"' not in s:
        print("hash mismatch between chunks / copy button / file")
        return 1

    m = re.search(r'class="vlabel">Version</div>\s*<div class="vvalue">([\d.]+)', s)
    version = m.group(1) if m else None
    hist = json.load(open(HISTORY, encoding="utf-8"))
    rels = hist.get("releases", [])
    entry = next((r for r in rels if r.get("version") == version and not r.get("note")), None)
    if not entry:
        print(f"releases.json has no entry for {version}: add it at the top "
              "(version, date, headline, poster, changes) and run again")
        return 1
    if rels[0] is not entry:
        print(f"releases.json: {version} must be the first entry (newest first)")
        return 1
    entry.update(sha256=sha, size_bytes=size, proof_txid=txid)

    open(PAGE, "w", encoding="utf-8").write(s)
    with open(HISTORY, "w", encoding="utf-8") as f:
        json.dump(hist, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"OK  sha256={sha}  size={size:,} B ({mb} MB)  proof={txid}  (+ releases.json {version})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
