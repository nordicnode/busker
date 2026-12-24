// Startup: --version/--help/doctor/godot must not parse the heavy
// fork graph (fork.mjs + env-config/egress/route-pin, ~68KB), and
// `models` (prewarm bootstrap) must heartbeat through silence like
// `run` instead of sitting mute for tens of seconds.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { run } from "../src/cli.mjs";
import { runFork } from "../src/busker/fork.mjs";

test("cli.mjs statically imports only the light fork module", () => {
  const src = readFileSync(new URL("../src/cli.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "\.\/busker\/fork\.mjs"/, "heavy fork graph stays off the hot path");
  assert.match(src, /from "\.\/busker\/fork-light\.mjs"/);
  assert.match(src, /await import\("\.\/busker\/fork\.mjs"\)/, "spawner still lazy-loads on first spawn");
});

test("version/help/doctor/godot work without spawning the fork", async () => {
  for (const argv of [["--version"], ["--help"], ["doctor"], ["godot"], ["run", "--help"]]) {
    const lines = [];
    const code = await run(argv, {
      env: { HOME: "/nonexistent-busker-home" },
      cwd: "/tmp",
      out: (l) => lines.push(String(l)),
      err: () => {},
      readiness: { ready: false, installed: true, fix: "bun install" },
      fork: async () => { throw new Error("must not spawn"); },
    });
    assert.equal(code, 0, argv.join(" "));
    assert.ok(lines.length > 0, argv.join(" "));
  }
});

test("runFork heartbeat covers models (prewarm bootstrap silence)", async () => {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  let seenOpts = null;
  const errs = [];
  const promise = runFork(["models"], {
    heartbeatMs: 20,
    env: { HOME: "/nonexistent-busker-home" },
    out: { write: () => {} },
    err: { write: (c) => errs.push(String(c)) },
    spawn: (cmd, args, opts) => { seenOpts = opts; return child; },
  });
  await new Promise((r) => setTimeout(r, 90));
  child.emit("close", 0, null);
  assert.equal(await promise, 0);
  assert.deepEqual(seenOpts.stdio, ["inherit", "pipe", "pipe"]);
  assert.ok(errs.some((s) => /still starting\/working/.test(s)), errs.join(""));
});
