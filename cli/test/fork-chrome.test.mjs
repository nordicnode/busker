// Fork chrome wiring: overlay session constructed on the bin/fork
// path, serving hard-disabled. No env flag enables it, BYOK routes
// never carry ads, kill switch fails closed, doctor reports the
// slot state, and a fork run prints no ad chrome.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { run } from "../src/cli.mjs";
import {
  createForkChrome,
  FORK_CHROME_SERVING_ENABLED,
  forkChromeFacts,
} from "../src/busker/fork-chrome.mjs";

describe("fork chrome facts", () => {
  test("explicit --model is BYOK, no model is guest/unknown route", () => {
    assert.deepEqual(forkChromeFacts(["run", "--model", "google/gemini-3.6-flash", "hi"]),
      { plan: "byok", route: "byok" });
    assert.deepEqual(forkChromeFacts(["run", "--model=anthropic/claude", "hi"]),
      { plan: "byok", route: "byok" });
    assert.deepEqual(forkChromeFacts(["mini"]),
      { plan: "guest", route: undefined });
    // Message text after -- is not flags.
    assert.deepEqual(forkChromeFacts(["run", "--", "--model", "x/y"]),
      { plan: "guest", route: undefined });
    assert.deepEqual(forkChromeFacts("junk"),
      { plan: "guest", route: undefined });
  });
});

describe("fork chrome session: inert as shipped", () => {
  test("renderOnce prints nothing, counts nothing", () => {
    const written = [];
    const chrome = createForkChrome({
      argv: ["run", "hi"], env: {}, width: 120,
      write: (row) => written.push(row),
    });
    const decision = chrome.renderOnce();
    assert.equal(FORK_CHROME_SERVING_ENABLED, false);
    assert.equal(decision.eligible, false);
    assert.deepEqual(decision.reasons, ["ads_disabled"]);
    assert.equal(decision.row, null);
    assert.deepEqual(written, []);
    assert.deepEqual(chrome.snapshot().counters,
      { served: 0, viewable: 0, clicked: 0 });
    assert.equal(chrome.snapshot().enabled, false);
  });

  test("BUSKER_HOUSE_ADS_ENABLED cannot enable fork chrome", () => {
    for (const value of ["1", "true", "yes"]) {
      const chrome = createForkChrome({
        argv: ["run", "--model", "google/gemini-3.6-flash", "hi"],
        env: { BUSKER_HOUSE_ADS_ENABLED: value },
        write: () => assert.fail("must never write an ad row"),
      });
      assert.equal(chrome.renderOnce().row, null);
      assert.equal(chrome.snapshot().enabled, false);
      assert.equal(chrome.snapshot().plan, "byok");
      assert.equal(chrome.snapshot().route, "byok");
    }
  });

  test("kill switch honoured, junk value pauses (fail closed)", () => {
    for (const value of ["1", "banana"]) {
      const chrome = createForkChrome({
        argv: ["run", "hi"], env: { BUSKER_KILL_SWITCH: value },
      });
      assert.equal(chrome.snapshot().paused, true);
      assert.deepEqual(chrome.renderOnce().reasons, ["kill_switch"]);
    }
    const live = createForkChrome({
      argv: ["run", "hi"], env: { BUSKER_KILL_SWITCH: "0" },
    });
    assert.equal(live.snapshot().paused, false);
    assert.deepEqual(live.renderOnce().reasons, ["ads_disabled"]);
  });

  test("junk width/argv never throws, status line is honest", () => {
    const chrome = createForkChrome({ argv: null, env: {}, width: "wide" });
    assert.equal(chrome.renderOnce().row, null);
    assert.match(chrome.statusLine(),
      /House ad slot: wired into fork chrome, serving disabled \(enabled=false, paused=false, served=0; BYOK\/Plus no ads, first 3 turns hidden, cap 6\/day\)/);
  });
});

describe("fork chrome in the bin path", () => {
  test("fork run delegates and prints no ad chrome, even env-enabled", async () => {
    const errs = [];
    let seen = null;
    const code = await run(["run", "--model", "google/gemini-3.6-flash", "hi"], {
      env: { BUSKER_HOUSE_ADS_ENABLED: "1", XDG_CACHE_HOME: "/nonexistent-busker-test" },
      out: () => {},
      err: (s) => errs.push(s),
      fork: (argv) => { seen = argv; return 0; },
    });
    assert.equal(code, 0);
    assert.deepEqual(seen, ["run", "--model", "google/gemini-3.6-flash", "hi"]);
    assert.ok(!errs.join("\n").includes("[Ad]"), errs.join("\n"));
    assert.ok(!errs.join("\n").includes("Sponsored"), errs.join("\n"));
  });

  test("doctor reports the wired, disabled slot", async () => {
    const lines = [];
    const code = await run(["doctor"], {
      env: {},
      out: (s) => lines.push(s),
      err: () => {},
    });
    assert.equal(code, 0);
    assert.ok(lines.some((l) =>
      l.startsWith("House ad slot: wired into fork chrome, serving disabled")),
      lines.join("\n"));
  });
});
