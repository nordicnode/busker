// LGPL isolation/removal, applied to a staged artefact tree.
//
// Classification (lgpl-isolation.mjs) and the prune plan
// (deps-prune.mjs) only described the disposition; nothing carried
// it out, so a staged tree built from an installed upstream still
// contained the sharp/libvips LGPL-3.0 payload (dev-only, via
// miniflare) and every platform variant of the @opentui/core-*
// MIT AND LGPL-2.1-or-later native payload.
//
// This script is the carrying-out step, against an explicit staged
// copy (never the repo tree):
//   sharp family        removed whole (sharp, @img/sharp-*,
//                       @img/sharp-libvips-*) wherever it sits under
//                       a node_modules directory in the stage.
//   @opentui/core-*     other-platform variants removed; the one
//                       target variant kept in place (resolution
//                       expects it beside @opentui/core) and isolated
//                       by notice: third-party-licences/opentui-core/
//                       records the component, its licence expression
//                       and that a corresponding-source offer is
//                       still required before distribution.
// Post-stage verification re-scans the tree and fails closed if any
// sharp payload remains or more than the target opentui variant is
// present. Isolation-by-notice is not legal clearance, no Busker
// licence is assumed or granted, publish_authorized stays false and
// ship stays NO-GO until the source offer exists (Mikey/legal).
//
// Safety: refuses to run on the repo/cli/upstream tree, a home or
// root directory, a missing/non-directory stage, or through a
// symlinked stage root. Removal only ever unlinks inside the stage;
// symlinked payload dirs are unlinked, never followed.
// Usage: node cli/scripts/lgpl-stage.mjs --stage <dir>
//          [--platform linux] [--arch x64] [--musl] [--dry-run]

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { variantOf } from "./deps-prune.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

export const ISOLATION_NOTICE_PATH = join(
  "third-party-licences",
  "opentui-core",
  "ISOLATION.json",
);

export function isSharpPayload(name) {
  return (
    name === "sharp" ||
    name.startsWith("@img/sharp-") ||
    name.startsWith("@img/sharp-libvips-")
  );
}

// Package dirs directly under any node_modules in the tree, as
// { name, path } with scoped names joined. Symlinked dirs are
// reported but never descended into.
export function findPayloads(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.name === "node_modules" && (entry.isDirectory() || entry.isSymbolicLink())) {
        if (entry.isSymbolicLink()) continue;
        for (const pkg of readdirSync(path, { withFileTypes: true })) {
          if (pkg.name.startsWith("@")) {
            const scope = join(path, pkg.name);
            if (!pkg.isDirectory()) continue;
            for (const sub of readdirSync(scope, { withFileTypes: true })) {
              found.push({ name: `${pkg.name}/${sub.name}`, path: join(scope, sub.name) });
            }
          } else if (!pkg.name.startsWith(".")) {
            found.push({ name: pkg.name, path: join(path, pkg.name) });
          }
        }
        continue; // payload internals are not scanned for more payloads
      }
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(root);
  return found;
}

function assertStageSafe(stage) {
  if (typeof stage !== "string" || !stage) throw new Error("stage_required");
  const abs = resolve(stage);
  if (!existsSync(abs)) throw new Error("stage_not_a_directory");
  if (lstatSync(abs).isSymbolicLink()) throw new Error("stage_is_symlink");
  if (!lstatSync(abs).isDirectory()) throw new Error("stage_not_a_directory");
  const real = realpathSync(abs);
  const forbidden = [realpathSync(cliDir), realpathSync(join(cliDir, "..")), homedir(), sep];
  for (const bad of forbidden) {
    if (real === bad || bad.startsWith(real + sep)) {
      throw new Error("stage_is_repo_or_home");
    }
  }
  if (real.startsWith(realpathSync(cliDir) + sep)) {
    throw new Error("stage_inside_repo");
  }
  return real;
}

export function stageLgpl(stage, { platform = "linux", arch = "x64", musl = false, dryRun = false } = {}) {
  const root = assertStageSafe(stage);
  const payloads = findPayloads(root);
  const removed = [];
  const keptOpentui = [];
  for (const p of payloads) {
    if (isSharpPayload(p.name)) {
      removed.push({ name: p.name, reason: "sharp-lgpl-removed" });
      if (!dryRun) rmSync(p.path, { recursive: true, force: true });
      continue;
    }
    if (p.name.startsWith("@opentui/core-")) {
      const v = variantOf(p.name);
      const isTarget =
        v && v.platform === platform && v.arch === arch && v.musl === musl;
      if (isTarget) {
        keptOpentui.push(p.name);
      } else {
        removed.push({ name: p.name, reason: "opentui-other-platform-removed" });
        if (!dryRun) rmSync(p.path, { recursive: true, force: true });
      }
    }
  }
  // Isolate the kept variant by notice. The record states what is
  // still owed; it does not invent a source offer.
  const notice = {
    component: keptOpentui[0] ?? null,
    licence: "MIT AND LGPL-2.1-or-later",
    disposition: "isolate-notice-gated",
    notice_included: keptOpentui.length > 0,
    source_offer: null,
    source_offer_required: true,
    publish_authorized: false,
    ship: "NO-GO until corresponding-source offer exists (Mikey/legal)",
  };
  if (!dryRun && keptOpentui.length) {
    const noticePath = join(root, ISOLATION_NOTICE_PATH);
    mkdirSync(dirname(noticePath), { recursive: true });
    writeFileSync(noticePath, JSON.stringify(notice, null, 2) + "\n");
  }
  // Post-stage verification (skipped on dry-run: nothing changed).
  const remaining = dryRun ? payloads : findPayloads(root);
  const sharpLeft = remaining.filter((p) => isSharpPayload(p.name));
  const opentuiLeft = remaining.filter((p) => p.name.startsWith("@opentui/core-"));
  const ok =
    dryRun ||
    (sharpLeft.length === 0 &&
      opentuiLeft.length === keptOpentui.length &&
      keptOpentui.length <= 1);
  return {
    ok,
    dry_run: dryRun,
    removed,
    kept_opentui: keptOpentui,
    sharp_remaining: sharpLeft.map((p) => p.name),
    opentui_remaining: opentuiLeft.map((p) => p.name),
    notice,
    publish_authorized: false,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    const result = stageLgpl(value("--stage"), {
      platform: value("--platform") ?? "linux",
      arch: value("--arch") ?? "x64",
      musl: args.includes("--musl"),
      dryRun: args.includes("--dry-run"),
    });
    console.log(
      `lgpl-stage removed ${result.removed.length} kept-opentui ` +
        `${result.kept_opentui.join(",") || "none"} sharp-remaining ` +
        `${result.sharp_remaining.length} publish_authorized false`,
    );
    if (!result.ok) process.exit(1);
  } catch (err) {
    console.error(`lgpl-stage refused: ${err.message}`);
    process.exit(1);
  }
}
