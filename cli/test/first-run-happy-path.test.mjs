// First-run happy path regressions (fresh HOME audit vs main 4e3d83f):
// Godot subdir detection, Google BYOK key aliases, --help before the
// fork-deps gate / prewarm, and strict prewarm/doctor/godot args.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byokStatus, detectGodotProject, run } from "../src/cli.mjs";
import { buskerConfigContent, forkEnv } from "../src/busker/fork.mjs";

async function capture(argv, opts = {}) {
  const lines = [];
  const errs = [];
  const code = await run(argv, {
    out: (s) => lines.push(s),
    err: (s) => errs.push(s),
    env: {},
    cwd: tmpdir(),
    ...opts,
  });
  return { code, text: lines.join("\n"), errText: errs.join("\n") };
}

const NOT_READY = { installed: true, deps: false, ready: false, fix: "cd '/x/cli/upstream' && bun install --filter @opencode/cli" };

function godotProject() {
  const dir = mkdtempSync(join(tmpdir(), "busker-first-run-godot-"));
  writeFileSync(join(dir, "project.godot"), '[application]\nconfig/name="My Game"\n');
  return dir;
}

test("godot detection walks up from a project subdir (nearest wins)", async () => {
  const dir = godotProject();
  const sub = join(dir, "scripts", "player");
  mkdirSync(sub, { recursive: true });
  assert.deepEqual(detectGodotProject(sub), { isGodot: true, name: "My Game", root: dir });
  // Doctor + godot command agree from the subdir, and the pack is
  // injected for a fork run started there.
  const doctor = await capture(["doctor"], { cwd: sub, readiness: NOT_READY });
  assert.match(doctor.text, /Godot project: yes \(My Game\)/);
  const godot = await capture(["godot"], { cwd: sub });
  assert.match(godot.text, /Godot project detected: My Game/);
  assert.match(godot.text, new RegExp(`Project root: ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const cfg = JSON.parse(buskerConfigContent({}, sub));
  assert.match(cfg.instructions[0], /godot\/pack\.md$/);
});

test("GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY count as Google BYOK", async () => {
  for (const alias of ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"]) {
    const status = byokStatus({ [alias]: "mock-key" }).find((p) => p.id === "google");
    assert.equal(status.configured, true, alias);
    // Fork child sees it under the canonical name the injected
    // config references; explicit GOOGLE_API_KEY still wins.
    assert.equal(forkEnv({ [alias]: "mock-key" }).GOOGLE_API_KEY, "mock-key");
    assert.equal(
      forkEnv({ GOOGLE_API_KEY: "canonical", [alias]: "mock-key" }).GOOGLE_API_KEY,
      "canonical",
    );
    assert.equal(
      forkEnv({ GOOGLE_API_KEY: "  ", [alias]: "mock-key" }).GOOGLE_API_KEY,
      "mock-key",
    );
  }
  const doctor = await capture(["doctor"], {
    env: { GEMINI_API_KEY: "mock-key" },
    readiness: NOT_READY,
  });
  assert.match(doctor.text, /configured\s+Google \(paid\)\s+\(GOOGLE_API_KEY or GEMINI_API_KEY\)/);
  assert.doesNotMatch(doctor.text, /No BYOK key set/);
  assert.ok(!doctor.text.includes("mock-key"), "key value never printed");
});

test("run/models --help before deps installed prints help, exit 0", async () => {
  for (const cmd of ["run", "models", "mini"]) {
    const { code, text } = await capture([cmd, "--help"], { readiness: NOT_READY });
    assert.equal(code, 0, cmd);
    assert.match(text, new RegExp(`Usage: busker ${cmd}`));
    assert.match(text, /bun install --filter @opencode\/cli/);
  }
  // Without --help the gate still fails fast, exit 1.
  const gated = await capture(["run", "hello"], { readiness: NOT_READY });
  assert.equal(gated.code, 1);
  assert.match(gated.text, /dependencies are not installed/);
});

test("prewarm/doctor/godot/usage --help never starts work", async () => {
  let forkCalls = 0;
  const fork = async () => { forkCalls++; return 0; };
  for (const cmd of ["prewarm", "doctor", "godot", "usage"]) {
    const { code, text } = await capture([cmd, "--help"], { fork, readiness: NOT_READY });
    assert.equal(code, 0, cmd);
    assert.match(text, new RegExp(`Usage: busker ${cmd}`));
  }
  assert.equal(forkCalls, 0, "--help must not spawn the fork");
  const topic = await capture(["help", "prewarm"]);
  assert.equal(topic.code, 0);
  assert.match(topic.text, /Usage: busker prewarm/);
});

test("prewarm junk args and invalid model fail before any spawn", async () => {
  let forkCalls = 0;
  const fork = async () => { forkCalls++; return 0; };
  for (const argv of [
    ["prewarm", "junk-arg"],
    ["prewarm", "--model"],
    ["prewarm", "--model", "bogus"],
    ["prewarm", "--model", "google/gemini-3.6-flash", "extra"],
    ["prewarm", "--bogus", "x"],
  ]) {
    const { code, text } = await capture(argv, { fork, readiness: NOT_READY });
    assert.equal(code, 1, argv.join(" "));
    assert.match(text, /Usage: busker prewarm|invalid --model/);
    assert.ok(!text.includes("junk-arg"), "args never echoed");
  }
  assert.equal(forkCalls, 0);
});

test("doctor/godot unknown args are rejected, not silently ignored", async () => {
  for (const cmd of ["doctor", "godot"]) {
    const { code, text } = await capture([cmd, "--json"], { readiness: NOT_READY });
    assert.equal(code, 1, cmd);
    assert.match(text, new RegExp(`Usage: busker ${cmd}`));
  }
});
