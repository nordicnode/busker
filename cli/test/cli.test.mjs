import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION, byokStatus, detectGodotProject, run } from "../src/cli.mjs";
import {
  byokConfig,
  forkEntryPath,
  forkEnv,
  forkInstalled,
  forkReadiness,
  isPrewarmed,
  markPrewarmed,
  prewarmMarkerPath,
  runFork,
} from "../src/busker/fork.mjs";

async function capture(argv, opts = {}) {
  const lines = [];
  const errs = [];
  const code = await run(argv, {
    out: (s) => lines.push(s),
    err: (s) => errs.push(s),
    ...opts,
  });
  return { code, text: lines.join("\n"), errText: errs.join("\n") };
}

// Fake fork child: an EventEmitter with a pid, closed by the test.
function fakeChild(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.kill = () => true;
  return child;
}

test("--version prints busker version", async () => {
  const { code, text } = await capture(["--version"]);
  assert.equal(code, 0);
  assert.match(text, new RegExp(`^busker ${VERSION} \\(opencode fork [0-9a-f]{7}\\)$`));
});

test("doctor reports key presence by name only, never the value", async () => {
  const secret = "sk-test-do-not-print";
  const { code, text } = await capture(["doctor"], { env: { OPENAI_API_KEY: secret }, cwd: tmpdir() });
  assert.equal(code, 0);
  assert.match(text, /configured\s+OpenAI/);
  assert.ok(!text.includes(secret), "key value must never be printed");
});

test("byokStatus covers the launch allowlist only", async () => {
  const ids = byokStatus({}).map((p) => p.id);
  assert.deepEqual(ids, ["anthropic", "deepseek", "openai", "google", "openrouter", "nvidia"]);
});

test("godot detection reads project.godot name", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-godot-"));
  writeFileSync(join(dir, "project.godot"), '[application]\nconfig/name="My Game"\n');
  assert.deepEqual(detectGodotProject(dir), { isGodot: true, name: "My Game", root: dir });
  assert.deepEqual(detectGodotProject(tmpdir()), { isGodot: false });
});

test("unknown command exits 1 with help hint", async () => {
  const { code, text } = await capture(["frobnicate"]);
  assert.equal(code, 1);
  assert.match(text, /--help/);
});

test("fork is imported and BYOK config references env names only", async () => {
  assert.equal(forkInstalled(), true);
  const cfg = JSON.stringify(byokConfig());
  assert.match(cfg, /ANTHROPIC_API_KEY/);
  assert.match(cfg, /DEEPSEEK_API_KEY/);
  assert.ok(!cfg.includes("sk-"), "no key values in config");
});

test("fork commands delegate to the OpenCode fork", async () => {
  let seen = null;
  const { code } = await capture(["run", "edit hello.txt"], {
    fork: (argv) => { seen = argv; return 0; },
  });
  assert.equal(code, 0);
  assert.deepEqual(seen, ["run", "edit hello.txt"]);
});

test("runFork preserves caller cwd and enters via the overlay wrapper", async () => {
  // Regression: delegating with cwd=upstream made the fork resolve the
  // session location/project config from the upstream tree, ignoring
  // the user's opencode.json (mock provider never reached). Entering
  // upstream index.ts directly from a project cwd dies on the Solid
  // JSX runtime, hence fork-entry.mjs preloads it.
  let seen = null;
  const code = await runFork(["run", "--standalone", "hi"], {
    cwd: "/tmp/some-project",
    spawn: (cmd, args, opts) => { seen = { cmd, args, opts }; const c = fakeChild(); setImmediate(() => c.emit("close", 0, null)); return c; },
  });
  assert.equal(code, 0);
  assert.equal(seen.cmd, "bun");
  assert.deepEqual(seen.args, [forkEntryPath(), "run", "--standalone", "hi"]);
  assert.equal(seen.opts.cwd, "/tmp/some-project");
});

test("forkEnv disables upstream autoupdate and models fetch by default", async () => {
  // Census: overlay set no disable flags, so the fork phoned home to
  // opencode.ai (updater) and fetched the models catalog by default.
  const env = forkEnv({ PATH: "/usr/bin" });
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
  assert.equal(env.PATH, "/usr/bin");
});

test("forkEnv respects explicit user override, including re-enabling", async () => {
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

test("forkEnv does not mutate the caller's env", async () => {
  const input = { PATH: "/usr/bin" };
  forkEnv(input);
  assert.deepEqual(input, { PATH: "/usr/bin" });
});

test("forkEnv strips OPENCODE_API_KEY unless explicitly allowed", async () => {
  // Zen/inference provider is not offered; Busker must never route it.
  const stripped = forkEnv({ OPENCODE_API_KEY: "secret", PATH: "/usr/bin" });
  assert.equal("OPENCODE_API_KEY" in stripped, false);
  assert.equal(stripped.PATH, "/usr/bin");
  const allowed = forkEnv({ OPENCODE_API_KEY: "secret", BUSKER_ALLOW_OPENCODE_KEY: "1" });
  assert.equal(allowed.OPENCODE_API_KEY, "secret");
  const notAllowed = forkEnv({ OPENCODE_API_KEY: "secret", BUSKER_ALLOW_OPENCODE_KEY: "0" });
  assert.equal("OPENCODE_API_KEY" in notAllowed, false);
});

test("forkEnv strip does not mutate the caller's env", async () => {
  const input = { OPENCODE_API_KEY: "secret" };
  forkEnv(input);
  assert.deepEqual(input, { OPENCODE_API_KEY: "secret" });
});

test("runFork passes forkEnv defaults to the fork child", async () => {
  let seen = null;
  const code = await runFork(["run", "hi"], {
    env: { OPENCODE_DISABLE_MODELS_FETCH: "0" },
    spawn: (cmd, args, opts) => { seen = { cmd, args, opts }; const c = fakeChild(); setImmediate(() => c.emit("close", 0, null)); return c; },
  });
  assert.equal(code, 0);
  assert.equal(seen.opts.env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(seen.opts.env.OPENCODE_DISABLE_MODELS_FETCH, "0");
});

test("runFork spawns detached so the fork gets its own process group", async () => {
  let seen = null;
  const code = await runFork(["run", "hi"], {
    spawn: (cmd, args, opts) => {
      seen = { cmd, args, opts };
      const c = fakeChild();
      setImmediate(() => c.emit("close", 0, null));
      return c;
    },
  });
  assert.equal(code, 0);
  if (process.platform !== "win32") assert.equal(seen.opts.detached, true);
});

test("runFork forwards SIGTERM to the fork process group, no orphans", async () => {
  // Regression: killing the node wrapper orphaned bun run/serve
  // children, which kept working after the timeout (Gemini BYOK test).
  const proc = new EventEmitter();
  const kills = [];
  const child = fakeChild(777);
  const promise = runFork(["run", "hi"], {
    proc,
    graceMs: 60000,
    spawn: () => child,
    killGroup: (c, signal) => {
      kills.push([c.pid, signal]);
      if (signal === "SIGTERM") setImmediate(() => child.emit("close", null, "SIGTERM"));
    },
  });
  proc.emit("SIGTERM");
  assert.equal(await promise, 143); // 128 + SIGTERM
  assert.deepEqual(kills, [[777, "SIGTERM"]]);
  assert.equal(proc.listenerCount("SIGTERM"), 0, "handlers cleaned up");
});

test("runFork escalates to SIGKILL on a second signal", async () => {
  const proc = new EventEmitter();
  const kills = [];
  const child = fakeChild(778);
  const promise = runFork(["run", "hi"], {
    proc,
    graceMs: 60000,
    spawn: () => child,
    killGroup: (c, signal) => {
      kills.push(signal);
      if (signal === "SIGKILL") setImmediate(() => child.emit("close", null, "SIGKILL"));
    },
  });
  proc.emit("SIGINT");
  proc.emit("SIGINT");
  assert.equal(await promise, 130); // 128 + SIGINT, the first signal
  assert.deepEqual(kills, ["SIGINT", "SIGKILL"]);
});

test("runFork heartbeat reports elapsed silence during slow fork boot", async () => {
  // Regression: real Gemini Godot run sat silent ~14.5 min before
  // location boot, indistinguishable from hung. Non-interactive run
  // pipes output and heartbeats on stderr while the fork is silent.
  const child = fakeChild(779);
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let seenOpts = null;
  const errs = [];
  const outs = [];
  const promise = runFork(["run", "hi"], {
    heartbeatMs: 20,
    out: { write: (c) => outs.push(String(c)) },
    err: { write: (c) => errs.push(String(c)) },
    spawn: (cmd, args, opts) => { seenOpts = opts; return child; },
  });
  await new Promise((r) => setTimeout(r, 90));
  child.stdout.emit("data", Buffer.from("hello\n"));
  child.emit("close", 0, null);
  assert.equal(await promise, 0);
  assert.deepEqual(seenOpts.stdio, ["inherit", "pipe", "pipe"]);
  assert.ok(errs.some((s) => /still starting\/working/.test(s)), errs.join(""));
  assert.deepEqual(outs, ["hello\n"], "fork stdout forwarded unchanged");
});

test("runFork heartbeat off via BUSKER_HEARTBEAT_MS=0 and for mini", async () => {
  for (const [argv, env] of [
    [["run", "hi"], { BUSKER_HEARTBEAT_MS: "0" }],
    [["mini"], {}],
  ]) {
    let seenOpts = null;
    const code = await runFork(argv, {
      env,
      spawn: (cmd, args, opts) => {
        seenOpts = opts;
        const c = fakeChild();
        setImmediate(() => c.emit("close", 0, null));
        return c;
      },
    });
    assert.equal(code, 0);
    assert.equal(seenOpts.stdio, "inherit", `${argv[0]} keeps inherited stdio/TTY`);
  }
});

test("prewarm marker round-trips in the cache dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-prewarm-"));
  const env = { XDG_CACHE_HOME: dir };
  assert.equal(isPrewarmed(env), false);
  assert.equal(markPrewarmed(env), true);
  assert.equal(isPrewarmed(env), true);
  assert.ok(existsSync(prewarmMarkerPath(env)));
});

test("first fork run warns about cold start; prewarmed run does not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-first-run-"));
  const env = { XDG_CACHE_HOME: dir };
  const first = await capture(["run", "hi"], { env, fork: async () => 0 });
  assert.match(first.errText, /first run/);
  assert.match(first.errText, /busker prewarm/);
  assert.equal(isPrewarmed(env), true, "successful run marks prewarmed");
  const second = await capture(["run", "hi"], { env, fork: async () => 0 });
  assert.equal(second.errText, "");
});

test("busker prewarm bootstraps via models and marks prewarmed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-prewarm-cmd-"));
  const env = { XDG_CACHE_HOME: dir };
  let seen = null;
  const { code, text } = await capture(["prewarm"], {
    env,
    fork: async (argv) => { seen = argv; return 0; },
  });
  assert.equal(code, 0);
  assert.deepEqual(seen, ["models"]);
  assert.match(text, /Prewarm complete/);
  assert.equal(isPrewarmed(env), true);
});

test("busker prewarm --model makes one tiny run from a temp dir", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-prewarm-model-"));
  let seen = null;
  const { code } = await capture(["prewarm", "--model", "google/gemini-3.6-flash"], {
    env: { XDG_CACHE_HOME: dir },
    cwd: "/tmp/some-project",
    fork: async (argv, opts) => { seen = { argv, opts }; return 0; },
  });
  assert.equal(code, 0);
  assert.deepEqual(seen.argv.slice(0, 5), ["run", "--standalone", "--auto", "--model", "google/gemini-3.6-flash"]);
  assert.notEqual(seen.opts.cwd, "/tmp/some-project", "never runs the probe in the user's project");
});

test("doctor reports prewarm status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-doctor-prewarm-"));
  const { text } = await capture(["doctor"], { env: { XDG_CACHE_HOME: dir }, cwd: tmpdir() });
  assert.match(text, /Fork prewarm: not done/);
});

test("forkEnv injects BYOK config, env references only, never key values", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-byok-"));
  const env = forkEnv({ ANTHROPIC_API_KEY: "sk-test-value", DEEPSEEK_API_KEY: "ds-test-value" }, { cwd: dir });
  const cfg = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
  assert.equal(cfg.provider.anthropic.options.apiKey, "{env:ANTHROPIC_API_KEY}");
  assert.equal(cfg.provider.deepseek.options.apiKey, "{env:DEEPSEEK_API_KEY}");
  assert.ok(!env.OPENCODE_CONFIG_CONTENT.includes("sk-test-value"));
  assert.ok(!env.OPENCODE_CONFIG_CONTENT.includes("ds-test-value"));
  assert.equal(cfg.instructions, undefined, "no Godot pack outside a Godot project");
});

test("forkEnv user OPENCODE_CONFIG_CONTENT wins, opt-out disables injection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-byok-"));
  assert.equal(forkEnv({ OPENCODE_CONFIG_CONTENT: "{}" }, { cwd: dir }).OPENCODE_CONFIG_CONTENT, "{}");
  const opted = forkEnv({ BUSKER_DISABLE_BYOK_CONFIG: "1" }, { cwd: dir });
  assert.equal("OPENCODE_CONFIG_CONTENT" in opted, false);
});

test("Godot project enables pack instructions, absent is no-op", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-godot-pack-"));
  writeFileSync(join(dir, "project.godot"), '[application]\nconfig/name="My Game"\n');
  const cfg = JSON.parse(forkEnv({}, { cwd: dir }).OPENCODE_CONFIG_CONTENT);
  assert.equal(cfg.instructions.length, 1);
  assert.match(cfg.instructions[0], /godot\/pack\.md$/);
  assert.equal(existsSync(cfg.instructions[0]), true);
  const plain = mkdtempSync(join(tmpdir(), "busker-plain-"));
  assert.equal(JSON.parse(forkEnv({}, { cwd: plain }).OPENCODE_CONFIG_CONTENT).instructions, undefined);
});

test("injection preserves OPENCODE_API_KEY strip and phone-home defaults", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-byok-"));
  const env = forkEnv({ OPENCODE_API_KEY: "secret" }, { cwd: dir });
  assert.equal("OPENCODE_API_KEY" in env, false);
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
  assert.ok(env.OPENCODE_CONFIG_CONTENT.includes("ANTHROPIC_API_KEY"));
});

test("forkReadiness: clean checkout (source, no deps) is not ready, with exact fix", () => {
  // Regression (main 2026-12-23): first `busker run` on a clean
  // checkout died inside bun with raw "Cannot find module
  // '@opentui/solid/preload'". Deps are not in git.
  const sourceOnly = forkReadiness({ exists: (p) => p.endsWith("index.ts") });
  assert.equal(sourceOnly.installed, true);
  assert.equal(sourceOnly.deps, false);
  assert.equal(sourceOnly.ready, false);
  assert.match(sourceOnly.fix, /bun install --filter @opencode\/cli$/);
  const ready = forkReadiness({ exists: () => true });
  assert.equal(ready.ready, true);
  const missing = forkReadiness({ exists: () => false });
  assert.equal(missing.installed, false);
  assert.equal(missing.ready, false);
});

test("fork commands fail fast with install fix when deps missing, fork never spawned", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-notready-"));
  const env = { XDG_CACHE_HOME: dir };
  const readiness = { installed: true, deps: false, ready: false, fix: "cd /x/upstream && bun install --filter @opencode/cli" };
  let spawned = false;
  const { code, text, errText } = await capture(["run", "hi"], {
    env,
    readiness,
    fork: async () => { spawned = true; return 0; },
  });
  assert.equal(code, 1);
  assert.equal(spawned, false);
  assert.match(text, /dependencies are not installed/);
  assert.match(text, /bun install --filter @opencode\/cli/);
  assert.equal(errText, "", "no first-run notice when the gate blocks");
  assert.equal(isPrewarmed(env), false, "blocked run must not mark prewarmed");
  const pre = await capture(["prewarm"], { env, readiness, fork: async () => { spawned = true; return 0; } });
  assert.equal(pre.code, 1);
  assert.equal(spawned, false);
  assert.equal(isPrewarmed(env), false);
});

test("doctor reports fork dependency state with the fix", async () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-doctor-fork-"));
  const readiness = { installed: true, deps: false, ready: false, fix: "cd /x/upstream && bun install --filter @opencode/cli" };
  const { text } = await capture(["doctor"], { env: { XDG_CACHE_HOME: dir }, cwd: tmpdir(), readiness });
  assert.match(text, /Fork: dependencies not installed/);
  assert.match(text, /bun install --filter @opencode\/cli/);
  const ok = await capture(["doctor"], {
    env: { XDG_CACHE_HOME: dir },
    cwd: tmpdir(),
    readiness: { installed: true, deps: true, ready: true, fix: "" },
  });
  assert.match(ok.text, /Fork: ready/);
});

test("runFork spawn failure names bun instead of exiting silently", async () => {
  const errs = [];
  const code = await runFork(["run", "hi"], {
    spawn: () => {
      const c = fakeChild();
      setImmediate(() => c.emit("error", Object.assign(new Error("spawn bun ENOENT"), { code: "ENOENT" })));
      return c;
    },
    err: { write: (s) => errs.push(s) },
    out: { write: () => {} },
  });
  assert.equal(code, 1);
  assert.match(errs.join(""), /could not start the fork \(ENOENT\)/);
  assert.match(errs.join(""), /needs bun on PATH/);
});
// BYOK lockout fix (backend validClaims used to 503 logged-in BYOK
// users): the CLI itself must never route a BYOK agent run through
// the Busker backend, and `busker usage` must render a BYOK account.
test("BYOK agent run never calls the Busker backend (key goes direct)", async () => {
  const fetched = [];
  const env = {
    GOOGLE_API_KEY: "AIza-test-not-a-real-key",
    BUSKER_API_URL: "https://busker.example",
    BUSKER_SESSION_TOKEN: "eyJ.test.jwt",
    XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "busker-byok-direct-")),
  };
  for (const argv of [["run", "add a save system"], ["models"]]) {
    let forkEnvSeen = null;
    const { code } = await capture(argv, {
      env,
      fork: async (_argv, opts) => { forkEnvSeen = opts.env; return 0; },
      fetchFn: async (url) => { fetched.push(String(url)); throw new Error("no backend"); },
    });
    assert.equal(code, 0);
    assert.ok(forkEnvSeen);
  }
  assert.deepEqual(fetched, [], "no request to the Busker backend");
});

test("busker usage renders a BYOK account: no share, no Busker cap", async () => {
  const env = { BUSKER_API_URL: "https://busker.example", BUSKER_SESSION_TOKEN: "eyJ.test.jwt" };
  const { code, text } = await capture(["usage"], {
    env,
    fetchFn: async () => new Response(JSON.stringify({
      day: "2026-12-24", tier: "byok", byok_direct: true,
      daily_paid_pool_usd_micros: 0, yesterday_revenue_usd_micros: 0,
      paid_providers: [], your_share_usd_micros: null,
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(code, 0);
  assert.match(text, /Tier: byok/);
  assert.match(text, /not applicable \(BYOK/);
  assert.doesNotMatch(text, /unknown \(server active-user/);
});
