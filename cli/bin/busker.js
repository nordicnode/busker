#!/usr/bin/env node
// Node guard first, in syntax old Node can still parse: engines
// declares node>=22, but nothing enforced it, so an old Node died
// inside the overlay with a cryptic module/syntax error instead of
// saying what to upgrade. Dynamic import keeps cli.mjs (and its
// newer syntax) unloaded until the version is known good.
var major = parseInt(String(process.versions.node).split(".")[0], 10);
if (!(major >= 22)) {
  console.error(
    "busker needs Node >=22 (you have " + process.versions.node + "). Upgrade Node, then try again.",
  );
  process.exitCode = 1;
} else {
  const { run } = await import("../src/cli.mjs");
  // exitCode, not process.exit(): exit() can truncate piped stdout.
  process.exitCode = await run(process.argv.slice(2));
}
