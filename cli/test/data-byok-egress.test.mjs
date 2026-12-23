// DATA lane (nordicnode0011@gmail.com) BYOK selective landing: main
// already carries BYOK config/egress; this covers only the gaps —
// provider-host subdomains inheriting the BYOK allowance, trailing-dot
// deny-list bypass, URL credentials, and whitespace-only keys reading
// as configured in `busker doctor`.
import assert from "node:assert/strict";
import test from "node:test";

import { egressDecision } from "../src/busker/egress.mjs";
import { byokStatus } from "../src/cli.mjs";

test("BYOK allowance is exact-host only, subdomains denied", () => {
  for (const url of [
    "https://evil.api.anthropic.com/v1/messages",
    "https://api.openai.com.evil.example/v1",
    "https://sub.openrouter.ai/api/v1",
  ]) {
    const d = egressDecision(url, { explicit: true });
    assert.notEqual(d.category, "byok", url);
    if (url.includes("evil.example")) assert.equal(d.allow, true, url); // explicit MCP
    else {
      assert.equal(d.allow, false, url);
      assert.equal(d.category, "byok-subdomain", url);
    }
  }
  assert.equal(
    egressDecision("https://api.anthropic.com/v1/messages", { explicit: true }).category,
    "byok",
  );
  assert.equal(egressDecision("https://evil.api.anthropic.com/v1").allow, false);
});

test("trailing-dot hosts cannot bypass the deny list", () => {
  for (const url of [
    "https://opencode.ai./zen/v1/chat",
    "https://app.opencode.ai./proxy",
    "https://models.dev./api.json",
  ]) {
    const d = egressDecision(url, { explicit: true });
    assert.equal(d.allow, false, url);
    assert.equal(d.category, "denied-upstream", url);
  }
  // Trailing dot on a real BYOK host still classifies as BYOK.
  assert.equal(
    egressDecision("https://api.deepseek.com./chat", { explicit: true }).category,
    "byok",
  );
});

test("URL credentials denied even for explicit/BYOK/loopback", () => {
  for (const url of [
    "https://user:pass@api.anthropic.com/v1",
    "https://user@mcp.example.com/rpc",
    "http://user:pass@127.0.0.1:4096/",
  ]) {
    const d = egressDecision(url, { explicit: true });
    assert.equal(d.allow, false, url);
    assert.equal(d.category, "credentials-in-url", url);
  }
});

test("whitespace-only BYOK key is not configured; value never returned", () => {
  const status = byokStatus({ ANTHROPIC_API_KEY: "   ", OPENAI_API_KEY: "canary" });
  assert.equal(status.find((p) => p.id === "anthropic").configured, false);
  assert.equal(status.find((p) => p.id === "openai").configured, true);
  assert.ok(!JSON.stringify(status).includes("canary"));
});
