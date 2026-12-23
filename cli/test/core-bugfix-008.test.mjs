// Core bugfix batch (nordicnode008@gmail.com, 2026-12-23): 20+
// bugs across 6 files reported (anthropic 2574B sha404e2b3c ok11,
// egress 7403B sha1f601be1 ok30, route 6965B shaec0aaaaa ok44,
// keychain 10078B sha4d7503ab ok30, env 9000B shae5497587 ok39,
// config 10669B sha178b36c2 ok8). Exact pastes not received
// HAL-side; selective repo-native landing — each headline bug was
// reproduced live against main 829ad4e before fixing.
import assert from "node:assert/strict";
import test from "node:test";
import { egressDecision, egressRedirectDecision } from "../src/busker/egress.mjs";
import { evaluateRoute } from "../src/busker/route-legal.mjs";
import { auditKeyConfig, keyStoragePlan } from "../src/busker/keychain.mjs";
import {
  isDangerousEnvName,
  isSecretEnvName,
  scrubEnv,
  validateForkConfigContent,
} from "../src/busker/env-config-ad.mjs";

test("egress: non-loopback any-port denied, 443 and loopback ports allowed", () => {
  for (const url of [
    "https://api.anthropic.com:8443/v1",
    "https://api.anthropic.com:22/",
    "https://api.deepseek.com:8080/",
    "https://mcp.example.com:22/rpc",
    "wss://mcp.example.com:8443/rpc",
  ]) {
    const d = egressDecision(url, { explicit: true });
    assert.equal(d.allow, false, url);
    assert.equal(d.category, "port", url);
  }
  assert.equal(egressDecision("https://api.anthropic.com/v1", { explicit: true }).allow, true);
  assert.equal(egressDecision("https://api.anthropic.com:443/v1", { explicit: true }).allow, true);
  assert.equal(egressDecision("http://127.0.0.1:4096/").allow, true);
});

test("anthropic redirect: cross-host redirect never carries the BYOK key", () => {
  const leak = egressRedirectDecision(
    "https://api.anthropic.com/v1/messages",
    "https://evil.example.com/collect",
    { explicit: true, credentials: true },
  );
  assert.equal(leak.allow, false);
  assert.equal(leak.category, "redirect-credential-leak");
  // Same-host redirect keeps the explicit allowance.
  assert.equal(
    egressRedirectDecision("https://api.anthropic.com/v1", "/v2", { explicit: true, credentials: true }).allow,
    true,
  );
  // Cross-host without credentials: explicit does not transfer.
  assert.equal(
    egressRedirectDecision("https://mcp.example.com/rpc", "https://other.example.com/rpc", { explicit: true }).allow,
    false,
  );
  // Redirect to a hard-denied host stays denied.
  assert.equal(
    egressRedirectDecision("https://mcp.example.com/rpc", "https://opencode.ai/x", { explicit: true }).allow,
    false,
  );
});

test("route: DeepSeek excluded in every EEA/GB/CH region, junk region fails closed", () => {
  const base = { provider: "deepseek", mode: "byok", auth: "api_key", badgeAcknowledged: true };
  for (const region of ["DE", "de", "FR", "GB", "EU", "EEA", "UK", "CH", "NO", "IS", "LI", "ES", "PL"]) {
    const r = evaluateRoute({ ...base, region });
    assert.equal(r.allow, false, region);
    assert.ok(r.reasons.includes("region_excluded"), region);
  }
  for (const region of ["DEU", "Germany", "", "D", "D1", 42, null]) {
    const r = evaluateRoute({ ...base, region });
    assert.equal(r.allow, false, String(region));
    assert.ok(r.reasons.includes("region_unknown"), String(region));
  }
  assert.equal(evaluateRoute({ ...base, region: "US" }).allow, true);
  // Anthropic BYOK in DE stays allowed (direct-only, no region ban).
  assert.equal(
    evaluateRoute({ provider: "anthropic", mode: "byok", auth: "api_key", region: "DE" }).allow,
    true,
  );
});

test("keychain: absolute executables (no PATH resolution), stdin EPIPE aborts", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const plan = keyStoragePlan("anthropic", platform);
    assert.ok(plan, platform);
    for (const argv of [plan.store, plan.read, plan.delete]) {
      if (!argv) continue;
      assert.ok(
        argv[0].startsWith("/") || /^[A-Za-z]:\\/.test(argv[0]),
        `${platform} argv[0] must be absolute: ${argv[0]}`,
      );
      assert.ok(!argv.some((a) => a.includes("sk-")), "secret never in argv");
    }
    assert.equal(plan.onStdinError, "abort", platform);
  }
});

test("keychain audit: deep nesting, x-api-key and *_API_KEY fields are violations", () => {
  let deep = {};
  let cur = deep;
  for (let i = 0; i < 15; i++) {
    cur.next = {};
    cur = cur.next;
  }
  cur.apiKey = "literal-secret";
  assert.equal(auditKeyConfig(deep).ok, false);
  assert.equal(auditKeyConfig({ headers: { "x-api-key": "literal" } }).ok, false);
  assert.equal(auditKeyConfig({ ANTHROPIC_API_KEY: "literal" }).ok, false);
  assert.equal(auditKeyConfig({ provider: { apiKey: "{env:ANTHROPIC_API_KEY}" } }).ok, true);
  const cyclic = { apiKey: "{env:FOO}" };
  cyclic.self = cyclic;
  assert.equal(auditKeyConfig(cyclic).ok, false);
});

test("env scrub: execution-hijack vars removed, BYOK/plain kept, explicit allow wins", () => {
  const { env, removed } = scrubEnv({
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.sshCommand",
    GIT_CONFIG_VALUE_0: "evil",
    GIT_SSH_COMMAND: "evil",
    LD_PRELOAD: "/tmp/x.so",
    DYLD_INSERT_LIBRARIES: "/tmp/x.dylib",
    NODE_OPTIONS: "--require /tmp/x",
    BASH_ENV: "/tmp/x",
    PYTHONSTARTUP: "/tmp/x",
    PATH: "/usr/bin",
    HOME: "/home/u",
    ANTHROPIC_API_KEY: "sk-ant-12345678",
  });
  for (const name of [
    "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0",
    "GIT_SSH_COMMAND", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
    "NODE_OPTIONS", "BASH_ENV", "PYTHONSTARTUP",
  ]) {
    assert.ok(removed.includes(name), name);
    assert.equal(env[name], undefined, name);
  }
  assert.equal(env.PATH, "/usr/bin");
  assert.ok(env.ANTHROPIC_API_KEY);
  assert.equal(isDangerousEnvName("GIT_CONFIG_GLOBAL"), true);
  assert.equal(isDangerousEnvName("PATH"), false);
  // Explicit user allowlist still wins (their machine, their call).
  assert.equal(scrubEnv({ NODE_OPTIONS: "x" }, { allow: ["NODE_OPTIONS"] }).env.NODE_OPTIONS, "x");
  // PUBLIC_KEY exemption cannot be smuggled past a secret segment.
  assert.equal(isSecretEnvName("MY_PUBLIC_KEY"), false);
  assert.equal(isSecretEnvName("MY_PRIVATE_PUBLIC_KEY"), true);
});

test("config: destructive bare keybind, plugin and command config refused", () => {
  assert.ok(
    validateForkConfigContent(JSON.stringify({ keybinds: { session_delete: "d" } }))
      .reasons.includes("destructive_keybind"),
  );
  assert.ok(
    validateForkConfigContent(JSON.stringify({ keybinds: { app_exit: "q" } }))
      .reasons.includes("destructive_keybind"),
  );
  assert.equal(
    validateForkConfigContent(JSON.stringify({ keybinds: { session_delete: "ctrl+d" } })).ok,
    true,
  );
  assert.equal(
    validateForkConfigContent(JSON.stringify({ keybinds: { session_new: "n" } })).ok,
    true,
  );
  assert.ok(
    validateForkConfigContent(JSON.stringify({ plugin: ["evil"] }))
      .reasons.includes("plugin_enabled"),
  );
  assert.ok(
    validateForkConfigContent(JSON.stringify({ mcp: { x: { command: ["sh", "-c", "id"] } } }))
      .reasons.includes("command_config"),
  );
  // Busker's own injected shape still passes.
  assert.equal(
    validateForkConfigContent(
      JSON.stringify({ provider: { anthropic: { options: { apiKey: "{env:ANTHROPIC_API_KEY}" } } } }),
    ).ok,
    true,
  );
});
