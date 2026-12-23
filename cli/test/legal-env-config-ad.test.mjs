// Legal env/config/ad gates (selective; see env-config-ad.mjs header
// for source reports). Pins the real gaps fixed at root: fork child
// inheriting unrelated credentials, junk kill-switch failing open,
// and placeholder/mimicry ad destinations rendering.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAdRequestQuery,
  isSecretEnvName,
  parseAllowEnv,
  resolveBuskerConfig,
  scrubEnv,
  validateAdCreative,
  validateAdDestination,
  validateApiBase,
  validateForkConfigContent,
} from "../src/busker/env-config-ad.mjs";
import { forkEnv } from "../src/busker/fork.mjs";
import { fetchHouseAdLine, renderableHouseAd } from "../src/busker/overlay.mjs";

test("scrubEnv removes secret-named and credential-shaped values, keeps BYOK + plain vars", () => {
  const { env, removed } = scrubEnv({
    PATH: "/usr/bin",
    HOME: "/home/x",
    ANTHROPIC_API_KEY: "sk-ant-test",
    BUSKER_SESSION_TOKEN: "jwt-value",
    AWS_SECRET_ACCESS_KEY: "aws-value",
    GITHUB_TOKEN: "gh-value",
    DATABASE_URL: "postgres://user:pass@host/db",
    INNOCENT_NAME: "sk-1234567890abcdef",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
    PWD: "/work",
    MY_PUBLIC_KEY: "ssh-ed25519 AAAA",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
  assert.equal(env.SSH_AUTH_SOCK, "/tmp/agent.sock");
  assert.equal(env.PWD, "/work");
  assert.equal(env.MY_PUBLIC_KEY, "ssh-ed25519 AAAA");
  for (const name of [
    "BUSKER_SESSION_TOKEN", "AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN",
    "DATABASE_URL", "INNOCENT_NAME",
  ]) {
    assert.equal(env[name], undefined, name);
    assert.ok(removed.includes(name), name);
  }
});

test("scrubEnv explicit allowlist passes named vars; junk/non-string/getters drop; no mutation", () => {
  const input = { CUSTOM_TOKEN: "v", COUNT: 3, PATH: "/bin" };
  Object.defineProperty(input, "BOOM_TOKEN", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  const { env, removed } = scrubEnv(input, { allow: ["CUSTOM_TOKEN", "bad name!"] });
  assert.equal(env.CUSTOM_TOKEN, "v");
  assert.equal(env.COUNT, undefined);
  assert.ok(removed.includes("COUNT") && removed.includes("BOOM_TOKEN"));
  assert.equal(input.CUSTOM_TOKEN, "v");
  assert.deepEqual(scrubEnv(null), { env: {}, removed: [] });
  assert.equal(isSecretEnvName("OPENAI_API_KEY"), true);
  assert.equal(isSecretEnvName("KEYBOARD_LAYOUT"), false);
});

test("parseAllowEnv validates names only and caps", () => {
  assert.deepEqual(parseAllowEnv("A_TOKEN, B_TOKEN  bad-name! C"), ["A_TOKEN", "B_TOKEN", "C"]);
  assert.deepEqual(parseAllowEnv(undefined), []);
  assert.equal(parseAllowEnv(Array.from({ length: 40 }, (_, i) => `V${i}`).join(" ")).length, 32);
});

test("forkEnv scrubs session/unrelated secrets, keeps BYOK, honours explicit allows", () => {
  const env = forkEnv({
    PATH: "/usr/bin",
    ANTHROPIC_API_KEY: "sk-ant-test",
    BUSKER_SESSION_TOKEN: "jwt",
    AWS_SECRET_ACCESS_KEY: "aws",
    OPENCODE_API_KEY: "upstream",
    CUSTOM_TOKEN: "custom",
    BUSKER_ALLOW_ENV: "CUSTOM_TOKEN",
  }, { cwd: "/nonexistent-busker" });
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-test");
  assert.equal(env.CUSTOM_TOKEN, "custom");
  assert.equal(env.BUSKER_SESSION_TOKEN, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(env.OPENCODE_API_KEY, undefined);
  const allowed = forkEnv(
    { OPENCODE_API_KEY: "upstream", BUSKER_ALLOW_OPENCODE_KEY: "1" },
    { cwd: "/nonexistent-busker" },
  );
  assert.equal(allowed.OPENCODE_API_KEY, "upstream");
});

test("forkEnv drops user config carrying a literal secret, keeps env-reference config", () => {
  const literal = forkEnv(
    { OPENCODE_CONFIG_CONTENT: '{"provider":{"x":{"options":{"apiKey":"sk-1234567890"}}}}' },
    { cwd: "/nonexistent-busker" },
  );
  assert.equal(literal.OPENCODE_CONFIG_CONTENT, undefined);
  const referenced = forkEnv(
    { OPENCODE_CONFIG_CONTENT: '{"provider":{"x":{"options":{"apiKey":"{env:MY_KEY}"}}}}' },
    { cwd: "/nonexistent-busker" },
  );
  assert.match(referenced.OPENCODE_CONFIG_CONTENT, /env:MY_KEY/);
});

test("resolveBuskerConfig: junk kill-switch pauses, junk ads flag stays off", () => {
  assert.equal(resolveBuskerConfig({}).killSwitch, false);
  assert.equal(resolveBuskerConfig({ BUSKER_KILL_SWITCH: "0" }).killSwitch, false);
  assert.equal(resolveBuskerConfig({ BUSKER_KILL_SWITCH: "banana" }).killSwitch, true);
  assert.equal(resolveBuskerConfig({ BUSKER_HOUSE_ADS_ENABLED: "banana" }).houseAdsEnabled, false);
  assert.equal(resolveBuskerConfig({ BUSKER_HOUSE_ADS_ENABLED: "yes" }).houseAdsEnabled, true);
  const junk = resolveBuskerConfig({ BUSKER_KILL_SWITCH: "banana" });
  assert.ok(junk.issues.includes("kill_switch_flag_junk"));
  const throwing = {};
  Object.defineProperty(throwing, "BUSKER_KILL_SWITCH", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(resolveBuskerConfig(throwing).killSwitch, true);
});

test("validateApiBase rejects userinfo/query/fragment and non-loopback http", () => {
  assert.equal(validateApiBase("https://api.busker.dev/v1/"), "https://api.busker.dev/v1");
  assert.equal(validateApiBase("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(validateApiBase("https://user:pass@api.busker.dev"), null);
  assert.equal(validateApiBase("https://api.busker.dev/?token=x"), null);
  assert.equal(validateApiBase("https://api.busker.dev/#frag"), null);
  assert.equal(validateApiBase("http://api.busker.dev"), null);
  assert.equal(validateApiBase(""), null);
});

test("validateForkConfigContent: env references only, no remote/sharing", () => {
  assert.equal(
    validateForkConfigContent('{"provider":{"anthropic":{"options":{"apiKey":"{env:ANTHROPIC_API_KEY}"}}}}').ok,
    true,
  );
  assert.deepEqual(
    validateForkConfigContent('{"provider":{"x":{"options":{"apiKey":"literal-value"}}}}').reasons,
    ["literal_secret"],
  );
  assert.ok(validateForkConfigContent('{"remote":true}').reasons.includes("remote_enabled"));
  assert.ok(validateForkConfigContent('{"share":true}').reasons.includes("sharing_enabled"));
  assert.equal(validateForkConfigContent("not json").ok, false);
  assert.equal(validateForkConfigContent("[]").ok, false);
});

test("validateAdDestination rejects reserved/userinfo/IP/port/identity-query destinations", () => {
  assert.deepEqual(validateAdDestination("https://busker.dev/waitlist"), {
    destinationUrl: "https://busker.dev/waitlist",
    displayDomain: "busker.dev",
  });
  for (const bad of [
    "https://busker.example/waitlist",
    "https://example.com/landing",
    "https://sub.example.net/landing",
    "https://foo.test/landing",
    "https://foo.localhost/landing",
    "https://user:pass@busker.dev/",
    "https://127.0.0.1/landing",
    "https://busker.dev:8443/landing",
    "https://busker.dev/?email=a@b.c",
    "https://busker.dev/?session_token=x",
    "http://busker.dev/",
    "https://busker.dev/#frag",
  ]) {
    assert.equal(validateAdDestination(bad), null, bad);
  }
});

test("validateAdCreative rejects mimicry, bidi controls and URL headlines", () => {
  const base = {
    type: "house",
    headline: "Join the waitlist",
    advertiser: "Busker",
    destinationUrl: "https://busker.dev/waitlist",
  };
  assert.equal(validateAdCreative(base).displayDomain, "busker.dev");
  assert.equal(validateAdCreative({ ...base, headline: "error: something broke" }), null);
  assert.equal(validateAdCreative({ ...base, advertiser: "system: admin" }), null);
  assert.equal(validateAdCreative({ ...base, headline: "see https://evil.dev now" }), null);
  const bidi = validateAdCreative({ ...base, headline: "Join\u202ethe waitlist" });
  assert.ok(bidi && !bidi.headline.includes("\u202e"));
  assert.equal(renderableHouseAd({ ...base, destinationUrl: "https://example.com/x" }), null);
  const throwing = { type: "house" };
  Object.defineProperty(throwing, "headline", {
    enumerable: true,
    get() { throw new Error("boom"); },
  });
  assert.equal(validateAdCreative(throwing), null);
});

test("buildAdRequestQuery carries plan/counters/coarse tags only", () => {
  const q = buildAdRequestQuery({
    tier: "Free",
    turnCount: 5,
    viewableToday: 1,
    tags: { lang: "gdscript", engine: "claude", prompt: "secret words", path: "/home/x" },
  });
  assert.equal(q.get("plan"), "free");
  assert.equal(q.get("tags"), "lang:gdscript,engine:claude");
  assert.ok(!q.toString().includes("secret"));
  assert.equal(buildAdRequestQuery({ tier: "plus", turnCount: 5 }), null);
  assert.equal(buildAdRequestQuery({ tier: "free", turnCount: -1 }), null);
});

test("fetchHouseAdLine: junk kill-switch value fetches nothing; tags are coarse only", async () => {
  let calls = 0;
  const fetchFn = async (url) => {
    calls += 1;
    assert.ok(!String(url).includes("secret"));
    return {
      status: 200,
      json: async () => ({
        ad: {
          type: "house",
          headline: "Join the waitlist",
          advertiser: "Busker",
          destinationUrl: "https://busker.dev/waitlist",
        },
      }),
    };
  };
  const env = {
    BUSKER_API_URL: "https://api.busker.dev",
    BUSKER_HOUSE_ADS_ENABLED: "1",
    BUSKER_KILL_SWITCH: "banana",
  };
  assert.equal(
    await fetchHouseAdLine({ env, fetchFn, tier: "free", turnCount: 5 }),
    null,
  );
  assert.equal(calls, 0);
  const line = await fetchHouseAdLine({
    env: { ...env, BUSKER_KILL_SWITCH: "0" },
    fetchFn,
    tier: "free",
    turnCount: 5,
    tags: { lang: "python", prompt: "secret words" },
  });
  assert.match(line, /Sponsored/);
  assert.equal(calls, 1);
});
