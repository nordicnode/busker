# Busker installer slice — PROTOTYPE, NOT SHIPPED

Minimal local installer: consolidated tarball → target directory,
checksum- and manifest-verified, atomic, no sudo, no PATH edits.
Python 3 standard library only, no network. Local draft only;
no publish, licence and D1 remain open (no licence assumed).

## Usage

```sh
python3 install.py ../busker-consolidated-v6.tar.gz ~/busker
python3 install.py ../busker-consolidated-v6.tar.gz ~/busker --dry-run
python3 install.py ../busker-consolidated-v6.tar.gz ~/busker --force
```

The tarball's single root directory is stripped: the target ends up
containing `INDEX.md`, `MANIFEST.sha256`, and `cli/` (532 files for
consolidated v6). Nothing is added to PATH and no shell rc file is
touched; run tools by explicit path, e.g.
`python3 ~/busker/cli/busker.py …`.

## Verification (all before anything lands)

1. Tarball SHA-256 must equal the pinned consolidated-v6 hash
   `d396ac050eb9d1da086bb64bff89815d410aff68a11484b1aa31ed31b3bd9daa`
   (625,347 bytes). `--expect-sha256` overrides for tests/future
   versions; there is no way to skip the check.
2. Strict member rules: exactly one root directory, relative paths
   only, no `..`, no absolute paths, no symlinks/hardlinks/devices/
   fifos, no duplicates, member/size caps.
3. In-tarball `MANIFEST.sha256` must cover exactly every extracted
   file except itself (531/531 for v6), each hash matching.

## Atomicity and existing targets

Extraction happens in a `.busker-stage-*` sibling directory on the
same filesystem as the target; only after full verification is it
renamed into place with `os.rename()`. An existing target is
refused (exit 5); `--force` renames the old tree aside, swaps the
new one in, restores the old tree if the swap fails, then deletes
the old tree. A non-directory or symlink target is always refused.
Staging is cleaned up on success and failure. Uninstall = delete
the target directory.

Exit codes: 0 ok, 2 usage, 3 tarball checksum mismatch, 4 unsafe/
invalid tarball or manifest mismatch, 5 target exists/not a
directory, 6 I/O error.

## Tests (temp directories only)

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests
```

14 tests: synthetic install, checksum/manifest/unmanifested/missing
manifest aborts, unsafe-path and symlink aborts, existing-target
refusal + `--force` replace, dry-run, no-sudo/no-PATH source scan,
CLI exit codes, stale-pin guard (installer/loader READMEs and code
all name consolidated-v6 + the same hash; CLI default is the pin),
and a real consolidated-v6 install into a temp dir
(532 files, manifest 531/531; skipped when the tarball is absent).

## Not included (deliberately)

No download/fetch, no signature verification (checksum + manifest
only — signing scheme still open), no PATH/rc integration, no
upgrade-in-place or rollback beyond `--force` swap, no Windows
story, no uninstaller beyond deleting the directory.
