#!/usr/bin/env python3
"""Deterministic consolidated-v8 repack from the verified v7 tarball.

v7 fixed the sample-save first-task files v6 omitted. Installed-layout
e2e probing of v7 (2026-12-23, install -> copied sample-save ->
init/doctor/context/ask from a project subdirectory) then found:

1. context/ask resolved file arguments against the cwd only, while
   doctor/init resolve the project root up-tree, so the documented
   first task (`context list player.gd`, `ask ... player.gd`) failed
   "file not found" from any project subdirectory. Fix: cwd-relative
   wins when present, else fall back to the project root.
2. doctor reported green (exit 0) when .busker.toml carried a
   key/provider/model/endpoint field, while init/context/ask refuse
   it (exit 2). Doctor must not lie: same refusal, after printing
   the project diagnostics.
3. init --project followed a dangling .busker.toml symlink and wrote
   outside the project, and reported success for a symlink/directory
   it never wrote. Fix: refuse symlink/non-regular, create with
   O_EXCL|O_NOFOLLOW.

v8 = v7 payload byte-for-byte except those 3 exact-anchor patches
(cli/context.py, cli/busker.py x2), INDEX.md header updated, root
MANIFEST.sha256 regenerated, root dir renamed. Nothing else changes:
59 templates, engine proof carries over, licence/D1 still open.

Usage: python3 repack.py <busker-consolidated-v7.tar.gz> <out.tar.gz>
Input must hash to the pinned v7 SHA-256; output is deterministic
(sorted members, fixed mtime/modes, gzip mtime 0) so anyone can
rebuild and compare against the installer pin.
"""

import gzip
import hashlib
import io
import sys
import tarfile
from pathlib import Path

V7_SHA256 = "04da3de023392b2da99dc0cfe22f46d1bdc8ee6d6428f79d611c5e6fb381f3ef"
V7_ROOT = "busker-consolidated-v7"
V8_ROOT = "busker-consolidated-v8"
MTIME = 1797984000  # same fixed mtime as the v7 payload

# Exact-anchor patches: (file, old, new). Each old anchor must occur
# exactly once in the v7 payload; anything else aborts the repack
# rather than silently shipping an unpatched or double-patched CLI.
PATCHES = (
    (
        "cli/context.py",
        "        path = named if os.path.isabs(named) else os.path.join(os.getcwd(), named)\n"
        "        real = os.path.realpath(path)\n",
        "        path = named if os.path.isabs(named) else os.path.join(os.getcwd(), named)\n"
        "        if root and not os.path.isabs(named) and not os.path.lexists(path) \\\n"
        "                and named != \"..\" and not named.startswith(\"..\" + os.sep):\n"
        "            # First-task flow names project-root files (player.gd);\n"
        "            # doctor/init resolve the root up-tree, so a user in a\n"
        "            # project subdir must not get \"file not found\" for a\n"
        "            # file that exists at the root. cwd-relative wins\n"
        "            # when present; the outside-root refusal below still\n"
        "            # applies to the rooted path.\n"
        "            rooted = os.path.join(root, named)\n"
        "            if os.path.lexists(rooted):\n"
        "                path = rooted\n"
        "        real = os.path.realpath(path)\n",
    ),
    (
        "cli/busker.py",
        "            for c in state[\"conflicts\"]:\n"
        "                print(f\"godot conflict: {_safe(c)}\")\n"
        "        print(f\"config: {self.config_path}\")\n",
        "            for c in state[\"conflicts\"]:\n"
        "                print(f\"godot conflict: {_safe(c)}\")\n"
        "        if root and keystore.project_config_has_key(root):\n"
        "            # Doctor must not report green over a project config\n"
        "            # every other command refuses (exit 2).\n"
        "            eprint(\"error: .busker.toml contains a key/provider/model/\"\n"
        "                   \"endpoint field; project config must never carry or \"\n"
        "                   \"redirect a key (exit 2)\")\n"
        "            return EXIT[\"usage\"]\n"
        "        print(f\"config: {self.config_path}\")\n",
    ),
    (
        "cli/busker.py",
        "            p = os.path.join(root, \".busker.toml\")\n"
        "            if not os.path.exists(p):\n"
        "                with open(p, \"w\", encoding=\"utf-8\") as f:\n"
        "                    f.write(\"# non-secret Busker defaults only\\nproject_meta = false\\n\")\n",
        "            p = os.path.join(root, \".busker.toml\")\n"
        "            if os.path.islink(p) or (os.path.exists(p)\n"
        "                                     and not os.path.isfile(p)):\n"
        "                eprint(\"error: .busker.toml is a symlink or not a \"\n"
        "                       \"regular file; refusing to follow it (exit 2)\")\n"
        "                return EXIT[\"usage\"]\n"
        "            if not os.path.exists(p):\n"
        "                # O_EXCL|O_NOFOLLOW: never write through a symlink\n"
        "                # swapped in after the check, never clobber.\n"
        "                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL\n"
        "                flags |= getattr(os, \"O_NOFOLLOW\", 0)\n"
        "                try:\n"
        "                    fd = os.open(p, flags, 0o644)\n"
        "                except OSError as e:\n"
        "                    eprint(f\"error: cannot create .busker.toml: {e} (exit 2)\")\n"
        "                    return EXIT[\"usage\"]\n"
        "                with os.fdopen(fd, \"w\", encoding=\"utf-8\") as f:\n"
        "                    f.write(\"# non-secret Busker defaults only\\nproject_meta = false\\n\")\n",
    ),
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def apply_patches(files):
    """Apply PATCHES to a {relpath: bytes} payload in place."""
    for rel, old, new in PATCHES:
        if rel not in files:
            raise SystemExit(f"{rel} missing from payload; repack premise gone")
        text = files[rel].decode()
        if text.count(old) != 1:
            raise SystemExit(
                f"{rel}: patch anchor occurs {text.count(old)} times, "
                "expected exactly 1; repack premise gone")
        files[rel] = text.replace(old, new, 1).encode()
    return files


def repack(source, out):
    raw = Path(source).read_bytes()
    if sha(raw) != V7_SHA256:
        raise SystemExit(f"input is not pinned v7: sha256 {sha(raw)}")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue
            rel = member.name[len(V7_ROOT) + 1:]
            files[rel] = tar.extractfile(member).read()
    apply_patches(files)
    index = files["INDEX.md"].decode()
    index = index.replace(
        "# Busker consolidated delivery v7 — PROTOTYPE — NOT SHIPPED",
        "# Busker consolidated delivery v8 — PROTOTYPE — NOT SHIPPED\n\n"
        "v8 = v7 payload plus installed-layout first-task fixes\n"
        "(context/ask project-root file fallback from subdirectories,\n"
        "doctor refuses key-bearing .busker.toml, init --project\n"
        "refuses .busker.toml symlinks), INDEX header and root\n"
        "manifest regenerated; rebuilt deterministically by\n"
        "cli/godot/installer/repack.py from pinned v7.", 1)
    files["INDEX.md"] = index.encode()
    manifest = "".join(
        f"{sha(data)}  ./{rel}\n"
        for rel, data in sorted(files.items()) if rel != "MANIFEST.sha256"
    ).encode()
    files["MANIFEST.sha256"] = manifest

    dirs = {V8_ROOT}
    for rel in files:
        parts = rel.split("/")[:-1]
        for i in range(len(parts)):
            dirs.add(V8_ROOT + "/" + "/".join(parts[:i + 1]))
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for name in sorted(dirs):
            info = tarfile.TarInfo(name)
            info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, MTIME
            tar.addfile(info)
        for rel, data in sorted(files.items()):
            info = tarfile.TarInfo(f"{V8_ROOT}/{rel}")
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
