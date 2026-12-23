#!/usr/bin/env python3
"""Busker loader — PROTOTYPE, NOT SHIPPED. Local draft only.

Minimal read-only loader for the consolidated Busker delivery
(`busker-consolidated-v6`): discovers the Godot templates and the
headless runner, cross-checks them against INDEX.md and the runner
registry, verifies MANIFEST.sha256, and can delegate a run to the
headless runner. It writes nothing, downloads nothing, installs
nothing, and never invents a PASS: engine proof still belongs to
the runner under a real Godot binary (no engine = SKIP, exit 3).

Accepted --root layouts:
  consolidated  <root>/INDEX.md, <root>/MANIFEST.sha256,
                <root>/cli/godot/sample-*/, <root>/cli/godot/headless-runner/
  godot         <root>/sample-*/, <root>/headless-runner/
                (manifest/INDEX picked up from ../../ when they are the
                consolidated ones; INDEX may also sit at <root>/INDEX.md,
                the landing layout)
  dev           <root>/sample-*/, <root>/headless-runner/ with no
                consolidated manifest (the busker workspace layout);
                manifest verification reports SKIP, never PASS

Usage:
    python3 loader.py [--root PATH] list [--json]
    python3 loader.py [--root PATH] show TEMPLATE [--json]
    python3 loader.py [--root PATH] verify [--strict] [--json]
    python3 loader.py [--root PATH] check [--strict] [--json]
    python3 loader.py [--root PATH] run [--static] [--godot PATH]
                      [--timeout SECONDS] [--dry-run] [TEMPLATE ...]

Exit codes: 0 pass, 1 verification/check failure (or the runner's
own exit code for `run`), 2 usage/setup error.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

PASS_MARKER_RE = re.compile(r"SAMPLE_[A-Z0-9_]+_PASS")
FAIL_MARKER_RE = re.compile(r"SAMPLE_[A-Z0-9_]+_FAIL")
TEST_METHOD_RE = re.compile(r"^\s*def test_", re.M)
MANIFEST_LINE_RE = re.compile(r"^([0-9a-f]{64})  (.+)$")
TEMPLATE_NAME_RE = re.compile(r"^sample-[a-z0-9][a-z0-9-]*$")


class LoaderError(Exception):
    """Setup/usage problem: exit 2."""


@dataclass
class Template:
    name: str
    path: str  # path relative to the godot dir, e.g. sample-save
    files: int
    bytes: int
    static_tests: int
    pass_marker: str | None
    fail_marker: str | None
    has_project: bool
    has_engine_test: bool
    problems: list[str] = field(default_factory=list)


@dataclass
class Layout:
    kind: str  # consolidated | godot | dev
    root: Path  # path given / resolved anchor
    godot_dir: Path  # dir containing sample-*/ and headless-runner/
    manifest: Path | None  # consolidated MANIFEST.sha256, if found
    manifest_base: Path | None  # dir manifest paths are relative to
    index: Path | None

    @property
    def runner(self) -> Path:
        return self.godot_dir / "headless-runner" / "run_headless.py"


def _is_consolidated_manifest(path: Path) -> bool:
    try:
        text = path.read_text(encoding="utf-8", errors="strict")
    except (OSError, UnicodeDecodeError):
        return False
    return "./cli/godot/" in text and "./INDEX.md" in text


def discover_layout(root: Path) -> Layout:
    root = root.expanduser()
    if not root.is_dir():
        raise LoaderError(f"root is not a directory: {root}")
    root = root.resolve()

    # consolidated: <root>/cli/godot/sample-*
    godot = root / "cli" / "godot"
    if godot.is_dir() and any(godot.glob("sample-*")):
        manifest = root / "MANIFEST.sha256"
        index = root / "INDEX.md"
        return Layout(
            kind="consolidated",
            root=root,
            godot_dir=godot,
            manifest=manifest if manifest.is_file() else None,
            manifest_base=root if manifest.is_file() else None,
            index=index if index.is_file() else None,
        )

    # godot or dev: <root>/sample-* + <root>/headless-runner/
    if any(p.is_dir() for p in root.glob("sample-*")):
        manifest = None
        manifest_base = None
        candidate = root.parent.parent / "MANIFEST.sha256"
        if candidate.is_file() and _is_consolidated_manifest(candidate):
            manifest, manifest_base = candidate, candidate.parent
            kind = "godot"
        else:
            kind = "dev"
        index = None
        for cand in (root / "INDEX.md", root.parent.parent / "INDEX.md"):
            if cand.is_file() and parse_index(cand):
                index = cand
                break
        return Layout(
            kind=kind,
            root=root,
            godot_dir=root,
            manifest=manifest,
            manifest_base=manifest_base,
            index=index,
        )

    raise LoaderError(
        f"no Busker layout under {root}: expected cli/godot/sample-*/ "
        f"(consolidated) or sample-*/ + headless-runner/ (godot/dev)"
    )


def _template_files(path: Path) -> list[Path]:
    return sorted(
        p
        for p in path.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"
    )


def discover_templates(layout: Layout) -> list[Template]:
    templates: list[Template] = []
    for path in sorted(layout.godot_dir.glob("sample-*")):
        if not path.is_dir():
            continue
        problems: list[str] = []
        if not TEMPLATE_NAME_RE.match(path.name):
            problems.append(f"invalid template name: {path.name}")
        files = _template_files(path)
        engine_test = path / "tests" / "engine_test.gd"
        pass_marker = fail_marker = None
        if engine_test.is_file():
            text = engine_test.read_text(encoding="utf-8", errors="ignore")
            passes = sorted(set(PASS_MARKER_RE.findall(text)))
            fails = sorted(set(FAIL_MARKER_RE.findall(text)))
            if len(passes) == 1:
                pass_marker = passes[0]
            else:
                problems.append(
                    f"engine_test.gd PASS markers {passes}, expected exactly 1"
                )
            if len(fails) == 1:
                fail_marker = fails[0]
            elif len(fails) > 1:
                problems.append(
                    f"engine_test.gd FAIL markers {fails}, expected at most 1"
                )
            if pass_marker and fail_marker and (
                pass_marker.removesuffix("_PASS")
                != fail_marker.removesuffix("_FAIL")
            ):
                problems.append(
                    f"marker pair mismatch: {pass_marker} vs {fail_marker}"
                )
        else:
            problems.append("missing tests/engine_test.gd")
        static_tests = 0
        for test_file in sorted(path.glob("tests/test_*.py")):
            static_tests += len(
                TEST_METHOD_RE.findall(
                    test_file.read_text(encoding="utf-8", errors="ignore")
                )
            )
        has_project = (path / "project.godot").is_file()
        if not has_project:
            problems.append("missing project.godot")
        templates.append(
            Template(
                name=path.name,
                path=path.name,
                files=len(files),
                bytes=sum(p.stat().st_size for p in files),
                static_tests=static_tests,
                pass_marker=pass_marker,
                fail_marker=fail_marker,
                has_project=has_project,
                has_engine_test=engine_test.is_file(),
                problems=problems,
            )
        )
    if not templates:
        raise LoaderError(f"no sample-* templates under {layout.godot_dir}")
    return templates


def parse_index(index: Path) -> dict[str, dict]:
    """Template table rows from INDEX.md, keyed by template name."""
    rows: dict[str, dict] = {}
    for line in index.read_text(encoding="utf-8", errors="ignore").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < 5:
            continue
        name = cells[0].strip("`")
        if not TEMPLATE_NAME_RE.match(name):
            continue
        try:
            rows[name] = {
                "files": int(cells[1].replace(",", "")),
                "bytes": int(cells[2].replace(",", "")),
                "static_tests": int(cells[3].replace(",", "")),
                "pass_marker": cells[4].strip("`"),
            }
        except ValueError:
            continue
    return rows


def parse_runner_registry(runner: Path) -> dict[str, str]:
    """TEMPLATES dict from run_headless.py, parsed, never imported."""
    if not runner.is_file():
        raise LoaderError(f"headless runner not found: {runner}")
    tree = ast.parse(runner.read_text(encoding="utf-8"), filename=str(runner))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "TEMPLATES" for t in node.targets
        ):
            value = ast.literal_eval(node.value)
            if isinstance(value, dict) and all(
                isinstance(k, str) and isinstance(v, str)
                for k, v in value.items()
            ):
                return dict(value)
            raise LoaderError("runner TEMPLATES is not a str->str dict")
    raise LoaderError(f"no TEMPLATES dict in {runner}")


@dataclass
class ManifestResult:
    status: str  # PASS | FAIL | SKIP
    entries: int
    ok: int
    missing: list[str] = field(default_factory=list)
    mismatched: list[str] = field(default_factory=list)
    malformed: list[str] = field(default_factory=list)
    duplicates: list[str] = field(default_factory=list)
    unsafe: list[str] = field(default_factory=list)
    extras: list[str] = field(default_factory=list)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_manifest(layout: Layout, strict: bool = False) -> ManifestResult:
    if layout.manifest is None or layout.manifest_base is None:
        return ManifestResult(status="SKIP", entries=0, ok=0)
    base = layout.manifest_base
    result = ManifestResult(status="PASS", entries=0, ok=0)
    seen: set[str] = set()
    listed: set[Path] = set()
    lines = layout.manifest.read_text(
        encoding="utf-8", errors="strict"
    ).splitlines()
    for lineno, line in enumerate(lines, 1):
        if not line.strip():
            continue
        match = MANIFEST_LINE_RE.match(line)
        if not match:
            result.malformed.append(f"line {lineno}: {line!r}")
            continue
        expected, rel = match.groups()
        result.entries += 1
        if rel in seen:
            result.duplicates.append(rel)
            continue
        seen.add(rel)
        rel_path = Path(rel)
        if rel_path.is_absolute() or ".." in rel_path.parts:
            result.unsafe.append(rel)
            continue
        target = (base / rel_path)
        # Refuse escapes through symlinked parents as well as `..`.
        try:
            resolved = target.resolve()
            resolved.relative_to(base.resolve())
        except (ValueError, RuntimeError):
            result.unsafe.append(rel)
            continue
        listed.add(resolved)
        if not target.is_file() or target.is_symlink():
            result.missing.append(rel)
            continue
        if _sha256(target) != expected:
            result.mismatched.append(rel)
            continue
        result.ok += 1
    # Extras: real files under base the manifest does not list
    # (the manifest itself is the one expected unlisted file).
    manifest_resolved = layout.manifest.resolve()
    for path in sorted(base.rglob("*")):
        if not path.is_file() or "__pycache__" in path.parts:
            continue
        if path.suffix == ".pyc":
            continue
        resolved = path.resolve()
        if resolved == manifest_resolved or resolved in listed:
            continue
        result.extras.append(str(path.relative_to(base)))
    failed = (
        result.missing
        or result.mismatched
        or result.malformed
        or result.duplicates
        or result.unsafe
        or (strict and result.extras)
    )
    result.status = "FAIL" if failed else "PASS"
    return result


def cross_check(layout: Layout, templates: list[Template]) -> list[str]:
    """INDEX + runner-registry agreement; returns problem strings."""
    problems: list[str] = []
    for template in templates:
        problems.extend(f"{template.name}: {p}" for p in template.problems)

    registry = parse_runner_registry(layout.runner)
    discovered = {t.name: t for t in templates}
    for name in sorted(set(registry) - set(discovered)):
        problems.append(f"runner registry has {name}, not discovered on disk")
    for name in sorted(set(discovered) - set(registry)):
        problems.append(f"{name} discovered on disk, absent from runner registry")
    for name in sorted(set(registry) & set(discovered)):
        marker = discovered[name].pass_marker
        if marker is not None and registry[name] != marker:
            problems.append(
                f"{name}: runner marker {registry[name]} != "
                f"engine_test.gd marker {marker}"
            )

    if layout.index is not None:
        rows = parse_index(layout.index)
        if not rows:
            problems.append(f"INDEX {layout.index} has no template table rows")
        for name in sorted(set(rows) - set(discovered)):
            problems.append(f"INDEX lists {name}, not discovered on disk")
        for name in sorted(set(discovered) - set(rows)):
            problems.append(f"{name} discovered on disk, absent from INDEX")
        for name in sorted(set(rows) & set(discovered)):
            row, template = rows[name], discovered[name]
            for key in ("files", "bytes", "static_tests", "pass_marker"):
                if row[key] != getattr(template, key):
                    problems.append(
                        f"{name}: INDEX {key}={row[key]} != disk "
                        f"{getattr(template, key)}"
                    )
    return problems


def _layout_dict(layout: Layout) -> dict:
    return {
        "kind": layout.kind,
        "root": str(layout.root),
        "godot_dir": str(layout.godot_dir),
        "runner": str(layout.runner),
        "manifest": str(layout.manifest) if layout.manifest else None,
        "index": str(layout.index) if layout.index else None,
    }


def _totals(templates: list[Template]) -> dict:
    return {
        "templates": len(templates),
        "files": sum(t.files for t in templates),
        "bytes": sum(t.bytes for t in templates),
        "static_tests": sum(t.static_tests for t in templates),
    }


def cmd_list(layout: Layout, as_json: bool) -> int:
    templates = discover_templates(layout)
    if as_json:
        print(
            json.dumps(
                {
                    "layout": _layout_dict(layout),
                    "totals": _totals(templates),
                    "templates": [asdict(t) for t in templates],
                },
                indent=2,
            )
        )
    else:
        print(f"layout: {layout.kind}  godot_dir: {layout.godot_dir}")
        for t in templates:
            print(
                f"{t.name}  files={t.files} bytes={t.bytes} "
                f"static_tests={t.static_tests} marker={t.pass_marker}"
            )
        totals = _totals(templates)
        print(
            f"total: {totals['templates']} templates, {totals['files']} files, "
            f"{totals['bytes']} bytes, {totals['static_tests']} static tests"
        )
    return 0


def cmd_show(layout: Layout, name: str, as_json: bool) -> int:
    if not TEMPLATE_NAME_RE.match(name):
        raise LoaderError(f"invalid template name: {name!r}")
    templates = {t.name: t for t in discover_templates(layout)}
    if name not in templates:
        raise LoaderError(
            f"unknown template {name!r}; known: {', '.join(sorted(templates))}"
        )
    template = templates[name]
    if as_json:
        print(json.dumps(asdict(template), indent=2))
    else:
        for key, value in asdict(template).items():
            print(f"{key}: {value}")
        print(
            "runner command: "
            f"{sys.executable} {layout.runner} --static {name}"
        )
    return 0


def _print_manifest(result: ManifestResult) -> None:
    if result.status == "SKIP":
        print("manifest: SKIP (no consolidated manifest in this layout)")
        return
    print(
        f"manifest: {result.status} {result.ok}/{result.entries} OK, "
        f"missing={len(result.missing)} mismatched={len(result.mismatched)} "
        f"malformed={len(result.malformed)} duplicates={len(result.duplicates)} "
        f"unsafe={len(result.unsafe)} extras={len(result.extras)}"
    )
    for label in ("missing", "mismatched", "malformed", "duplicates", "unsafe", "extras"):
        for item in getattr(result, label):
            print(f"  {label}: {item}")


def cmd_verify(layout: Layout, strict: bool, as_json: bool) -> int:
    result = verify_manifest(layout, strict=strict)
    if as_json:
        print(json.dumps(asdict(result), indent=2))
    else:
        _print_manifest(result)
    return 0 if result.status in ("PASS", "SKIP") else 1


def cmd_check(layout: Layout, strict: bool, as_json: bool) -> int:
    templates = discover_templates(layout)
    problems = cross_check(layout, templates)
    manifest = verify_manifest(layout, strict=strict)
    ok = not problems and manifest.status in ("PASS", "SKIP")
    if as_json:
        print(
            json.dumps(
                {
                    "status": "PASS" if ok else "FAIL",
                    "layout": _layout_dict(layout),
                    "totals": _totals(templates),
                    "problems": problems,
                    "manifest": asdict(manifest),
                },
                indent=2,
            )
        )
    else:
        totals = _totals(templates)
        print(
            f"layout: {layout.kind}  templates: {totals['templates']}  "
            f"files: {totals['files']}  bytes: {totals['bytes']}  "
            f"static_tests: {totals['static_tests']}"
        )
        _print_manifest(manifest)
        for problem in problems:
            print(f"  problem: {problem}")
        print(f"OVERALL {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def cmd_run(
    layout: Layout,
    names: list[str],
    static: bool,
    godot: str | None,
    timeout: int | None,
    dry_run: bool,
) -> int:
    known = {t.name for t in discover_templates(layout)}
    for name in names:
        if not TEMPLATE_NAME_RE.match(name) or name not in known:
            raise LoaderError(f"unknown template: {name!r}")
    if not layout.runner.is_file():
        raise LoaderError(f"headless runner not found: {layout.runner}")
    command = [sys.executable, str(layout.runner)]
    if static:
        command.append("--static")
    if godot:
        command += ["--godot", godot]
    if timeout is not None:
        command += ["--timeout", str(timeout)]
    command += names
    if dry_run:
        print(" ".join(command))
        return 0
    # Delegate verbatim; the runner owns PASS/FAIL/SKIP and its exit code.
    return subprocess.run(command, check=False).returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="loader.py",
        description="Busker consolidated-delivery loader "
        "(PROTOTYPE, NOT SHIPPED; read-only).",
    )
    parser.add_argument(
        "--root",
        default=".",
        help="consolidated root, cli/godot dir, or dev busker dir "
        "(default: current directory)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="discover and list templates")
    p_list.add_argument("--json", action="store_true")

    p_show = sub.add_parser("show", help="show one template")
    p_show.add_argument("template")
    p_show.add_argument("--json", action="store_true")

    p_verify = sub.add_parser("verify", help="verify MANIFEST.sha256")
    p_verify.add_argument("--strict", action="store_true",
                          help="fail on files not listed in the manifest")
    p_verify.add_argument("--json", action="store_true")

    p_check = sub.add_parser(
        "check", help="discovery + INDEX/runner cross-check + manifest"
    )
    p_check.add_argument("--strict", action="store_true")
    p_check.add_argument("--json", action="store_true")

    p_run = sub.add_parser("run", help="delegate to the headless runner")
    p_run.add_argument("--static", action="store_true")
    p_run.add_argument("--godot", default=None)
    p_run.add_argument("--timeout", type=int, default=None)
    p_run.add_argument("--dry-run", action="store_true",
                       help="print the runner command, do not execute it")
    p_run.add_argument("templates", nargs="*")

    args = parser.parse_args(argv)
    try:
        layout = discover_layout(Path(args.root))
        if args.command == "list":
            return cmd_list(layout, args.json)
        if args.command == "show":
            return cmd_show(layout, args.template, args.json)
        if args.command == "verify":
            return cmd_verify(layout, args.strict, args.json)
        if args.command == "check":
            return cmd_check(layout, args.strict, args.json)
        if args.command == "run":
            return cmd_run(
                layout,
                args.templates,
                args.static,
                args.godot,
                args.timeout,
                args.dry_run,
            )
    except LoaderError as error:
        print(f"loader: error: {error}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
