# Busker loader — PROTOTYPE, NOT SHIPPED

Local draft only, 2026-12-23. No publish, PR, spend, signup, account,
domain, or outreach is authorised by this slice. No new templates.
Licence ⟨LICENCE-DECISION: OPEN⟩ / holder ⟨HOLDER: UNNAMED⟩ /
D1 ⟨D1-DECISION: OPEN⟩ — no `LICENSE` file, no licence assumption.

Minimal read-only loader for the consolidated delivery
(`busker-consolidated-v8.tar.gz`, 621,806 B, SHA-256
`8d67d66124e12dc773153e6288623b809b4839b2a2799a99c0550af2dc4d84f2`).
Python 3 standard library only; writes nothing, downloads nothing,
installs nothing.

## What it does

- **Discovery** — accepts three `--root` layouts:
  - `consolidated`: `<root>/INDEX.md`, `<root>/MANIFEST.sha256`,
    `<root>/cli/godot/sample-*/`, `<root>/cli/godot/headless-runner/`
  - `godot`: `<root>/sample-*/` + `<root>/headless-runner/`, with the
    consolidated manifest/INDEX picked up from `../../` (INDEX may also
    sit at `<root>/INDEX.md`, the landing layout)
  - `dev`: the busker workspace layout (`sample-*/` +
    `headless-runner/`, no consolidated manifest); manifest
    verification reports `SKIP`, never `PASS`
- **Template inventory** — per template: file count, bytes, static
  (Python) test-method count, `SAMPLE_<NAME>_PASS`/`_FAIL` markers
  read from `tests/engine_test.gd`, `project.godot` presence.
  Problems (missing project/engine test, zero or multiple PASS
  markers, marker-pair mismatch) are reported, not hidden.
- **Cross-check** — discovered templates vs the INDEX.md template
  table (files/bytes/static tests/marker) and vs the headless
  runner's `TEMPLATES` registry (parsed with `ast`, never imported).
  Any disagreement is a named problem and `check` fails.
- **Manifest verification** — every `MANIFEST.sha256` entry hashed
  and compared; missing, mismatched, malformed, duplicate, and
  unsafe (`..`, absolute, symlink-escape) entries fail. Unlisted
  extra files are listed and fail only under `--strict` (the
  manifest itself is the one expected unlisted file).
- **Run delegation** — `run` validates template names against
  discovery, then execs the headless runner verbatim and propagates
  its exit code (0 PASS / 1 FAIL / 2 setup / 3 no-engine SKIP).
  `--dry-run` prints the exact command instead. The loader itself
  never claims engine proof; that stays with Godot 4.7.2 via the
  runner, verbatim stdout/stderr.

## Usage

```sh
# from an extracted consolidated tree
python3 loader.py --root /path/to/busker-consolidated-v8 list
python3 loader.py --root /path/to/busker-consolidated-v8 show sample-save
python3 loader.py --root /path/to/busker-consolidated-v8 verify --strict
python3 loader.py --root /path/to/busker-consolidated-v8 check --strict
python3 loader.py --root /path/to/busker-consolidated-v8 check --json
python3 loader.py --root /path/to/busker-consolidated-v8 \
    run --static --dry-run sample-save sample-rhythm
python3 loader.py --root /path/to/busker-consolidated-v8 \
    run --static --godot /path/to/godot sample-save

# dev layout (this workspace): manifest SKIP, discovery/cross-check live
python3 loader.py --root ~/workspace/busker check
```

Exit codes: `0` pass, `1` verification/check failure (for `run`, the
runner's own exit code), `2` usage/setup error.

## Tests

```sh
cd workspace/busker/loader
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests
```

Synthetic consolidated tree only — no engine, no network, no
dependence on the tarball. Real-tree verification (extract, `check
--strict`, dev-layout `check`) is recorded in `loader-report.md`.

## Blockers / non-goals

Engine proof for all 59 templates: Godot 4.7.2 headless run of the
consolidated v8 payload (v7 + installed-layout CLI fixes; templates
unchanged) passed 59/59; local SKIP
exit 3 when no engine is present, never fake-PASS. Licence/D1/provider/
clearance C-37b UNKNOWN/owners/publish unchanged; draft PR only,
HAL merges. Not an installer: no copy/install/uninstall, no PATH or
rc edits, no signing, no update channel — those stay gated behind
the installer spec and recorded decisions.
