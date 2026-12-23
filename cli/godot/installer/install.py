#!/usr/bin/env python3
"""Minimal local installer for the Busker consolidated tarball.

PROTOTYPE -- NOT SHIPPED. Local draft only; no publish.

Installs the contents of the tarball's single root directory into a
target directory, after verifying:
  1. the tarball SHA-256 (pinned below, overridable for tests), and
  2. every file against the in-tarball MANIFEST.sha256 (exact set:
     the manifest must cover every extracted file except itself).

Safety properties:
  - Python 3 standard library only; no network access.
  - Never invokes sudo/elevation; writes only inside the target's
    parent directory (a staging sibling) and the target itself.
  - No PATH, shell-rc, or environment edits of any kind.
  - Extraction is manual and strict: one top-level root, relative
    paths only, no "..", no absolute paths, no symlinks, hardlinks,
    devices or fifos, no duplicate members, size/count caps.
  - Atomic install: extract+verify in a staging directory on the
    same filesystem as the target, then os.rename() into place.
    An existing target is refused unless --force, in which case it
    is renamed aside first and restored if the swap fails.

Exit codes: 0 ok, 2 usage, 3 tarball checksum mismatch,
4 unsafe/invalid tarball or manifest mismatch, 5 target exists
(or not a directory), 6 I/O error.
"""

import argparse
import hashlib
import os
import re
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

# busker-consolidated-v6.tar.gz, 625347 bytes (verified 2026-12-23).
PINNED_SHA256 = "d396ac050eb9d1da086bb64bff89815d410aff68a11484b1aa31ed31b3bd9daa"
MANIFEST_NAME = "MANIFEST.sha256"
MAX_MEMBERS = 10000
MAX_TOTAL_BYTES = 512 * 1024 * 1024
MANIFEST_LINE = re.compile(r"^([0-9a-f]{64})  \./(.+)$")


class InstallError(Exception):
    def __init__(self, message, code):
        super().__init__(message)
        self.code = code


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_relpath(name):
    """Return PurePosixPath for a safe relative tar member name, else None."""
    if not name or name.startswith("/") or "\\" in name:
        return None
    parts = PurePosixPath(name).parts
    if not parts or any(part in ("", ".", "..") for part in parts):
        return None
    return PurePosixPath(*parts)


def extract_verified(tarball, stage_root):
    """Extract tarball contents (root stripped) into stage_root.

    Returns (file_count, manifest_entry_count). Raises InstallError.
    """
    try:
        archive = tarfile.open(tarball, "r:*")
    except (tarfile.TarError, OSError) as exc:
        raise InstallError(f"cannot open tarball: {exc}", 4)
    with archive:
        members = archive.getmembers()
        if len(members) > MAX_MEMBERS:
            raise InstallError(f"too many members: {len(members)}", 4)
        roots = set()
        seen = set()
        total = 0
        files = []
        for member in members:
            rel = safe_relpath(member.name.rstrip("/"))
            if rel is None:
                raise InstallError(f"unsafe member path: {member.name!r}", 4)
            roots.add(rel.parts[0])
            if len(roots) > 1:
                raise InstallError("tarball must have exactly one root directory", 4)
            if member.issym() or member.islnk() or member.isdev() or member.isfifo():
                raise InstallError(f"link/device member refused: {member.name!r}", 4)
            if not (member.isfile() or member.isdir()):
                raise InstallError(f"unsupported member type: {member.name!r}", 4)
            inner = PurePosixPath(*rel.parts[1:]) if len(rel.parts) > 1 else None
            if inner is None:
                if not member.isdir():
                    raise InstallError("tarball root is not a directory", 4)
                continue
            if inner in seen:
                raise InstallError(f"duplicate member: {member.name!r}", 4)
            seen.add(inner)
            if member.isfile():
                total += member.size
                if total > MAX_TOTAL_BYTES:
                    raise InstallError("tarball exceeds uncompressed size cap", 4)
                files.append((member, inner))
        if not files:
            raise InstallError("tarball contains no files", 4)
        stage_root.mkdir(parents=True)
        for member, inner in files:
            dest = stage_root.joinpath(*inner.parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            source = archive.extractfile(member)
            if source is None:
                raise InstallError(f"cannot read member: {member.name!r}", 4)
            with source, open(dest, "wb") as out:
                shutil.copyfileobj(source, out, 1024 * 1024)
            os.chmod(dest, member.mode & 0o755 or 0o644)
    manifest_entries = verify_manifest(stage_root, {str(inner) for _, inner in files})
    return len(files), manifest_entries


def verify_manifest(stage_root, extracted_files):
    manifest_path = stage_root / MANIFEST_NAME
    if MANIFEST_NAME not in extracted_files:
        raise InstallError(f"{MANIFEST_NAME} missing from tarball root", 4)
    entries = {}
    for line in manifest_path.read_text(encoding="utf-8").splitlines():
        match = MANIFEST_LINE.match(line)
        if not match:
            raise InstallError(f"malformed manifest line: {line!r}", 4)
        digest, rel = match.groups()
        if safe_relpath(rel) is None or rel == MANIFEST_NAME:
            raise InstallError(f"unsafe manifest path: {rel!r}", 4)
        if rel in entries:
            raise InstallError(f"duplicate manifest entry: {rel!r}", 4)
        entries[rel] = digest
    expected = extracted_files - {MANIFEST_NAME}
    if set(entries) != expected:
        missing = sorted(expected - set(entries))[:5]
        extra = sorted(set(entries) - expected)[:5]
        raise InstallError(
            f"manifest set mismatch (unmanifested={missing} absent={extra})", 4)
    for rel, digest in entries.items():
        if sha256_file(stage_root.joinpath(*PurePosixPath(rel).parts)) != digest:
            raise InstallError(f"manifest hash mismatch: {rel}", 4)
    return len(entries)


def install(tarball, target, expect_sha256, force=False, dry_run=False):
    tarball = Path(tarball)
    target = Path(target)
    if not tarball.is_file():
        raise InstallError(f"tarball not found: {tarball}", 6)
    actual = sha256_file(tarball)
    if actual != expect_sha256:
        raise InstallError(
            f"tarball SHA-256 mismatch: got {actual}, expected {expect_sha256}", 3)
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        raise InstallError(f"target exists and is not a directory: {target}", 5)
    if target.exists() and not force and not dry_run:
        raise InstallError(f"target already exists (use --force): {target}", 5)
    parent = target.absolute().parent
    parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".busker-stage-", dir=parent))
    try:
        stage_root = staging / "root"
        file_count, manifest_entries = extract_verified(tarball, stage_root)
        if dry_run:
            return file_count, manifest_entries, actual
        backup = None
        if target.exists():
            backup = Path(tempfile.mkdtemp(prefix=".busker-backup-", dir=parent))
            backup.rmdir()
            os.rename(target, backup)
        try:
            os.rename(stage_root, target)
        except OSError:
            if backup is not None and backup.exists() and not target.exists():
                os.rename(backup, target)
            raise
        if backup is not None:
            shutil.rmtree(backup)
        return file_count, manifest_entries, actual
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Install the Busker consolidated tarball locally "
                    "(checksum + manifest verified, atomic, no sudo, no PATH edits).")
    parser.add_argument("tarball", help="path to busker-consolidated-v6.tar.gz")
    parser.add_argument("target", help="target directory to install into")
    parser.add_argument("--expect-sha256", default=PINNED_SHA256,
                        help="expected tarball SHA-256 (default: pinned v5)")
    parser.add_argument("--force", action="store_true",
                        help="replace an existing target directory atomically")
    parser.add_argument("--dry-run", action="store_true",
                        help="verify checksum and manifest only; install nothing")
    args = parser.parse_args(argv)
    if not re.fullmatch(r"[0-9a-f]{64}", args.expect_sha256):
        parser.error("--expect-sha256 must be 64 lowercase hex characters")
    try:
        files, entries, digest = install(
            args.tarball, args.target, args.expect_sha256,
            force=args.force, dry_run=args.dry_run)
    except InstallError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return exc.code
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 6
    verb = "verified (dry-run, nothing installed)" if args.dry_run else "installed"
    print(f"{verb}: {args.target}")
    print(f"files: {files}")
    print(f"manifest: {entries}/{entries} OK")
    print(f"tarball sha256: {digest}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
