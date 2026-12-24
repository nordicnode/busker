// Selective repo-native landing of nordicnode008@gmail.com's
// 2026-12-23 deliveries (lgpl 23892B ok45, installer-checksum
// 24307B ok95, update-consent 23457B ok96, fork-gate 18340B
// ok109, atomicity ok105; exact chunks not received HAL-side,
// summary only, not verbatim). Gaps reproduced on main 467ac6e:
// aliased/bundled sharp survived staging with ok:true, an
// "unsigned-unsigned-..." string passed as a signature, and
// hardlinked files were edited/written/patched. Keychain canary
// parked, untouched. No licence assumed, ship NO-GO.

import assert from "node:assert/strict";
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { stageLgpl } from "../scripts/lgpl-stage.mjs";
import { executeAgentToolCalls } from "../src/busker/agent-tools.mjs";
import {
  assessInstallPlan, isSignatureRef as installerSigRef,
} from "../src/busker/installer-gate.mjs";
import {
  assessUpdate, isSignatureRef as updateSigRef,
} from "../src/busker/update-gate.mjs";

function stage() {
  return mkdtempSync(join(tmpdir(), "busker-008-stage-"));
}

test("lgpl-stage: npm-aliased sharp (innocuous dir, manifest name sharp) is removed", () => {
  const root = stage();
  mkdirSync(join(root, "node_modules", "image-lib"), { recursive: true });
  writeFileSync(
    join(root, "node_modules", "image-lib", "package.json"),
    JSON.stringify({ name: "sharp", version: "1.0.0" }),
  );
  const r = stageLgpl(root, {});
  assert.equal(existsSync(join(root, "node_modules", "image-lib")), false);
  assert.equal(r.ok, true);
});

test("lgpl-stage: bundled nested sharp inside a payload is removed", () => {
  const root = stage();
  mkdirSync(join(root, "node_modules", "miniflare", "node_modules", "sharp"), { recursive: true });
  writeFileSync(
    join(root, "node_modules", "miniflare", "package.json"),
    JSON.stringify({ name: "miniflare" }),
  );
  const r = stageLgpl(root, {});
  assert.equal(
    existsSync(join(root, "node_modules", "miniflare", "node_modules", "sharp")),
    false,
  );
  assert.equal(r.ok, true);
});

test("lgpl-stage: declared alias/catalog/overrides/bundled refs block ok", () => {
  const root = stage();
  mkdirSync(join(root, "app"), { recursive: true });
  writeFileSync(join(root, "app", "package.json"), JSON.stringify({
    name: "app",
    dependencies: { "image-lib": "npm:sharp@1.0.0", sharp: "catalog:" },
    overrides: { "@img/sharp-linux-x64": "1.0.0" },
    bundledDependencies: ["sharp"],
  }));
  const r = stageLgpl(root, {});
  assert.equal(r.ok, false);
  assert.ok(r.blockers.length >= 3);
  assert.equal(r.publish_authorized, false);
});

test("lgpl-stage: multiline and concatenated source imports block ok", () => {
  const root = stage();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "src", "a.mjs"),
    "import img\n  from\n  'sh' + 'arp';\nexport default img;\n",
  );
  const r = stageLgpl(root, {});
  assert.equal(r.ok, false);
  assert.ok(r.blockers.some((b) => b.reason === "source-lgpl-import"));
});

test("lgpl-stage: symlinked scope is a blocker, never removed through", () => {
  const root = stage();
  const outside = stage();
  mkdirSync(join(outside, "sharp-linux-x64"), { recursive: true });
  writeFileSync(join(outside, "sharp-linux-x64", "payload.bin"), "x");
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(outside, join(root, "node_modules", "@img"));
  const r = stageLgpl(root, {});
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(outside, "sharp-linux-x64", "payload.bin")), true);
});

const PLAN = {
  channel: "npm", platform: "linux", arch: "x64",
  url: "https://busker.dev/releases/busker.tgz",
  sha256: "a".repeat(64), sizeBytes: 1000,
  termsShown: true, termsAccepted: true, licenceNoticeShown: true,
  pipeToShell: false, requiresAdmin: false, installScope: "user",
  pathChange: false, bundledOffers: false, telemetryBundled: false,
  signupBundled: false, atomicReplace: true, rollbackAvailable: true,
  diskFreeBytes: 100000,
};

test("installer/update: unsigned-as-signed strings never pass", () => {
  for (const signature of [
    "unsigned-unsigned-unsigned-unsigned",
    "UNSIGNED_UNSIGNED_UNSIGNED_UNSIGNED",
    "not-signed-not-signed-not-signed-1",
    "placeholder-placeholder-placeholder",
    "none-none-none-none-none-none-none",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "abababababababababababababababab",
  ]) {
    assert.equal(installerSigRef(signature), false, signature);
    assert.equal(updateSigRef(signature), false, signature);
    const r = assessInstallPlan({ paused: false, plan: { ...PLAN, signature } });
    assert.equal(r.ok, false, signature);
    assert.equal(r.installAuthorized, false);
  }
  const good = "c2lnbmF0dXJlLXBsYWNlaG9sZGVyLWZvci10ZXN0cw==";
  // A reference-shaped string passes the shape check only; it is
  // not cryptographic verification and no signed claim is made.
  assert.equal(installerSigRef(good), true);
  const manifest = {
    version: "0.2.0", channel: "stable", platform: "linux", arch: "x64",
    url: "https://busker.dev/releases/busker.tgz",
    sha256: "a".repeat(64), signature: "unsigned".repeat(6),
    sizeBytes: 1000, changelogShown: true, termsVersion: "2026-12-23",
    licenceNoticeShown: true, rollbackAvailable: true,
  };
  const u = assessUpdate({
    paused: false, checkOptedIn: true, installConsent: true,
    currentVersion: "0.1.0", channel: "stable", platform: "linux",
    arch: "x64", acceptedTermsVersion: "2026-12-23", manifest,
  });
  assert.equal(u.ok, false);
  assert.equal(u.installAuthorized, false);
});

async function runTool(project, name, args) {
  const { results } = await executeAgentToolCalls(
    [{ id: "1", name, arguments: JSON.stringify(args) }],
    { cwd: project, env: { HOME: project }, approveTools: true },
  );
  return results[0];
}

test("atomicity: hardlinked file refused for write/edit/patch, content intact", async () => {
  const project = stage();
  writeFileSync(join(project, "main.gd"), "extends Node\n");
  linkSync(join(project, "main.gd"), join(project, "alias.gd"));
  for (const [name, args] of [
    ["write", { path: "main.gd", content: "changed\n" }],
    ["edit", { path: "main.gd", oldString: "Node", newString: "Node2D" }],
    ["patch", {
      patchText: "*** Begin Patch\n*** Update File: main.gd\n@@\n-extends Node\n+extends Node2D\n*** End Patch",
    }],
    ["patch", {
      patchText: "*** Begin Patch\n*** Delete File: main.gd\n*** End Patch",
    }],
  ]) {
    const r = await runTool(project, name, args);
    assert.equal(r.is_error, true, `${name}: ${r.content}`);
    assert.match(r.content, /hardlinked/);
  }
  assert.equal(readFileSync(join(project, "main.gd"), "utf8"), "extends Node\n");
  assert.equal(readFileSync(join(project, "alias.gd"), "utf8"), "extends Node\n");
});

test("atomicity: patch through a symlink refused, target intact", async () => {
  const project = stage();
  writeFileSync(join(project, "real.gd"), "extends Node\n");
  symlinkSync(join(project, "real.gd"), join(project, "linked.gd"));
  const r = await runTool(project, "patch", {
    patchText: "*** Begin Patch\n*** Update File: linked.gd\n@@\n-extends Node\n+extends Node2D\n*** End Patch",
  });
  assert.equal(r.is_error, true, r.content);
  assert.match(r.content, /symlink/);
  assert.equal(readFileSync(join(project, "real.gd"), "utf8"), "extends Node\n");
});
