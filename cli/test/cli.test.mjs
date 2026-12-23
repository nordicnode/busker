import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION, byokStatus, detectGodotProject, run } from "../src/cli.mjs";
import { byokConfig, forkEntryPath, forkInstalled, runFork } from "../src/busker/fork.mjs";

function capture(argv, opts = {}) {
  const lines = [];
  const code = run(argv, { out: (s) => lines.push(s), ...opts });
  return { code, text: lines.join("\n") };
}

test("--version prints busker version", () => {
  const { code, text } = capture(["--version"]);
  assert.equal(code, 0);
  assert.match(text, new RegExp(`^busker ${VERSION} \\(opencode fork [0-9a-f]{7}\\)$`));
});

test("doctor reports key presence by name only, never the value", () => {
  const secret = "sk-test-do-not-print";
  const { code, text } = capture(["doctor"], { env: { OPENAI_API_KEY: secret }, cwd: tmpdir() });
  assert.equal(code, 0);
  assert.match(text, /configured\s+OpenAI/);
  assert.ok(!text.includes(secret), "key value must never be printed");
});

test("byokStatus covers the launch allowlist only", () => {
  const ids = byokStatus({}).map((p) => p.id);
  assert.deepEqual(ids, ["anthropic", "deepseek", "openai", "google", "openrouter"]);
});

test("godot detection reads project.godot name", () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-godot-"));
  writeFileSync(join(dir, "project.godot"), '[application]\nconfig/name="My Game"\n');
  assert.deepEqual(detectGodotProject(dir), { isGodot: true, name: "My Game" });
  assert.deepEqual(detectGodotProject(tmpdir()), { isGodot: false });
});

test("unknown command exits 1 with help hint", () => {
  const { code, text } = capture(["frobnicate"]);
  assert.equal(code, 1);
  assert.match(text, /--help/);
});

test("fork is imported and BYOK config references env names only", () => {
  assert.equal(forkInstalled(), true);
  const cfg = JSON.stringify(byokConfig());
  assert.match(cfg, /ANTHROPIC_API_KEY/);
  assert.match(cfg, /DEEPSEEK_API_KEY/);
  assert.ok(!cfg.includes("sk-"), "no key values in config");
});

test("fork commands delegate to the OpenCode fork", () => {
  let seen = null;
  const { code } = capture(["run", "edit hello.txt"], {
    fork: (argv) => { seen = argv; return 0; },
  });
  assert.equal(code, 0);
  assert.deepEqual(seen, ["run", "edit hello.txt"]);
});

test("runFork preserves caller cwd and enters via the overlay wrapper", () => {
  // Regression: delegating with cwd=upstream made the fork resolve the
  // session location/project config from the upstream tree, ignoring
  // the user's opencode.json (mock provider never reached). Entering
  // upstream index.ts directly from a project cwd dies on the Solid
  // JSX runtime, hence fork-entry.mjs preloads it.
  let seen = null;
  const code = runFork(["run", "--standalone", "hi"], {
    cwd: "/tmp/some-project",
    spawn: (cmd, args, opts) => { seen = { cmd, args, opts }; return { status: 0 }; },
  });
  assert.equal(code, 0);
  assert.equal(seen.cmd, "bun");
  assert.deepEqual(seen.args, [forkEntryPath(), "run", "--standalone", "hi"]);
  assert.equal(seen.opts.cwd, "/tmp/some-project");
});
