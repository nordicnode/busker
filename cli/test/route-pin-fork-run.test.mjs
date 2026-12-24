// Route-pin/cache-prefix wiring in fork run + measured B-018 gates.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRoutePin,
  measurePrefixCache,
  parseForkRoute,
  pinRoute,
} from "../src/busker/route-pin.mjs";
import { readRoutePin, runFork, writeRoutePin } from "../src/busker/fork.mjs";

test("parseForkRoute reads model/session/continue, stops at --", () => {
  assert.deepEqual(parseForkRoute(["run", "--model", "a/b", "--session", "s1", "hi"]),
    { model: "a/b", session: "s1", continue: false });
  assert.deepEqual(parseForkRoute(["run", "--model=a/b", "-c", "hi"]),
    { model: "a/b", session: null, continue: true });
  assert.equal(parseForkRoute(["run", "--", "--model", "a/b"]).model, null);
  assert.equal(parseForkRoute(["run", "--model"]).model, "");
});

test("explicit model pins; same route stable, switch bumps epoch", () => {
  const first = applyRoutePin(["run", "--model", "anthropic/claude-x", "hi"], null);
  assert.equal(first.ok, true);
  assert.equal(first.state.epoch, 1);
  assert.equal(first.prefixStable, false); // cold
  const again = applyRoutePin(["run", "--model", "anthropic/claude-x", "hi"], first.state);
  assert.equal(again.state.epoch, 1);
  assert.equal(again.prefixStable, true);
  assert.equal(again.switched, false);
  const switched = applyRoutePin(["run", "--model", "deepseek/deepseek-chat", "hi"], first.state);
  assert.equal(switched.switched, true);
  assert.equal(switched.state.epoch, 2);
  assert.equal(switched.prefixStable, false);
});

test("session resume without model re-injects the pinned route", () => {
  const state = pinRoute(null, "anthropic/claude-x").state;
  const resumed = applyRoutePin(["run", "--session", "s1", "hi"], state);
  assert.equal(resumed.injected, true);
  assert.deepEqual(resumed.argv, ["run", "--model", "anthropic/claude-x", "--session", "s1", "hi"]);
  assert.equal(resumed.prefixStable, true);
  const cont = applyRoutePin(["run", "-c", "hi"], state);
  assert.equal(cont.injected, true);
  // Fresh run (no resume) is not forced onto the stored pin.
  const fresh = applyRoutePin(["run", "hi"], state);
  assert.equal(fresh.injected, false);
  assert.deepEqual(fresh.argv, ["run", "hi"]);
});

test("invalid explicit model fails closed", () => {
  const bad = applyRoutePin(["run", "--model", "not a route", "hi"], null);
  assert.equal(bad.ok, false);
});

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.pid = 424242;
  c.kill = () => {};
  return c;
}

test("runFork pins, persists, injects on resume, warns on switch", async () => {
  const cache = mkdtempSync(join(tmpdir(), "busker-pin-"));
  const env = { XDG_CACHE_HOME: cache, BUSKER_HEARTBEAT_MS: "0" };
  const cwd = "/tmp/some-project";
  const runs = [];
  const spawn = (cmd, args, opts) => {
    runs.push({ args, env: opts.env });
    const c = fakeChild();
    setImmediate(() => c.emit("close", 0, null));
    return c;
  };
  const errs = [];
  const err = { write: (s) => errs.push(s) };

  let code = await runFork(["run", "--session", "s1", "--model", "anthropic/claude-x", "hi"],
    { cwd, env, spawn, err });
  assert.equal(code, 0);
  assert.equal(runs[0].env.BUSKER_ROUTE_ID, "anthropic/claude-x");
  assert.equal(runs[0].env.BUSKER_CACHE_EPOCH, "1");
  assert.equal(runs[0].env.BUSKER_PREFIX_STABLE, "0"); // cold
  assert.match(runs[0].env.BUSKER_CACHE_KEY, /^[0-9a-f]{64}$/);
  assert.equal(readRoutePin(env, cwd, "s1").route.id, "anthropic/claude-x");

  // Resume without --model: pinned route injected, prefix stable.
  code = await runFork(["run", "--session", "s1", "again"], { cwd, env, spawn, err });
  assert.equal(code, 0);
  assert.deepEqual(runs[1].args.slice(2, 5), ["--model", "anthropic/claude-x", "--session"]);
  assert.equal(runs[1].env.BUSKER_PREFIX_STABLE, "1");
  assert.equal(runs[1].env.BUSKER_CACHE_KEY, runs[0].env.BUSKER_CACHE_KEY);

  // Switch: epoch bumps, warning surfaced, cache key changes.
  code = await runFork(["run", "--session", "s1", "--model", "deepseek/deepseek-chat", "hi"],
    { cwd, env, spawn, err });
  assert.equal(code, 0);
  assert.equal(runs[2].env.BUSKER_CACHE_EPOCH, "2");
  assert.equal(runs[2].env.BUSKER_PREFIX_STABLE, "0");
  assert.notEqual(runs[2].env.BUSKER_CACHE_KEY, runs[0].env.BUSKER_CACHE_KEY);
  assert.ok(errs.some((s) => s.includes("route switch") && s.includes("epoch 2")));
});

test("runFork refuses invalid --model before spawn, without echoing it", async () => {
  let spawned = false;
  const errs = [];
  const code = await runFork(["run", "--model", "sk-secret-value", "hi"], {
    cwd: "/tmp/some-project",
    env: { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "busker-pin-")) },
    spawn: () => { spawned = true; return fakeChild(); },
    err: { write: (s) => errs.push(s) },
  });
  assert.equal(code, 1);
  assert.equal(spawned, false);
  assert.ok(!errs.join("").includes("sk-secret-value"));
});

test("pin persistence round-trips and corrupt state is unpinned", () => {
  const env = { XDG_CACHE_HOME: mkdtempSync(join(tmpdir(), "busker-pin-")) };
  const state = pinRoute(null, "google/gemini-3.6-flash").state;
  assert.equal(writeRoutePin(state, env, "/tmp/p", "s9"), true);
  const back = readRoutePin(env, "/tmp/p", "s9");
  assert.equal(back.route.id, "google/gemini-3.6-flash");
  assert.equal(back.epoch, 1);
  assert.equal(readRoutePin(env, "/tmp/p", "other"), null);
});

test("measured gate: append-only 20 entries pass >=90 cumulative, >=95 steady", () => {
  const head = "H".repeat(10000);
  const bodies = [];
  let body = head;
  for (let turn = 1; turn <= 20; turn++) {
    body += `\nturn ${turn} ${"x".repeat(100)}`;
    bodies.push(body);
  }
  const m = measurePrefixCache(bodies);
  assert.equal(m.status, "pass");
  assert.ok(m.cumulative >= 0.9, `cumulative ${m.cumulative}`);
  assert.ok(m.steady >= 0.95, `steady ${m.steady}`);
  assert.equal(m.divergences, 0);
  assert.equal(m.entries[0].hit, 0); // cold first entry counted
});

test("measured gate: divergent head fails; junk and short runs are no-data", () => {
  const bodies = Array.from({ length: 20 }, (_, i) => `${i}`.repeat(5000) + "tail");
  const m = measurePrefixCache(bodies);
  assert.equal(m.status, "fail");
  assert.ok(m.cumulative < 0.9);
  assert.ok(m.divergences > 0);
  assert.equal(measurePrefixCache(["a", "ab"]).status, "no-data");
  assert.equal(measurePrefixCache(null).status, "no-data");
  assert.equal(measurePrefixCache([42]).status, "no-data");
});
