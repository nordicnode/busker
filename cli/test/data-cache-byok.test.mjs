// DATA lane (nordicnode0011@gmail.com) cache/BYOK selective landing:
// Space snapshot has no cache/BYOK groups; main already carries BYOK
// config/egress, so only verified gaps land — explicit config must
// not reach private/metadata IPs, non-network protocols must not
// inherit loopback, and empty user config must not suppress BYOK.
import assert from "node:assert/strict";
import test from "node:test";

import { egressDecision } from "../src/busker/egress.mjs";
import { buskerConfigContent } from "../src/busker/fork.mjs";

test("explicit config cannot reach private/link-local/metadata IPs", () => {
  for (const url of [
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/rpc",
    "https://172.16.0.9/rpc",
    "https://192.168.1.1/rpc",
    "https://[fe80::1]/rpc",
    "https://[fd00::1]/rpc",
    "https://[::ffff:10.0.0.5]/rpc",
  ]) {
    const d = egressDecision(url, { explicit: true });
    assert.equal(d.allow, false, url);
    assert.equal(d.category, "non-public-ip", url);
  }
});

test("only http/https/ws/wss; loopback is the whole 127/8", () => {
  assert.equal(egressDecision("file://127.0.0.1/etc/passwd", { explicit: true }).allow, false);
  assert.equal(egressDecision("ftp://mcp.example.com/x", { explicit: true }).allow, false);
  assert.equal(egressDecision("http://127.0.0.2:4096/").category, "loopback");
  assert.equal(egressDecision("ws://localhost:4096/").category, "loopback");
  assert.equal(
    egressDecision("wss://mcp.example.com/rpc", { explicit: true }).category,
    "explicit",
  );
  assert.equal(egressDecision("ws://mcp.example.com/rpc", { explicit: true }).allow, false);
});

test("empty user config does not suppress BYOK injection", () => {
  for (const value of ["", "  \n"]) {
    const content = buskerConfigContent({ OPENCODE_CONFIG_CONTENT: value }, "/nonexistent-busker");
    assert.ok(content?.includes("{env:ANTHROPIC_API_KEY}"), JSON.stringify(value));
    assert.ok(!content.includes("sk-"), "env references only, never key values");
  }
  assert.equal(
    buskerConfigContent({ OPENCODE_CONFIG_CONTENT: '{"provider":{}}' }, "/nonexistent-busker"),
    undefined,
  );
  for (const value of ["1", "true", " TRUE "]) {
    assert.equal(
      buskerConfigContent({ BUSKER_DISABLE_BYOK_CONFIG: value }, "/nonexistent-busker"),
      undefined,
      value,
    );
  }
});
