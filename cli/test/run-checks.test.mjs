import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { collectCheckFiles, collectTestFiles, main, PYTHON_TEST_STEPS } from "../scripts/run-checks.mjs";

const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function fixture(files) {
  const root = await mkdtemp(path.join(tmpdir(), "busker-run-checks-"));
  for (const rel of files) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), "export {};\n");
  }
  return root;
}

test("check discovery covers bin/src/scripts recursively, sorted, js+mjs only", async () => {
  const root = await fixture([
    "src/busker/zeta.mjs",
    "src/cli.mjs",
    "bin/busker.js",
    "scripts/tool.mjs",
    "src/busker/notes.md",
    "src/node_modules/pkg/index.js",
    "test/ignored.test.mjs",
    "upstream/ignored.mjs",
  ]);
  try {
    assert.deepEqual(await collectCheckFiles(root), [
      "bin/busker.js",
      "scripts/tool.mjs",
      "src/busker/zeta.mjs",
      "src/cli.mjs",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("test discovery covers test/**/*.test.mjs only, sorted", async () => {
  const root = await fixture([
    "test/b.test.mjs",
    "test/nested/a.test.mjs",
    "test/helper.mjs",
    "test/data.json",
    "src/not-a-test.test.mjs",
  ]);
  try {
    assert.deepEqual(await collectTestFiles(root), ["test/b.test.mjs", "test/nested/a.test.mjs"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("godot python steps preserved from the old test chain, in order", () => {
  assert.deepEqual(PYTHON_TEST_STEPS, [
    ["-m", "unittest", "discover", "-s", "godot/loader/tests"],
    ["-m", "unittest", "discover", "-s", "godot/installer/tests"],
    ["-m", "unittest", "discover", "-s", "godot/index-regen/tests"],
    ["godot/index-regen/regen.py", "--check"],
  ]);
});

test("empty discovery fails closed instead of passing", async () => {
  const root = await fixture(["README.md"]);
  try {
    assert.equal(await main(["lint"], root), 1);
    assert.equal(await main(["typecheck"], root), 1);
    assert.equal(await main(["test"], root), 1);
    assert.equal(await main(["bogus"], root), 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("real tree: discovery matches an independent walk, nothing dropped", async () => {
  async function independent(dir, accept) {
    const out = [];
    for (const entry of await readdir(path.join(CLI_ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") out.push(...(await independent(rel, accept)));
      } else if (entry.isFile() && accept(entry.name)) out.push(rel);
    }
    return out;
  }
  const expectedChecks = (
    await Promise.all(
      ["bin", "src", "scripts"].map((d) => independent(d, (n) => n.endsWith(".js") || n.endsWith(".mjs"))),
    )
  )
    .flat()
    .sort();
  assert.deepEqual(await collectCheckFiles(CLI_ROOT), expectedChecks);
  assert.ok(expectedChecks.includes("scripts/run-checks.mjs"), "runner checks itself");

  const expectedTests = (await independent("test", (n) => n.endsWith(".test.mjs"))).sort();
  assert.deepEqual(await collectTestFiles(CLI_ROOT), expectedTests);
  assert.ok(expectedTests.includes("test/run-checks.test.mjs"), "this test is auto-discovered");
});
