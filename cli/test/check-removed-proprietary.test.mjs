import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkRemovedProprietary } from "../scripts/check-removed-proprietary.mjs";

test("shipped tree has no claude-agent-sdk, no @sentry, no plugin path", () => {
  assert.deepEqual(checkRemovedProprietary(), []);
});

test("gate catches a reintroduced dependency, lockfile entry and plugin dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "busker-removed-"));
  mkdirSync(join(dir, "packages/core/src/plugin/provider/claude-agent"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ dependencies: { "@sentry/solid": "10.71.0" } }),
  );
  writeFileSync(join(dir, "bun.lock"), '{ "@anthropic-ai/claude-agent-sdk": [] }');
  const violations = checkRemovedProprietary(dir);
  assert.equal(violations.length, 3, violations.join("\n"));
});
