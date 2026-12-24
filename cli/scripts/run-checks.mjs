#!/usr/bin/env node
// Directory-discovered lint/typecheck/test runner for the CLI workspace.
//
// Why: package.json used to enumerate every source file in the lint and
// typecheck chains and every test file in the test chain. Every PR that
// added a module or a test edited the same three long lines, so nearly
// every PR conflicted with every other PR on cli/package.json and had to
// be union-resolved by hand before it could merge.
//
// Now coverage is defined by directory, not by list:
//   lint/typecheck: `node --check` on every .js/.mjs under bin/, src/ and
//                   scripts/ (recursive, node_modules excluded)
//   test:           `node --test` on every *.test.mjs under test/ (recursive),
//                   then the Godot Python suites + index-regen check, in the
//                   same order the old chain ran them
// Adding a module or a test needs no package.json edit, so PRs stop
// conflicting there. Discovery is sorted for deterministic order, and an
// empty discovery fails closed instead of silently checking nothing.

import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CHECK_DIRS = ["bin", "src", "scripts"];
export const TEST_DIR = "test";
// Preserved verbatim from the old test chain, run after the node tests pass.
export const PYTHON_TEST_STEPS = [
  ["-m", "unittest", "discover", "-s", "godot/loader/tests"],
  ["-m", "unittest", "discover", "-s", "godot/installer/tests"],
  ["-m", "unittest", "discover", "-s", "godot/index-regen/tests"],
  ["godot/index-regen/regen.py", "--check"],
];

const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function walk(root, dir, accept) {
  const found = [];
  let entries;
  try {
    entries = await readdir(path.join(root, dir), { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return found;
    throw err;
  }
  for (const entry of entries) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") found.push(...(await walk(root, rel, accept)));
    } else if (entry.isFile() && accept(entry.name)) {
      found.push(rel);
    }
  }
  return found;
}

/** Every .js/.mjs under bin/, src/, scripts/, sorted. */
export async function collectCheckFiles(root = CLI_ROOT) {
  const all = [];
  for (const dir of CHECK_DIRS) {
    all.push(...(await walk(root, dir, (name) => name.endsWith(".js") || name.endsWith(".mjs"))));
  }
  return all.sort();
}

/** Every *.test.mjs under test/, sorted. */
export async function collectTestFiles(root = CLI_ROOT) {
  return (await walk(root, TEST_DIR, (name) => name.endsWith(".test.mjs"))).sort();
}

function run(command, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: "inherit", env: env ?? process.env });
    child.on("error", (err) => resolve({ code: 1, error: err }));
    child.on("close", (code, signal) => resolve({ code: code ?? 1, signal }));
  });
}

async function checkAll(files, root) {
  // node --check is per-file; run a bounded pool so 65+ files do not take
  // 65 serial node startups, and report failures in sorted file order.
  const limit = Math.max(1, Math.min(8, availableParallelism()));
  const failures = [];
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const file = files[next++];
      const { code, error } = await run(process.execPath, ["--check", file], root);
      if (error) console.error(`run-checks: could not check ${file}: ${error.message}`);
      if (code !== 0) failures.push(file);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, files.length) }, worker));
  return failures.sort();
}

export async function main(argv = process.argv.slice(2), root = CLI_ROOT) {
  const [mode, ...extra] = argv;
  if (mode === "lint" || mode === "typecheck") {
    const files = await collectCheckFiles(root);
    if (files.length === 0) {
      console.error(`run-checks: no .js/.mjs files found under ${CHECK_DIRS.join("/, ")}/ — refusing to pass an empty ${mode}`);
      return 1;
    }
    const failures = await checkAll(files, root);
    if (failures.length > 0) {
      console.error(`run-checks: ${mode} failed for ${failures.length}/${files.length} files: ${failures.join(", ")}`);
      return 1;
    }
    console.log(`run-checks: ${mode} ok (${files.length} files)`);
    return 0;
  }
  if (mode === "test") {
    const files = await collectTestFiles(root);
    if (files.length === 0) {
      console.error(`run-checks: no *.test.mjs files found under ${TEST_DIR}/ — refusing to pass an empty test run`);
      return 1;
    }
    console.log(`run-checks: test (${files.length} files)`);
    const { code, error } = await run(process.execPath, ["--test", ...extra, ...files], root);
    if (error) console.error(`run-checks: could not run tests: ${error.message}`);
    if (code !== 0) return code;
    for (const step of PYTHON_TEST_STEPS) {
      console.log(`run-checks: python3 ${step.join(" ")}`);
      const py = await run("python3", step, root, { ...process.env, PYTHONDONTWRITEBYTECODE: "1" });
      if (py.error) console.error(`run-checks: could not run python3 ${step.join(" ")}: ${py.error.message}`);
      if (py.code !== 0) return py.code;
    }
    return 0;
  }
  console.error("usage: run-checks.mjs <lint|typecheck|test> [extra node --test args]");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
