import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/cli.mjs";
import {
  fetchHouseAdLine,
  fetchUsage,
  formatUsage,
  houseAdEligibility,
  renderHouseAd,
  resolveApiBase,
  resolveSessionToken,
} from "../src/busker/overlay.mjs";

const TOKEN = "test-session-token-never-print";
const ENV = { BUSKER_API_URL: "https://api.busker.test", BUSKER_SESSION_TOKEN: TOKEN };
const USAGE = {
  day: "2026-12-23",
  daily_paid_pool_usd_micros: 0,
  yesterday_revenue_usd_micros: 0,
  paid_providers: [],
  active_free_users: null,
  your_share_usd_micros: null,
  tier: "free",
};
const AD = {
  type: "house",
  label: "[Ad]",
  id: "sponsor",
  advertiser: "Busker",
  headline: "Sponsor Busker",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/sponsor",
  impressionId: null,
};

function mockFetch(routes, seen = []) {
  return async (url, opts = {}) => {
    seen.push({ url: String(url), headers: opts.headers ?? {} });
    for (const [match, body, status = 200] of routes) {
      if (String(url).includes(match)) {
        return { status, json: async () => body };
      }
    }
    return { status: 404, json: async () => ({}) };
  };
}

test("token resolves from env, then token file; never from output", () => {
  assert.equal(resolveSessionToken(ENV), TOKEN);
  assert.equal(
    resolveSessionToken({ BUSKER_SESSION_TOKEN_FILE: "/x/token" }, () => ` ${TOKEN}\n`),
    TOKEN,
  );
  assert.equal(resolveSessionToken({ BUSKER_SESSION_TOKEN_FILE: "/x" }, () => { throw new Error("no"); }), null);
  assert.equal(resolveSessionToken({}), null);
});

test("api base: https or loopback only, unset fails closed", () => {
  assert.equal(resolveApiBase(ENV), "https://api.busker.test");
  assert.equal(resolveApiBase({ BUSKER_API_URL: "http://127.0.0.1:8787/" }), "http://127.0.0.1:8787");
  assert.equal(resolveApiBase({ BUSKER_API_URL: "http://evil.test" }), null);
  assert.equal(resolveApiBase({}), null);
});

test("fetchUsage sends JWT header to /v1/usage, token absent from result", async () => {
  const seen = [];
  const { body, error } = await fetchUsage({ env: ENV, fetchFn: mockFetch([["/v1/usage", USAGE]], seen) });
  assert.equal(error, undefined);
  assert.equal(body.tier, "free");
  assert.equal(seen[0].url, "https://api.busker.test/v1/usage");
  assert.equal(seen[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.ok(!JSON.stringify(body).includes(TOKEN));
});

test("fetchUsage errors never echo the token or backend body", async () => {
  const denied = await fetchUsage({
    env: ENV,
    fetchFn: mockFetch([["/v1/usage", { error: TOKEN }, 401]]),
  });
  assert.match(denied.error, /Not signed in/);
  assert.ok(!denied.error.includes(TOKEN));
  const unset = await fetchUsage({ env: {}, fetchFn: mockFetch([]) });
  assert.match(unset.error, /BUSKER_API_URL/);
  const down = await fetchUsage({ env: ENV, fetchFn: async () => { throw new Error(TOKEN); } });
  assert.ok(!down.error.includes(TOKEN));
});

test("formatUsage: tier/pool/share, null share stays unknown, $0 pool honest", () => {
  const text = formatUsage(USAGE);
  assert.match(text, /Tier: free/);
  assert.match(text, /Daily paid pool: \$0\.00/);
  assert.match(text, /Your share \/ daily cap: unknown/);
  assert.match(text, /Paid providers: none/);
  const paid = formatUsage({ ...USAGE, daily_paid_pool_usd_micros: 550_000, your_share_usd_micros: 55_000, active_free_users: 100, paid_providers: ["deepseek"] });
  assert.match(paid, /Your share \/ daily cap: \$0\.0550|\$0\.06/);
  assert.match(paid, /Active free users \(server count\): 100/);
  assert.match(formatUsage({}), /Tier: unknown \(not signed in\)/);
});

test("house ad eligibility: disabled default, kill switch, tier, first 3, cap 6", () => {
  const base = { enabled: true, tier: "free", turnCount: 4, viewableToday: 0 };
  assert.equal(houseAdEligibility(base).eligible, true);
  assert.equal(houseAdEligibility({ ...base, tier: "guest" }).eligible, true);
  assert.equal(houseAdEligibility({ ...base, enabled: false }).reason, "ads_disabled");
  assert.equal(houseAdEligibility({ tier: "free", turnCount: 9 }).reason, "ads_disabled");
  assert.equal(houseAdEligibility({ ...base, killSwitch: true }).reason, "kill_switch");
  assert.equal(houseAdEligibility({ ...base, tier: "plus" }).reason, "plan_not_free_or_guest");
  assert.equal(houseAdEligibility({ ...base, tier: "byok" }).reason, "plan_not_free_or_guest");
  assert.equal(houseAdEligibility({ ...base, turnCount: 3 }).reason, "first_turns_suppressed");
  assert.equal(houseAdEligibility({ ...base, viewableToday: 5 }).eligible, true);
  assert.equal(houseAdEligibility({ ...base, viewableToday: 6 }).reason, "daily_cap_reached");
});

test("renderHouseAd: Sponsored label + OSC8 link; placeholder/.example serves nothing", () => {
  const line = renderHouseAd(AD);
  assert.match(line, /^\[Ad\] Sponsored — Busker: /);
  assert.ok(line.includes("\x1b]8;;https://busker.dev/sponsor\x1b\\Sponsor Busker\x1b]8;;\x1b\\"));
  assert.match(renderHouseAd(AD, { link: false }), /\(busker\.dev\)$/);
  assert.equal(renderHouseAd({ ...AD, destinationUrl: "https://busker.example/sponsor" }), null);
  assert.equal(renderHouseAd({ ...AD, destinationUrl: "http://busker.dev/sponsor" }), null);
  assert.equal(renderHouseAd({ ...AD, type: "network" }), null);
  assert.equal(renderHouseAd(null), null);
  const dirty = renderHouseAd({ ...AD, headline: "Hi\x1b[31m there\x07" });
  assert.ok(!dirty.includes("\x1b[31m") && !dirty.includes("\x07"));
});

test("fetchHouseAdLine: no fetch while disabled/killed; backend kill/placeholder yield null", async () => {
  const seen = [];
  const fetchFn = mockFetch([["/v1/ads/next", { ad: AD }]], seen);
  const args = { fetchFn, tier: "free", turnCount: 4, viewableToday: 0 };
  assert.equal(await fetchHouseAdLine({ env: ENV, ...args }), null);
  assert.equal(await fetchHouseAdLine({ env: { ...ENV, BUSKER_HOUSE_ADS_ENABLED: "1", BUSKER_KILL_SWITCH: "1" }, ...args }), null);
  assert.equal(seen.length, 0, "disabled/killed must not fetch");

  const line = await fetchHouseAdLine({ env: { ...ENV, BUSKER_HOUSE_ADS_ENABLED: "1" }, ...args });
  assert.match(line, /Sponsored/);
  assert.match(seen[0].url, /plan=free&turn_count=4&viewable_today_house_total=0/);
  assert.ok(!/prompt|code|path/.test(seen[0].url));

  const killed = mockFetch([["/v1/ads/next", { ad: null, reason: "kill_switch" }]]);
  assert.equal(await fetchHouseAdLine({ env: { ...ENV, BUSKER_HOUSE_ADS_ENABLED: "1" }, ...args, fetchFn: killed }), null);
  const placeholder = mockFetch([["/v1/ads/next", { ad: { ...AD, destinationUrl: "https://busker.example/x" } }]]);
  assert.equal(await fetchHouseAdLine({ env: { ...ENV, BUSKER_HOUSE_ADS_ENABLED: "1" }, ...args, fetchFn: placeholder }), null);
});

test("busker usage command: mock backend, ad on stderr only, token never printed", async () => {
  const lines = [];
  const errs = [];
  const fetchFn = mockFetch([["/v1/usage", USAGE], ["/v1/ads/next", { ad: AD }]]);
  const code = await run(["usage", "--turns", "4"], {
    env: { ...ENV, BUSKER_HOUSE_ADS_ENABLED: "1" },
    out: (s) => lines.push(s),
    err: (s) => errs.push(s),
    fetchFn,
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Tier: free/);
  assert.ok(!lines.join("\n").includes("Sponsored"), "ad stays out of stdout/model output");
  assert.match(errs.join("\n"), /\[Ad\] Sponsored/);
  assert.ok(!(lines.join("\n") + errs.join("\n")).includes(TOKEN));

  // Disabled default: usage still works, no ad line.
  const lines2 = [];
  const errs2 = [];
  const code2 = await run(["usage", "--turns", "4"], {
    env: ENV,
    out: (s) => lines2.push(s),
    err: (s) => errs2.push(s),
    fetchFn: mockFetch([["/v1/usage", USAGE]]),
  });
  assert.equal(code2, 0);
  assert.equal(errs2.length, 0);
});
