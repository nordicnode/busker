# Busker installer slice — PROTOTYPE, NOT SHIPPED

Minimal local installer: consolidated tarball → target directory,
checksum- and manifest-verified, atomic, no sudo, no PATH edits.
Python 3 standard library only, no network. Local draft only;
no publish, licence and D1 remain open (no licence assumed).

## Usage

```sh
python3 install.py ../busker-consolidated-v8.tar.gz ~/busker
python3 install.py ../busker-consolidated-v8.tar.gz ~/busker --dry-run
python3 install.py ../busker-consolidated-v8.tar.gz ~/busker --force
```

The tarball's single root directory is stripped: the target ends up
containing `INDEX.md`, `MANIFEST.sha256`, and `cli/` (534 files for
consolidated v8). Nothing is added to PATH and no shell rc file is
touched; run tools by explicit path, e.g.
`python3 ~/busker/cli/busker.py …`.

## Verification (all before anything lands)

1. Tarball SHA-256 must equal the pinned consolidated-v8 hash
   `8d67d66124e12dc773153e6288623b809b4839b2a2799a99c0550af2dc4d84f2`
   (621,806 bytes). `--expect-sha256` overrides for tests/future
   versions; there is no way to skip the check.
2. Strict member rules: exactly one root directory, relative paths
   only, no `..`, no absolute paths, no symlinks/hardlinks/devices/
   fifos, no duplicates, member/size caps.
3. In-tarball `MANIFEST.sha256` must cover exactly every extracted
   file except itself (533/533 for v7), each hash matching.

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

14 tests plus installer->first-Godot-task e2e smoke
(`tests/test_first_task_e2e.py`, synthetic always, real tarball
when present): synthetic install, checksum/manifest/unmanifested/missing
manifest aborts, unsafe-path and symlink aborts, existing-target
refusal + `--force` replace, dry-run, no-sudo/no-PATH source scan,
CLI exit codes, stale-pin guard (installer/loader READMEs and code
all name consolidated-v8 + the same hash; CLI default is the pin),
and a real consolidated-v8 install into a temp dir
(534 files, manifest 533/533; skipped when the tarball is absent).

## Not included (deliberately)

No download/fetch, no signature verification (checksum + manifest
only — signing scheme still open), no PATH/rc integration, no
upgrade-in-place or rollback beyond `--force` swap, no Windows
story, no uninstaller beyond deleting the directory.

## First Godot task after install

```sh
cp -a ~/busker/cli/godot/sample-save ~/my-game
cd ~/my-game
python3 ~/busker/cli/busker.py init --project
python3 ~/busker/cli/busker.py doctor
python3 ~/busker/cli/busker.py context list player.gd
python3 ~/busker/cli/busker.py ask "add delete_save" player.gd --dry-run
godot --headless --path . --script tests/engine_test.gd
```

`doctor` exits 3 on a fresh machine until a BYOK key is set
(`busker key set` or `BUSKER_PROVIDER_KEY`); that is fail-closed,
not a broken install. `ask --dry-run` sends nothing.

v7 repack (2026-12-23) fixed the v6 gap the e2e smoke found:
v6's `sample-save/` lacked `save_system.gd` and
`tests/test_save_system.gd`, so the documented first task failed
after install.

v8 repack (2026-12-23) fixes installed-layout bugs probing v7
found: `context`/`ask` resolved file arguments against the cwd
only, so the first task failed from any project subdirectory
(now cwd-relative wins, else project-root fallback); `doctor`
reported green over a key-bearing `.busker.toml` every other
command refuses (now exit 2, same refusal); `init --project`
followed a dangling `.busker.toml` symlink and wrote outside the
project (now refused, created `O_EXCL|O_NOFOLLOW`). v8 = pinned
v7 payload byte-for-byte except those 3 exact-anchor patches,
INDEX header and root manifest regenerated, rebuilt
deterministically by `repack.py` (input must hash to the v7 pin).
The real-tarball e2e asserts the first-task files, both engine
tests on the installed copy, and the subdirectory/doctor/init
cases above.
