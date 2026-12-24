#!/usr/bin/env python3
"""Deterministic consolidated-v7 repack from the verified v6 tarball.

v6's sample-save/ lacks save_system.gd and tests/test_save_system.gd,
so the documented first Godot task fails after a v6 install (found
2026-12-23). v7 = v6 payload byte-for-byte, plus those 2 files from
this repo's cli/godot/sample-save/, INDEX.md header updated, root
MANIFEST.sha256 regenerated, root dir renamed. Nothing else changes:
59 templates, engine proof carries over, licence/D1 still open.

Usage: python3 repack.py <busker-consolidated-v6.tar.gz> <out.tar.gz>
Input must hash to the pinned v6 SHA-256; output is deterministic
(sorted members, fixed mtime/modes, gzip mtime 0) so anyone can
rebuild and compare against the installer pin.
"""

import gzip
import hashlib
import io
import sys
import tarfile
from pathlib import Path

V6_SHA256 = "d396ac050eb9d1da086bb64bff89815d410aff68a11484b1aa31ed31b3bd9daa"
V6_ROOT = "busker-consolidated-v6"
V7_ROOT = "busker-consolidated-v7"
MTIME = 1797984000  # same fixed mtime as the v6 payload
ADDED = (
    "cli/godot/sample-save/save_system.gd",
    "cli/godot/sample-save/tests/test_save_system.gd",
)
SAMPLE_SAVE = Path(__file__).resolve().parent.parent / "sample-save"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def repack(source, out):
    raw = Path(source).read_bytes()
    if sha(raw) != V6_SHA256:
        raise SystemExit(f"input is not pinned v6: sha256 {sha(raw)}")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue
            rel = member.name[len(V6_ROOT) + 1:]
            files[rel] = tar.extractfile(member).read()
    for rel in ADDED:
        if rel in files:
            raise SystemExit(f"{rel} already in v6; repack premise gone")
        local = SAMPLE_SAVE / rel.split("sample-save/", 1)[1]
        files[rel] = local.read_bytes()
    index = files["INDEX.md"].decode()
    index = index.replace(
        "# Busker consolidated delivery v6 — PROTOTYPE — NOT SHIPPED",
        "# Busker consolidated delivery v7 — PROTOTYPE — NOT SHIPPED\n\n"
        "v7 = v6 payload plus sample-save/save_system.gd and\n"
        "sample-save/tests/test_save_system.gd (the documented first\n"
        "task files v6 omitted), INDEX header and root manifest\n"
        "regenerated; rebuilt deterministically by\n"
        "cli/godot/installer/repack.py from pinned v6.", 1)
    files["INDEX.md"] = index.encode()
    manifest = "".join(
        f"{sha(data)}  ./{rel}\n"
        for rel, data in sorted(files.items()) if rel != "MANIFEST.sha256"
    ).encode()
    files["MANIFEST.sha256"] = manifest

    dirs = {V7_ROOT}
    for rel in files:
        parts = rel.split("/")[:-1]
        for i in range(len(parts)):
            dirs.add(V7_ROOT + "/" + "/".join(parts[:i + 1]))
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for name in sorted(dirs):
            info = tarfile.TarInfo(name)
            info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, MTIME
            tar.addfile(info)
        for rel, data in sorted(files.items()):
            info = tarfile.TarInfo(f"{V7_ROOT}/{rel}")
            info.size, info.mode, info.mtime = len(data), 0o644, MTIME
            tar.addfile(info, io.BytesIO(data))
    blob = gzip.compress(buf.getvalue(), compresslevel=9, mtime=0)
    Path(out).write_bytes(blob)
    return len(blob), sha(blob), len(files)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    size, digest, count = repack(sys.argv[1], sys.argv[2])
    print(f"{sys.argv[2]}: {size} bytes, {count} files, sha256 {digest}")
