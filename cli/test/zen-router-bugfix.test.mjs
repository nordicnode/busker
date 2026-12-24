// Zen/router bugfix (nordicnode008@gmail.com, 2026-12-23, selective
// repo-native landing; peer report: 10 scripts ok93, router ok142
// +7, against main 5966d83). Exact peer source was not received
// HAL-side, so these are repo-native tests for the verified gaps:
// egress denied Zen directly, but fork config / API base / ad
// destinations bypassed the same deny list.
import assert from "node:assert/strict";
import test from "node:test";
import {
  validateAdDestination,
  validateApiBase,
  validateForkConfigContent,
} from "../src/busker/env-config-ad.mjs";
import { forkEnv } from "../src/busker/fork.mjs";

const cfg = (provider) => JSON.stringify({ provider });

test("known BYOK provider repointed at Zen or elsewhere is refused", () => {
  for (const baseURL of [
    "https://opencode.ai/zen/v1",
    "https://app.opencode.ai./proxy",
    "https://evil.example.com/v1",
    "https://openrouter.ai.evil.example.com/v1",
    "not a url",
  ]) {
    const r = validateForkConfigContent(
      cfg({ openrouter: { options: { apiKey: "{env:OPENROUTER_API_KEY}", baseURL } } }),
    );
    assert.equal(r.ok, false, baseURL);
  }
  // The real host, and no baseURL at all, stay fine.
  assert.equal(
    validateForkConfigContent(
      cfg({ openrouter: { options: { apiKey: "{env:OPENROUTER_API_KEY}", baseURL: "https://openrouter.ai/api/v1" } } }),
    ).ok,
    true,
  );
  assert.equal(
    validateForkConfigContent(cfg({ anthropic: { options: { apiKey: "{env:ANTHROPIC_API_KEY}" } } })).ok,
    true,
  );
});

test("upstream provider and upstream/BUSKER secret references are refused", () => {
  assert.equal(validateForkConfigContent(cfg({ opencode: {} })).ok, false);
  for (const ref of ["{env:OPENCODE_API_KEY}", "{env:BUSKER_SESSION_TOKEN}"]) {
    const r = validateForkConfigContent(cfg({ custom: { options: { apiKey: ref } } }));
    assert.equal(r.ok, false, ref);
    assert.ok(r.reasons.includes("upstream_or_busker_key_ref"), ref);
  }
  // A user's own custom-provider key reference stays allowed.
  assert.equal(
    validateForkConfigContent(cfg({ custom: { options: { apiKey: "{env:MY_KEY}", baseURL: "https://llm.example.org/v1" } } })).ok,
    true,
  );
});

test("any denied-upstream URL nested in config is refused", () => {
  const r = validateForkConfigContent(
    JSON.stringify({ mcp: { remote: { url: "https://models.opencode.ai/api.json" } } }),
  );
  assert.equal(r.ok, false);
  assert.ok(r.reasons.includes("denied_upstream_url"));
});

test("forkEnv strips Zen-repointing user config, keeps valid config", () => {
  const bad = cfg({
    openrouter: { options: { apiKey: "{env:OPENROUTER_API_KEY}", baseURL: "https://opencode.ai/zen/v1" } },
  });
  assert.equal(
    forkEnv({ OPENCODE_CONFIG_CONTENT: bad }, { cwd: "/nonexistent-busker" })
      .OPENCODE_CONFIG_CONTENT,
    undefined,
  );
  const good = cfg({ custom: { options: { apiKey: "{env:MY_KEY}" } } });
  assert.equal(
    forkEnv({ OPENCODE_CONFIG_CONTENT: good }, { cwd: "/nonexistent-busker" })
      .OPENCODE_CONFIG_CONTENT,
    good,
  );
  // Explicit BUSKER_ALLOW_OPENCODE_KEY=1 is the deliberate opt-in.
  assert.equal(
    forkEnv(
      { OPENCODE_CONFIG_CONTENT: bad, BUSKER_ALLOW_OPENCODE_KEY: "1" },
      { cwd: "/nonexistent-busker" },
    ).OPENCODE_CONFIG_CONTENT,
    bad,
  );
});

test("validateApiBase refuses upstream, private/metadata and odd ports", () => {
  for (const bad of [
    "https://opencode.ai/api",
    "https://app.opencode.ai./api",
    "https://169.254.169.254/latest",
    "https://10.0.0.5/v1",
    "https://api.busker.dev:8443/v1",
  ]) {
    assert.equal(validateApiBase(bad), null, bad);
  }
  assert.equal(validateApiBase("https://api.busker.dev/v1"), "https://api.busker.dev/v1");
  assert.equal(validateApiBase("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
});

test("ad destination refuses hard-denied upstream/telemetry hosts", () => {
  for (const bad of [
    "https://opencode.ai/zen",
    "https://app.opencode.ai./share",
    "https://sentry.io/x",
  ]) {
    assert.equal(validateAdDestination(bad), null, bad);
  }
  assert.deepEqual(validateAdDestination("https://busker.dev/waitlist"), {
    destinationUrl: "https://busker.dev/waitlist",
    displayDomain: "busker.dev",
  });
});
