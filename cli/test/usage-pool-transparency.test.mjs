import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/cli.mjs";
import {
  fetchTransparency,
  formatUsage,
} from "../src/busker/overlay.mjs";

const TOKEN = "test-session-token-never-print";
const ENV = { BUSKER_API_URL: "https://api.busker.test", BUSKER_SESSION_TOKEN: TOKEN };
const USAGE = {
  day: "2026-12-24",
  daily_paid_pool_usd_micros: 5_000_000,
  yesterday_revenue_usd_micros: 10_000_000,
  paid_providers: ["deepseek-direct"],
  active_free_users: 100,
  your_share_usd_micros: 50_000,
  tier: "free",
};
const TRANSPARENCY = {
  day: "2026-12-24",
  yesterday: "2026-12-23",
  daily_paid_pool_usd_micros: 5_000_000,
  yesterday_revenue_usd_micros: 10_000_000,
  inference_spend_usd_micros: 4_000_000,
  net_usd_micros: 5_666_666,
  pool_spent_today_usd_micros: 1_000_000,
  pool_remaining_usd_micros: 4_000_000,
  pool_overspend_usd_micros: 0,
  pool_utilisation_bps: 2_000,
  cache_metrics: { totals: { cacheHitRateBps: 9_500 } },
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

test("fetchTransparency sends no session token to the public surface", async () => {
  const seen = [];
  const { body, error } = await fetchTransparency({
    env: ENV,
    fetchFn: mockFetch([["/v1/transparency", TRANSPARENCY]], seen),
  });
  assert.equal(error, undefined);
  assert.equal(body.pool_remaining_usd_micros, 4_000_000);
  assert.equal(seen[0].url, "https://api.busker.test/v1/transparency");
  assert.equal(seen[0].headers.authorization, undefined);
});

test("formatUsage renders reconciled pool transparency", () => {
  const text = formatUsage(USAGE, TRANSPARENCY);
  assert.match(text, /Pool spent today: \$1\.00 of \$5\.00 \(20\.0% used, \$4\.00 remaining\)/);
  assert.match(text, /Yesterday: revenue \$10\.00, inference spend \$4\.00, net \$5\.67/);
  assert.match(text, /Yesterday cache hit rate: 95\.0%/);
  // Legacy callers without transparency keep the old rendering.
  assert.ok(!formatUsage(USAGE).includes("Pool spent today"));
});

test("formatUsage refuses mismatched or junk transparency figures", () => {
  for (const bad of [
    { unavailable: true },
    { ...TRANSPARENCY, day: "2026-12-23" },
    { ...TRANSPARENCY, daily_paid_pool_usd_micros: 9_000_000 },
    { ...TRANSPARENCY, pool_remaining_usd_micros: 4_999_999 },
    { ...TRANSPARENCY, pool_utilisation_bps: 9_999 },
    { ...TRANSPARENCY, pool_spent_today_usd_micros: "1000000" },
    { ...TRANSPARENCY, pool_spent_today_usd_micros: -1 },
    "junk",
  ]) {
    const text = formatUsage(USAGE, bad);
    assert.match(text, /Pool transparency: unknown/);
    assert.ok(!text.includes("Pool spent today"));
  }
});

test("$0 pool transparency renders n/a utilisation, overspend named", () => {
  const text = formatUsage(
    { ...USAGE, daily_paid_pool_usd_micros: 0 },
    {
      ...TRANSPARENCY,
      daily_paid_pool_usd_micros: 0,
      pool_spent_today_usd_micros: 250_000,
      pool_remaining_usd_micros: 0,
      pool_overspend_usd_micros: 250_000,
      pool_utilisation_bps: null,
    },
  );
  assert.match(text, /n\/a \(\$0 pool\)/);
  assert.match(text, /\$0\.25 over pool/);
});

test("busker usage e2e: usage + transparency wired, failure non-fatal", async () => {
  const seen = [];
  const lines = [];
  const code = await run(["usage"], {
    env: ENV,
    out: (s) => lines.push(s),
    err: () => {},
    fetchFn: mockFetch(
      [["/v1/usage", USAGE], ["/v1/transparency", TRANSPARENCY]],
      seen,
    ),
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Pool spent today: \$1\.00/);
  assert.ok(!lines.join("\n").includes(TOKEN));
  const transparencyCall = seen.find((c) => c.url.includes("/v1/transparency"));
  assert.equal(transparencyCall.headers.authorization, undefined);

  // Transparency down: usage still answers, aggregates unknown.
  const lines2 = [];
  const code2 = await run(["usage"], {
    env: ENV,
    out: (s) => lines2.push(s),
    err: () => {},
    fetchFn: mockFetch([["/v1/usage", USAGE]]),
  });
  assert.equal(code2, 0);
  assert.match(lines2.join("\n"), /Tier: free/);
  assert.match(lines2.join("\n"), /Pool transparency: unknown/);
});
