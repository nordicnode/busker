// Packaging/install smoke regressions (clean checkout, main 77274be).
// Measured: doctor/gate told a user without bun to run `bun install`,
// the install fix broke under paths with spaces, engines node>=22 was
// unenforced, and `npm pack` shipped tests/scripts/census JSON
// (6,520 files) because package.json had no `files` allowlist.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "../src/cli.mjs";
import { forkReadiness, shellQuotePath } from "../src/busker/fork.mjs";
import { findBun, formatRuntimeStatus, nodeVersionOk, runtimeStatus } from "../src/busker/runtime.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

async function capture(argv, opts = {}) {
  const lines = [];
  const code = await run(argv, { out: (s) => lines.push(s), err: () => {}, cwd: tmpdir(), ...opts });
  return { code, text: lines.join("\n") };
}

test("nodeVersionOk enforces engines >=22, junk fails closed", () => {
  assert.equal(nodeVersionOk("22.0.0"), true);
  assert.equal(nodeVersionOk("v24.22.1"), true);
  assert.equal(nodeVersionOk("20.19.0"), false);
  assert.equal(nodeVersionOk("banana"), false);
  assert.equal(nodeVersionOk(undefined), false);
  assert.equal(nodeVersionOk(24), false);
});

test("findBun searches PATH only, junk env fails closed", () => {
  const exists = (p) => p === join("/opt/bun/bin", "bun");
  assert.equal(findBun({ PATH: `/usr/bin:/opt/bun/bin` }, { exists, platform: "linux" }), join("/opt/bun/bin", "bun"));
  assert.equal(findBun({ PATH: "/usr/bin" }, { exists, platform: "linux" }), null);
  assert.equal(findBun({}, { exists }), null);
  assert.equal(findBun(null, { exists }), null);
  assert.equal(findBun({ PATH: 42 }, { exists }), null);
  assert.equal(
    findBun({ PATH: "/x" }, { exists: () => { throw new Error("junk"); }, platform: "linux" }),
    null,
  );
});

test("doctor reports node and missing bun with install hint", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-doctor-runtime-"));
  const { code, text } = await capture(["doctor"], {
    env: { XDG_CACHE_HOME: dir, PATH: "/nonexistent-busker-smoke" },
    readiness: { installed: true, deps: false, ready: false, fix: "cd '/x/upstream' && bun install --filter @opencode/cli" },
  });
  assert.equal(code, 0);
  assert.match(text, /Node: \d+\.\d+\.\d+ \(needs >=22\)/);
  assert.match(text, /Bun: not found on PATH — install it first \(https:\/\/bun\.sh\)/);
});

test("fork gate names missing bun before the bun install fix, never spawns", async () => {
  let spawned = false;
  const { code, text } = await capture(["run", "hi"], {
    env: { PATH: "/nonexistent-busker-smoke" },
    readiness: { installed: true, deps: false, ready: false, fix: "cd '/x/upstream' && bun install --filter @opencode/cli" },
    fork: async () => { spawned = true; return 0; },
  });
  assert.equal(code, 1);
  assert.equal(spawned, false);
  assert.match(text, /Bun is not on your PATH yet — install it first: https:\/\/bun\.sh/);
  assert.ok(text.indexOf("Bun is not") < text.indexOf("bun install"), "bun hint precedes the fix");
});

test("forkReadiness fix shell-quotes paths with spaces and quotes", () => {
  assert.equal(shellQuotePath("/a b/upstream"), "'/a b/upstream'");
  assert.equal(shellQuotePath("/a'b/upstream"), "'/a'\\''b/upstream'");
  const state = forkReadiness({ exists: (p) => p.endsWith("index.ts"), dir: "/my checkout/cli/upstream" });
  assert.equal(state.fix, "cd '/my checkout/cli/upstream' && bun install --filter @opencode/cli");
});

test("runtimeStatus/formatRuntimeStatus: old node is named, not hidden", () => {
  const status = runtimeStatus({ PATH: "" }, { nodeVersion: "20.0.0" });
  assert.equal(status.node.ok, false);
  assert.equal(status.bun.found, false);
  const lines = formatRuntimeStatus(status).join("\n");
  assert.match(lines, /Node: 20\.0\.0 — too old, Busker needs Node >=22/);
  assert.match(lines, /Bun: not found/);
});

test("package.json files allowlist ships runtime only, stays private", () => {
  const pkg = JSON.parse(readFileSync(join(cliDir, "package.json"), "utf8"));
  assert.equal(pkg.private, true, "no registry publish by assumption");
  assert.equal(pkg.engines.node, ">=22");
  assert.ok(Array.isArray(pkg.files), "files allowlist present");
  for (const entry of ["bin", "src", "godot", "upstream", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
    assert.ok(pkg.files.includes(entry), `files includes ${entry}`);
    assert.ok(existsSync(join(cliDir, entry)), `${entry} exists in checkout`);
  }
  for (const entry of ["test", "scripts", "SBOM.json", "ASSETS.json"]) {
    assert.ok(!pkg.files.includes(entry), `files excludes ${entry}`);
  }
  assert.equal(pkg.bin.busker, "bin/busker.js");
});

test("bin entry runs --version and doctor from a fresh HOME", () => {
  const home = mkdtempSync(join(tmpdir(), "busker-bin-home-"));
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, ".cache") };
  const version = execFileSync(process.execPath, [join(cliDir, "bin", "busker.js"), "--version"], { env, encoding: "utf8" });
  assert.match(version, /^busker \d+\.\d+\.\d+ \(opencode fork [0-9a-f]{7}\)\n$/);
  const doctor = execFileSync(process.execPath, [join(cliDir, "bin", "busker.js"), "doctor"], { env, encoding: "utf8" });
  assert.match(doctor, /Node: /);
  assert.match(doctor, /Bun: /);
  assert.match(doctor, /Fork prewarm: not done/);
});
