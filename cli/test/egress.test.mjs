import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assertEgressAllowed, egressDecision } from "../src/busker/egress.mjs";
import { forkEnv } from "../src/busker/fork.mjs";

const cliDir = join(dirname(fileURLToPath(import.meta.url)), "..");

test("upstream hosted egress denied: zen/auth/console/inference/share/update", () => {
  for (const url of [
    "https://opencode.ai/zen/v1/chat",
    "https://opencode.ai/auth",
    "https://opencode.ai/console",
    "https://opencode.ai/inference/v1",
    "https://opencode.ai/share/abc",
    "https://opencode.ai/update",
    "https://app.opencode.ai/proxy",
  ]) {
    const d = egressDecision(url);
    assert.equal(d.allow, false, url);
    assert.equal(d.category, "denied-upstream", url);
    // Even explicit user configuration cannot re-enable via policy.
    assert.equal(egressDecision(url, { explicit: true }).allow, false, url);
  }
});

test("models catalog, tunnel, figma, exa and telemetry denied by default", () => {
  for (const url of [
    "https://models.opencode.ai/api.json",
    "https://models.dev/api.json",
    "https://opentunnel.dev/pair",
    "https://www.figma.com/file/x",
    "https://api.exa.ai/search",
    "https://app.posthog.com/capture",
    "https://o0.ingest.sentry.io/api/1/store",
    "https://api.segment.io/v1/track",
    "https://api.mixpanel.com/track",
    "https://api2.amplitude.com/2/httpapi",
  ]) {
    assert.equal(egressDecision(url).allow, false, url);
  }
});

test("unknown host denied by default, allowed only when explicit (MCP)", () => {
  assert.equal(egressDecision("https://mcp.example.com/rpc").allow, false);
  const d = egressDecision("https://mcp.example.com/rpc", { explicit: true });
  assert.equal(d.allow, true);
  assert.equal(d.category, "explicit");
});

test("BYOK providers allowed only when explicitly configured", () => {
  for (const url of [
    "https://api.anthropic.com/v1/messages",
    "https://api.deepseek.com/chat/completions",
    "https://api.openai.com/v1/responses",
    "https://generativelanguage.googleapis.com/v1beta/models",
    "https://openrouter.ai/api/v1/chat/completions",
  ]) {
    assert.equal(egressDecision(url).allow, false, url);
    const d = egressDecision(url, { explicit: true });
    assert.equal(d.allow, true, url);
    assert.equal(d.category, "byok", url);
  }
});

test("loopback allowed, non-HTTPS and invalid denied", () => {
  assert.equal(egressDecision("http://127.0.0.1:18765/v1").allow, true);
  assert.equal(egressDecision("http://localhost:4096/").allow, true);
  assert.equal(egressDecision("http://api.anthropic.com/v1").allow, false);
  assert.equal(egressDecision("not a url").allow, false);
  assert.throws(() => assertEgressAllowed("https://opencode.ai/zen"), /egress denied/);
  assert.equal(assertEgressAllowed("https://api.deepseek.com/x", { explicit: true }).allow, true);
});

test("forkEnv defaults keep update/models off and strip upstream key", () => {
  const env = forkEnv({ OPENCODE_API_KEY: "canary" });
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
  assert.equal(env.OPENCODE_API_KEY, undefined);
});

test("NOTICE: non-affiliation, MIT text, no Busker licence by assumption", () => {
  const notice = readFileSync(join(cliDir, "NOTICE"), "utf8");
  assert.match(notice, /independent fork of OpenCode/);
  assert.match(notice, /not affiliated with/);
  assert.match(notice, /1b18877181a7c61336769ab1ee4e189403096872/);
  assert.match(notice, /Copyright \(c\) 2025 opencode/);
  assert.match(notice, /no Busker licence granted by this notice/);
  assert.match(notice, /UNKNOWN 0/);
  assert.doesNotMatch(notice, /Busker additions are licensed under the MIT/);
});

// Free model catalog (ADR-0010).
test("NVIDIA NIM is a BYOK host: explicit only, exact host only", () => {
  const url = "https://integrate.api.nvidia.com/v1/chat/completions";
  assert.equal(egressDecision(url).allow, false);
  assert.equal(egressDecision(url).category, "byok-unconfigured");
  const d = egressDecision(url, { explicit: true });
  assert.equal(d.allow, true);
  assert.equal(d.category, "byok");
  assert.equal(egressDecision("https://evil.integrate.api.nvidia.com/v1", { explicit: true }).allow, false);
  assert.equal(egressDecision("https://integrate.api.nvidia.com:8443/v1", { explicit: true }).allow, false);
  // OpenRouter (openrouter-free uses the same host) stays explicit-only.
  assert.equal(egressDecision("https://openrouter.ai/api/v1/chat/completions").allow, false);
  assert.equal(egressDecision("https://openrouter.ai/api/v1/chat/completions", { explicit: true }).allow, true);
});

test("free model catalog: only Busker's catalog path, read without explicit config", async () => {
  const { DEFAULT_CATALOG_URL } = await import("../src/busker/free-models.mjs");
  const d = egressDecision(DEFAULT_CATALOG_URL);
  assert.equal(d.allow, true);
  assert.equal(d.category, "catalog");
  for (const url of [
    "https://raw.githubusercontent.com/someone/else/main/x.json",
    "https://raw.githubusercontent.com/nordicnode/busker/main/plan.md",
    "https://raw.githubusercontent.com/nordicnode/busker/catalog/../main/secret",
    "https://raw.githubusercontent.com/nordicnode/busker/catalog/%2e%2e/main/x",
    `${DEFAULT_CATALOG_URL}?u=1`,
    "http://raw.githubusercontent.com/nordicnode/busker/catalog/free-models.json",
    "https://raw.githubusercontent.com:444/nordicnode/busker/catalog/free-models.json",
    "https://x:y@raw.githubusercontent.com/nordicnode/busker/catalog/free-models.json",
    "https://evil.raw.githubusercontent.com/nordicnode/busker/catalog/free-models.json",
  ]) {
    assert.notEqual(egressDecision(url).category, "catalog", url);
    assert.equal(egressDecision(url).allow, false, url);
  }
  // models.dev stays denied for the CLI (only CI reads it).
  assert.equal(egressDecision("https://models.dev/api.json", { explicit: true }).allow, false);
});
