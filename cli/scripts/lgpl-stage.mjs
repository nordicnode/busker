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
  readFileSync,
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

// Package dirs under any node_modules in the tree, including
// nested/bundled node_modules inside a payload (a bundled sharp
// copy inside e.g. miniflare is still a shipped LGPL payload).
// Each entry carries the directory name plus the manifest name
// from its package.json: an npm alias installs sharp under an
// innocuous directory name, so classification must use both.
// Symlinked payload dirs are reported but never descended into;
// a symlinked scope dir (@img -> elsewhere) is reported as a
// blocker payload, never removed through the link.
function manifestName(dir) {
  try {
    const raw = readFileSync(join(dir, "package.json"), "utf8");
    if (raw.length > 1_000_000) return null;
    const name = JSON.parse(raw)?.name;
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

export function findPayloads(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.name === "node_modules" && (entry.isDirectory() || entry.isSymbolicLink())) {
        if (entry.isSymbolicLink()) {
          found.push({ name: "node_modules", path, symlinkedScope: true });
          continue;
        }
        let pkgs;
        try { pkgs = readdirSync(path, { withFileTypes: true }); } catch { continue; }
        for (const pkg of pkgs) {
          if (pkg.name.startsWith("@")) {
            const scope = join(path, pkg.name);
            if (pkg.isSymbolicLink() || !pkg.isDirectory()) {
              found.push({ name: pkg.name, path: scope, symlinkedScope: true });
              continue;
            }
            let subs;
            try { subs = readdirSync(scope, { withFileTypes: true }); } catch { continue; }
            for (const sub of subs) {
              const subPath = join(scope, sub.name);
              found.push({
                name: `${pkg.name}/${sub.name}`,
                manifestName: sub.isDirectory() ? manifestName(subPath) : null,
                path: subPath,
              });
              if (sub.isDirectory()) walk(subPath, depth + 1);
            }
          } else if (!pkg.name.startsWith(".")) {
            const pkgPath = join(path, pkg.name);
            found.push({
              name: pkg.name,
              manifestName: pkg.isDirectory() ? manifestName(pkgPath) : null,
              path: pkgPath,
            });
            if (pkg.isDirectory()) walk(pkgPath, depth + 1);
          }
        }
        continue;
      }
      if (entry.isDirectory()) walk(path, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

function payloadNames(p) {
  return [p.name, p.manifestName].filter(Boolean);
}

function isSharpEntry(p) {
  return payloadNames(p).some((n) => isSharpPayload(n));
}

function opentuiVariantName(p) {
  return payloadNames(p).find((n) => n.startsWith("@opentui/core-")) ?? null;
}

// Declared references that survive payload removal: a staged
// manifest still declaring sharp (directly, via npm: alias,
// catalog:, overrides, or bundledDependencies) or a non-target
// opentui variant means the stage is not clean, however empty
// node_modules looks. Source files importing sharp/opentui --
// including multiline imports and string concatenation such as
// 'sh' + 'arp' -- are likewise blockers, not silent passes.
const DEP_FIELDS = [
  "dependencies", "devDependencies", "optionalDependencies",
  "peerDependencies",
];
const SOURCE_EXT = /\.(?:mjs|cjs|js|ts|mts|cts)$/;

function specTarget(spec) {
  if (typeof spec !== "string") return null;
  const alias = /^npm:((?:@[^/]+\/)?[^@]+)@/.exec(spec.trim());
  return alias ? alias[1] : null;
}

function declaredBlockers(root, targetOpentui) {
  const blockers = [];
  const checkRef = (where, key, spec) => {
    const target = specTarget(spec);
    const names = [key, target].filter(Boolean);
    for (const name of names) {
      if (isSharpPayload(name)) {
        blockers.push({ where, ref: name, reason: "declared-sharp-reference" });
      } else if (name.startsWith("@opentui/core-") && name !== targetOpentui) {
        blockers.push({ where, ref: name, reason: "declared-opentui-variant" });
      }
    }
    if (typeof spec === "string" && spec.trim().startsWith("catalog:") &&
        (isSharpPayload(key) || key.startsWith("@opentui/core-"))) {
      blockers.push({ where, ref: key, reason: "catalog-lgpl-reference" });
    }
  };
  const walkOverrides = (where, node, depth) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === "string") checkRef(where, k, v);
      else walkOverrides(where, v, depth + 1);
    }
  };
  let scanned = 0;
  const walk = (dir, depth, inModules) => {
    if (depth > 12 || scanned > 20000) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const rel = path.slice(root.length + 1);
      if (entry.isDirectory()) {
        walk(path, depth + 1, inModules || entry.name === "node_modules");
        continue;
      }
      if (!entry.isFile()) continue;
      scanned += 1;
      if (entry.name === "package.json") {
        let manifest;
        try {
          const raw = readFileSync(path, "utf8");
          if (raw.length > 1_000_000) continue;
          manifest = JSON.parse(raw);
        } catch { continue; }
        for (const field of DEP_FIELDS) {
          const deps = manifest?.[field];
          if (deps && typeof deps === "object") {
            for (const [k, v] of Object.entries(deps)) checkRef(rel, k, v);
          }
        }
        walkOverrides(rel, manifest?.overrides, 0);
        walkOverrides(rel, manifest?.pnpm?.overrides, 0);
        for (const field of ["bundledDependencies", "bundleDependencies"]) {
          const list = manifest?.[field];
          if (Array.isArray(list)) {
            for (const name of list) {
              if (typeof name === "string") checkRef(rel, name, null);
            }
          }
        }
        const catalog = manifest?.workspaces?.catalog ?? manifest?.catalog;
        if (catalog && typeof catalog === "object") {
          for (const [k, v] of Object.entries(catalog)) checkRef(rel, k, v);
        }
      } else if (!inModules && SOURCE_EXT.test(entry.name)) {
        let text;
        try {
          text = readFileSync(path, "utf8");
          if (text.length > 2_000_000) continue;
        } catch { continue; }
        // Collapse string concatenation ('sh' + 'arp', "sh" +
        // `arp`) and whitespace so multiline/concat imports are
        // seen as the module specifier they build.
        const flat = text.replace(/['"`]\s*\+\s*['"`]/g, "");
        if (/(?:from|require\s*\(|import\s*\()\s*['"`](?:sharp|@img\/sharp|@opentui\/core-)/.test(flat)) {
          blockers.push({ where: rel, ref: "source-import", reason: "source-lgpl-import" });
        }
      }
    }
  };
  walk(root, 0, false);
  return blockers;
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
  const blockers = [];
  for (const p of payloads) {
    if (p.symlinkedScope) {
      blockers.push({ where: p.path.slice(root.length + 1), ref: p.name, reason: "symlinked-scope-not-scanned" });
      continue;
    }
    if (isSharpEntry(p)) {
      removed.push({ name: p.name, reason: "sharp-lgpl-removed" });
      if (!dryRun) rmSync(p.path, { recursive: true, force: true });
      continue;
    }
    const variantName = opentuiVariantName(p);
    if (variantName) {
      const v = variantOf(variantName);
      const isTarget =
        v && v.platform === platform && v.arch === arch && v.musl === musl;
      if (isTarget) {
        keptOpentui.push(variantName);
      } else {
        removed.push({ name: variantName, reason: "opentui-other-platform-removed" });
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
  const sharpLeft = dryRun
    ? []
    : remaining.filter((p) => isSharpEntry(p));
  const opentuiLeft = dryRun
    ? keptOpentui.map((name) => ({ name }))
    : remaining.filter((p) => opentuiVariantName(p));
  // Declared/source references are scanned on the post-stage tree
  // (on dry-run, the current tree): removal of payloads does not
  // clear a manifest or import that still names them.
  blockers.push(...declaredBlockers(root, keptOpentui[0] ?? null));
  const ok =
    blockers.length === 0 &&
    sharpLeft.length === 0 &&
    opentuiLeft.length === keptOpentui.length &&
    keptOpentui.length <= 1;
  return {
    ok,
    dry_run: dryRun,
    removed,
    kept_opentui: keptOpentui,
    sharp_remaining: sharpLeft.map((p) => p.manifestName ?? p.name),
    opentui_remaining: opentuiLeft.map((p) => opentuiVariantName(p) ?? p.name),
    blockers,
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
