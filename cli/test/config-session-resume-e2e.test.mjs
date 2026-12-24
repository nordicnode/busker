// Config persistence + session resume, end to end through the CLI
// surface: `busker config set-model` persists a default BYOK route,
// fresh runs inject it, session pins win on resume, --continue
// finds the last pinned session (including from a project subdir),
// and corrupt persisted state fails closed without echoing values
// or blocking an explicit valid --model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../src/cli.mjs";
import { readRoutePin, routePinPath, runFork } from "../src/busker/fork.mjs";
import {
  readUserConfig,
  userConfigPath,
  writeDefaultRoute,
} from "../src/busker/user-config.mjs";

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "busker-config-e2e-"));
  const project = join(base, "project");
  mkdirSync(join(project, ".git"), { recursive: true });
  mkdirSync(join(project, "scripts"), { recursive: true });
  const env = {
    HOME: join(base, "home"),
    XDG_CACHE_HOME: join(base, "cache"),
    XDG_CONFIG_HOME: join(base, "config"),
    BUSKER_HEARTBEAT_MS: "0",
  };
  const runs = [];
  const spawn = (cmd, args, opts) => {
    runs.push({ args: args.slice(1), env: opts.env, cwd: opts.cwd });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 424243;
    child.kill = () => {};
    setImmediate(() => child.emit("close", 0, null));
    return child;
  };
  const errs = [];
  const err = { write: (s) => errs.push(String(s)) };
  const cli = async (argv, cwd = project) => {
    const out = [];
    const code = await run(argv, {
      env,
      cwd,
      out: (s) => out.push(String(s)),
      err: (s) => out.push(String(s)),
    });
    return { code, text: out.join("\n") };
  };
  return { base, project, env, runs, spawn, err, errs, cli };
}

test("config set-model persists privately; show/doctor/clear round-trip", async () => {
  const f = fixture();
  let r = await f.cli(["config"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Default route: not set/);

  r = await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Default route: google\/gemini-3\.6-flash \(saved to /);
  const path = userConfigPath(f.env);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    version: 1,
    defaultRoute: "google/gemini-3.6-flash",
  });
  if (process.platform !== "win32") {
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  // Atomic write leaves no temp files behind.
  assert.deepEqual(readdirSync(dirname(path)), ["config.json"]);

  r = await f.cli(["config", "show"]);
  assert.match(r.text, /Default route: google\/gemini-3\.6-flash \(persisted/);
  r = await f.cli(["doctor"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Default route: google\/gemini-3\.6-flash/);

  // Junk route is refused without echo and leaves config unchanged.
  r = await f.cli(["config", "set-model", "sk-secret-value"]);
  assert.equal(r.code, 1);
  assert.ok(!r.text.includes("sk-secret-value"));
  assert.equal(readUserConfig(f.env).config.defaultRoute, "google/gemini-3.6-flash");

  r = await f.cli(["config", "clear-model"]);
  assert.equal(r.code, 0);
  assert.equal(readUserConfig(f.env).config.defaultRoute, null);
  r = await f.cli(["config", "bogus"]);
  assert.equal(r.code, 1);
});

test("persisted default injects on fresh run; --continue resumes it from a subdir", async () => {
  const f = fixture();
  await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);

  let code = await runFork(["run", "hi"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[0].args, ["run", "--model", "google/gemini-3.6-flash", "hi"]);
  assert.equal(f.runs[0].env.BUSKER_ROUTE_ID, "google/gemini-3.6-flash");
  assert.equal(f.runs[0].env.BUSKER_PREFIX_STABLE, "0"); // cold

  // The fresh run created an upstream session Busker cannot name;
  // --continue from a project subdir must still find its pin, with
  // the same cache identity and a stable prefix.
  code = await runFork(["run", "--continue", "again"], {
    cwd: join(f.project, "scripts"), env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[1].args,
    ["run", "--model", "google/gemini-3.6-flash", "--continue", "again"]);
  assert.equal(f.runs[1].env.BUSKER_CACHE_KEY, f.runs[0].env.BUSKER_CACHE_KEY);
  assert.equal(f.runs[1].env.BUSKER_CACHE_EPOCH, "1");
  assert.equal(f.runs[1].env.BUSKER_PREFIX_STABLE, "1");
});

test("session pin wins over changed default; -m pins; continue follows last session", async () => {
  const f = fixture();
  await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);

  // -m is the upstream alias: it must pin like --model.
  let code = await runFork(["run", "-m", "deepseek/deepseek-chat", "--session", "s1", "hi"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.equal(readRoutePin(f.env, f.project, "s1").route.id, "deepseek/deepseek-chat");
  // Explicit choice does not rewrite the persisted default.
  assert.equal(readUserConfig(f.env).config.defaultRoute, "google/gemini-3.6-flash");

  // Resume from a subdir: pin (deepseek) beats persisted default.
  code = await runFork(["run", "--session", "s1", "again"], {
    cwd: join(f.project, "scripts"), env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[1].args,
    ["run", "--model", "deepseek/deepseek-chat", "--session", "s1", "again"]);
  assert.equal(f.runs[1].env.BUSKER_CACHE_KEY, f.runs[0].env.BUSKER_CACHE_KEY);

  // --continue after s1 ran last resumes s1's route + identity,
  // not the persisted default or an older continue pin.
  code = await runFork(["run", "--continue", "again"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[2].args,
    ["run", "--model", "deepseek/deepseek-chat", "--continue", "again"]);
  assert.equal(f.runs[2].env.BUSKER_CACHE_KEY, f.runs[0].env.BUSKER_CACHE_KEY);

  // Explicit switch on resume bumps epoch and warns.
  code = await runFork(
    ["run", "--session", "s1", "--model", "anthropic/claude-x", "hi"],
    { cwd: f.project, env: f.env, spawn: f.spawn, err: f.err },
  );
  assert.equal(code, 0);
  assert.equal(f.runs[3].env.BUSKER_CACHE_EPOCH, "2");
  assert.ok(f.errs.some((s) => s.includes("route switch") && s.includes("epoch 2")));
});

test("env default overrides persisted; junk env default refuses without echo", async () => {
  const f = fixture();
  await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);
  const env = { ...f.env, BUSKER_DEFAULT_MODEL: "openai/gpt-x" };
  let code = await runFork(["run", "hi"], {
    cwd: f.project, env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[0].args, ["run", "--model", "openai/gpt-x", "hi"]);

  code = await runFork(["run", "hi"], {
    cwd: f.project,
    env: { ...f.env, BUSKER_DEFAULT_MODEL: "sk-secret-value" },
    spawn: f.spawn,
    err: f.err,
  });
  assert.equal(code, 1);
  assert.equal(f.runs.length, 1, "junk env default must not spawn");
  assert.ok(!f.errs.join("").includes("sk-secret-value"));
});

test("corrupt persisted config blocks default-needing runs, explicit model proceeds, set-model recovers", async () => {
  const f = fixture();
  const path = userConfigPath(f.env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "{not json, apiKey: sk-secret-value");

  let r = await f.cli(["config", "show"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /config_invalid_json/);
  assert.ok(!r.text.includes("sk-secret-value"));

  let code = await runFork(["run", "hi"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 1);
  assert.equal(f.runs.length, 0, "corrupt config must not spawn onto a guessed route");
  assert.ok(f.errs.join("").includes("config_invalid_json"));
  assert.ok(!f.errs.join("").includes("sk-secret-value"));

  // Explicit route needs no default: proceeds despite corrupt file.
  code = await runFork(["run", "--model", "anthropic/claude-x", "hi"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.equal(f.runs.length, 1);

  // Explicit set-model is the recovery path.
  r = await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Replaced invalid config \(config_invalid_json\)/);
  assert.equal(readUserConfig(f.env).config.defaultRoute, "google/gemini-3.6-flash");
});

test("secret-shaped config keys are refused whole and never shown", async () => {
  const f = fixture();
  const path = userConfigPath(f.env);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({
    version: 1,
    defaultRoute: "google/gemini-3.6-flash",
    apiKey: "sk-secret-value",
  }));
  const state = readUserConfig(f.env);
  assert.deepEqual(state.issues, ["config_secret_key_refused"]);
  assert.equal(state.config.defaultRoute, null);
  const r = await f.cli(["doctor"]);
  assert.ok(!r.text.includes("sk-secret-value"));
  const code = await runFork(["run", "hi"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 1);
  assert.equal(f.runs.length, 0);
});

test("corrupt pin never blocks explicit model; resume falls back to default with re-pin", async () => {
  const f = fixture();
  await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);
  // Legacy corrupt shapes: epoch 0 and a junk route.
  for (const [session, record] of [
    ["bad-epoch", { route: "anthropic/claude-x", epoch: 0 }],
    ["bad-route", { route: "not a route", epoch: 3 }],
  ]) {
    const pinPath = routePinPath(f.env, f.project, session);
    mkdirSync(dirname(pinPath), { recursive: true });
    writeFileSync(pinPath, JSON.stringify(record));
    assert.equal(readRoutePin(f.env, f.project, session), null);
  }

  let code = await runFork(
    ["run", "--session", "bad-epoch", "--model", "anthropic/claude-x", "hi"],
    { cwd: f.project, env: f.env, spawn: f.spawn, err: f.err },
  );
  assert.equal(code, 0);
  assert.equal(f.runs[0].env.BUSKER_CACHE_EPOCH, "1");
  assert.equal(readRoutePin(f.env, f.project, "bad-epoch").epoch, 1);
  if (process.platform !== "win32") {
    assert.equal(statSync(routePinPath(f.env, f.project, "bad-epoch")).mode & 0o777, 0o600);
  }

  // Resume with corrupt pin + persisted default: default injects
  // and re-pins the session instead of drifting upstream.
  code = await runFork(["run", "--session", "bad-route", "again"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[1].args,
    ["run", "--model", "google/gemini-3.6-flash", "--session", "bad-route", "again"]);
  assert.equal(readRoutePin(f.env, f.project, "bad-route").route.id,
    "google/gemini-3.6-flash");
});

test("Godot subdir and git subdir share the project pin; other projects isolated", async () => {
  const f = fixture();
  const godot = join(f.base, "game");
  mkdirSync(join(godot, "scripts"), { recursive: true });
  writeFileSync(join(godot, "project.godot"), '[application]\nconfig/name="Game"\n');
  let code = await runFork(["run", "--session", "g1", "--model", "anthropic/claude-x", "hi"], {
    cwd: godot, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  code = await runFork(["run", "--session", "g1", "again"], {
    cwd: join(godot, "scripts"), env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[1].args,
    ["run", "--model", "anthropic/claude-x", "--session", "g1", "again"]);
  assert.equal(f.runs[1].env.BUSKER_CACHE_KEY, f.runs[0].env.BUSKER_CACHE_KEY);

  // Same session id in a different project is a different pin.
  assert.equal(readRoutePin(f.env, f.project, "g1"), null);
});

test("non-agent fork commands take no injected route; empty --session refuses", async () => {
  const f = fixture();
  await f.cli(["config", "set-model", "google/gemini-3.6-flash"]);
  let code = await runFork(["models"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 0);
  assert.deepEqual(f.runs[0].args, ["models"]);
  assert.equal(f.runs[0].env.BUSKER_ROUTE_ID, undefined);

  code = await runFork(["run", "--session"], {
    cwd: f.project, env: f.env, spawn: f.spawn, err: f.err,
  });
  assert.equal(code, 1);
  assert.equal(f.runs.length, 1, "empty --session must not spawn");
});

test("relative XDG config home is ignored; symlinked config is written through", async () => {
  const f = fixture();
  assert.equal(
    userConfigPath({ XDG_CONFIG_HOME: "relative/path", HOME: "/home/example" }),
    "/home/example/.config/busker/config.json",
  );
  const target = join(f.base, "dotfiles-busker.json");
  writeFileSync(target, JSON.stringify({ version: 1, defaultRoute: null }) + "\n");
  const path = userConfigPath(f.env);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
  const result = writeDefaultRoute("openrouter/some-model", f.env);
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(readFileSync(target, "utf8")).defaultRoute, "openrouter/some-model");
  assert.equal(readUserConfig(f.env).config.defaultRoute, "openrouter/some-model");
});
