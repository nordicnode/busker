// Startup/cache suite selective landing (nordicnode008@gmail.com
// reported startup/cache ok116, suite 126/126; exact source not
// available HAL-side, repo-native port of verified gaps only).
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { detectGodotProject, prewarmMarkerPath } from "../src/busker/fork.mjs";
import { canReusePrefix, doctorCacheGate, pinRoute } from "../src/busker/route-pin.mjs";
import { run } from "../src/cli.mjs";

test("relative XDG_CACHE_HOME/HOME never puts the prewarm marker in the project", () => {
  const rel = prewarmMarkerPath({ XDG_CACHE_HOME: "rel/cache", HOME: "/home/x" });
  assert.equal(rel, "/home/x/.cache/busker/prewarmed");
  const relHome = prewarmMarkerPath({ HOME: "relhome" });
  assert.ok(relHome.startsWith("/"), relHome);
  assert.ok(!relHome.includes("relhome"));
  assert.equal(
    prewarmMarkerPath({ XDG_CACHE_HOME: "/x/cache", HOME: "/home/x" }),
    "/x/cache/busker/prewarmed",
  );
});

test("godot project name is stripped of terminal controls and capped", () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-godot-name-"));
  writeFileSync(
    join(dir, "project.godot"),
    `config/name="Evil\u001b]8;;https://example.invalid\u0007link\u001b]8;;\u0007 ${"x".repeat(200)}"\n`,
  );
  const got = detectGodotProject(dir);
  assert.equal(got.isGodot, true);
  assert.ok(!/[\u0000-\u001f\u007f]/.test(got.name), JSON.stringify(got.name));
  assert.ok(got.name.length <= 80);
});

test("unknown command never echoes argv (mistyped flags can carry keys)", async () => {
  const out = [];
  const code = await run(["--api-key=sk-not-a-real-key"], {
    env: {},
    out: (s) => out.push(s),
    err: () => {},
  });
  assert.equal(code, 1);
  assert.ok(!out.join("\n").includes("sk-not-a-real-key"));
});

test("route pin junk state fails closed instead of throwing", () => {
  assert.equal(pinRoute({}, "openai/gpt-x").ok, false);
  assert.equal(pinRoute({ route: { id: "x" }, epoch: "1" }, "openai/gpt-x").ok, false);
  assert.equal(canReusePrefix({}, "openai/gpt-x"), false);
  assert.equal(canReusePrefix(null, "openai/gpt-x"), false);
  const evil = {};
  Object.defineProperty(evil, "BUSKER_CACHE_TURNS", {
    get() { throw new Error("boom"); },
  });
  assert.equal(doctorCacheGate(evil).pass, false);
});
