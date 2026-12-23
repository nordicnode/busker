import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION, byokStatus, detectGodotProject, run } from "../src/cli.mjs";
import { byokConfig, forkEntryPath, forkEnv, forkInstalled, runFork } from "../src/busker/fork.mjs";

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

test("forkEnv disables upstream autoupdate and models fetch by default", () => {
  // Census: overlay set no disable flags, so the fork phoned home to
  // opencode.ai (updater) and fetched the models catalog by default.
  const env = forkEnv({ PATH: "/usr/bin" });
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
  assert.equal(env.PATH, "/usr/bin");
});

test("forkEnv respects explicit user override, including re-enabling", () => {
  const env = forkEnv({
    OPENCODE_DISABLE_AUTOUPDATE: "0",
    OPENCODE_DISABLE_MODELS_FETCH: "false",
  });
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "0");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "false");
  // One explicit, one unset: only the unset var gets the default.
  const mixed = forkEnv({ OPENCODE_DISABLE_AUTOUPDATE: "true" });
  assert.equal(mixed.OPENCODE_DISABLE_AUTOUPDATE, "true");
  assert.equal(mixed.OPENCODE_DISABLE_MODELS_FETCH, "1");
});

test("forkEnv does not mutate the caller's env", () => {
  const input = { PATH: "/usr/bin" };
  forkEnv(input);
  assert.deepEqual(input, { PATH: "/usr/bin" });
});

test("forkEnv strips OPENCODE_API_KEY unless explicitly allowed", () => {
  // Zen/inference provider is not offered; Busker must never route it.
  const stripped = forkEnv({ OPENCODE_API_KEY: "secret", PATH: "/usr/bin" });
  assert.equal("OPENCODE_API_KEY" in stripped, false);
  assert.equal(stripped.PATH, "/usr/bin");
  const allowed = forkEnv({ OPENCODE_API_KEY: "secret", BUSKER_ALLOW_OPENCODE_KEY: "1" });
  assert.equal(allowed.OPENCODE_API_KEY, "secret");
  const notAllowed = forkEnv({ OPENCODE_API_KEY: "secret", BUSKER_ALLOW_OPENCODE_KEY: "0" });
  assert.equal("OPENCODE_API_KEY" in notAllowed, false);
});

test("forkEnv strip does not mutate the caller's env", () => {
  const input = { OPENCODE_API_KEY: "secret" };
  forkEnv(input);
  assert.deepEqual(input, { OPENCODE_API_KEY: "secret" });
});

test("runFork passes forkEnv defaults to the fork child", () => {
  let seen = null;
  const code = runFork(["run", "hi"], {
    env: { OPENCODE_DISABLE_MODELS_FETCH: "0" },
    spawn: (cmd, args, opts) => { seen = { cmd, args, opts }; return { status: 0 }; },
  });
  assert.equal(code, 0);
  assert.equal(seen.opts.env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(seen.opts.env.OPENCODE_DISABLE_MODELS_FETCH, "0");
});
