import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION, byokStatus, detectGodotProject, run } from "../src/cli.mjs";

function capture(argv, opts = {}) {
  const lines = [];
  const code = run(argv, { out: (s) => lines.push(s), ...opts });
  return { code, text: lines.join("\n") };
}

test("--version prints busker version", () => {
  const { code, text } = capture(["--version"]);
  assert.equal(code, 0);
  assert.equal(text, `busker ${VERSION}`);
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
