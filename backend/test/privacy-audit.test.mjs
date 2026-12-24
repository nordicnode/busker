// Privacy audit (house-only launch): no code, prompts, paths,
// repos/remotes, or identity may be collected, stored, logged, or
// echoed by any backend ads surface. Cross-surface audit: scans
// every ads source file and ads migration, then drives hostile
// inputs (markers + throwing getters) through each public surface.
//
// Source: nordicnode009@gmail.com Space `busker-house-ad-package`
// Space132 (132 files, CLI603/backend557 claimed), backend/test/
// privacy-audit.test.mjs 17,530 B sha256 652876dc… Adapted on
// landing (HAL): receipt.mjs / approval.mjs / retention.mjs are
// not on main yet (retention is PR #102), so those sections are
// dropped; migration audit is scoped to the ads migrations
// (auth/entitlement tables legitimately carry user_id); the
// sponsor-config URL-password rejection read is a documented
// exception. Serving disabled, placeholders serve nothing,
// revenue/pool 0, destinations/approver still Mikey decisions.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { extractContextTags, TASK_TAGS } from "../src/ads/context-tags.mjs";
import {
  sanitizeCoarseTags, handleAdsNextRequest, COARSE_TAG_KEYS,
} from "../src/ads/next.mjs";
import {
  sanitizeImpressionEvent, handleAdsImpressionRequest,
  createImpressionEndpoint,
} from "../src/ads/impression.mjs";
import { adsUsage, handleAdsUsageRequest } from "../src/ads/usage.mjs";
import {
  buildAdsLogEvent, formatAdsLogEvent, createAdsMetrics,
  NEVER_LOG_FIELDS,
} from "../src/ads/observability.mjs";
import { createAdsRateLimiter } from "../src/ads/rate-limit.mjs";
import { createAdsAbuseGuard } from "../src/ads/abuse.mjs";
import { createLedger, PUBLIC_MONTH_FIELDS } from "../src/ads/ledger.mjs";
import { guardConfig } from "../src/ads/suppression.mjs";
import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";

const MARKER = "PRIVACY_MARKER_9f3";
const SRC_DIR = new URL("../src/ads/", import.meta.url);
const MIG_DIR = new URL("../migrations/", import.meta.url);
const srcFiles = readdirSync(SRC_DIR).filter((f) => f.endsWith(".mjs"));
const readSrc = (f) => readFileSync(new URL(f, SRC_DIR), "utf8");
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

const FORBIDDEN_KEYS = [
  "prompt", "prompts", "code", "sourceCode", "path", "filePath",
  "filepath", "cwd", "repo", "repository", "remote", "identity",
  "email", "userId", "user_id", "accountId", "account_id", "ip",
  "ipAddress", "userAgent", "user_agent", "deviceId", "sessionId",
  "cookie", "authorization", "password",
];

const hostile = (base = {}) => {
  const obj = { ...base };
  for (const k of FORBIDDEN_KEYS)
    Object.defineProperty(obj, k, {
      enumerable: true,
      get() { throw new Error(`read forbidden ${k}`); },
    });
  return obj;
};
const marked = (base = {}) => {
  const obj = { ...base };
  for (const k of FORBIDDEN_KEYS) obj[k] = `${MARKER}:${k}`;
  obj.installDayHash = MARKER;
  obj.install_day_hash = MARKER;
  return obj;
};
const noMarker = (value, label) =>
  assert.ok(!JSON.stringify(value)?.includes(MARKER),
    `${label} must not echo marker`);

describe("source audit: every backend ads module", () => {
  test("inventory is non-trivial and covers all surfaces", () => {
    assert.ok(srcFiles.length >= 20, `modules: ${srcFiles.length}`);
    for (const f of ["next.mjs", "impression.mjs", "usage.mjs",
      "observability.mjs", "context-tags.mjs",
      "rate-limit.mjs", "abuse.mjs", "ledger.mjs", "suppression.mjs"])
      assert.ok(srcFiles.includes(f), f);
  });

  test("no network, env, browser-storage, or subprocess surface", () => {
    for (const f of srcFiles) {
      const code = stripComments(readSrc(f));
      for (const bad of ["fetch(", "XMLHttpRequest", "WebSocket",
        "sendBeacon", "process.env", "localStorage", "sessionStorage",
        "indexedDB", "document.", "navigator.", "child_process",
        "execSync", "spawnSync", "Date.now", "Math.random"])
        assert.ok(!code.includes(bad), `${f}: no ${bad}`);
    }
  });

  test("imports are relative or node:crypto/fs/path/url only", () => {
    for (const f of srcFiles) {
      const code = stripComments(readSrc(f));
      for (const m of code.matchAll(/from\s+"([^"]+)"/g)) {
        const spec = m[1];
        assert.ok(spec.startsWith("./") ||
          ["node:crypto", "node:fs", "node:path", "node:url"]
            .includes(spec), `${f}: import ${spec}`);
      }
      assert.ok(!/\brequire\s*\(/.test(code), `${f}: no require`);
      assert.ok(!/\bimport\s*\(/.test(code), `${f}: no dynamic import`);
    }
  });

  test("no code reads prompt/repo/remote/identity-shaped properties", () => {
    // Documented exceptions: err.code (errno) in rotation-store,
    // report.path (route path string) in perf, and parsed.password
    // in sponsor-config (URL userinfo is read only to reject it).
    for (const f of srcFiles) {
      const code = stripComments(readSrc(f));
      for (const key of ["prompt", "repo", "remote", "identity",
        "email", "userId", "accountId", "ipAddress", "userAgent",
        "filePath", "cwd", "cookie", "sourceCode"])
        assert.ok(!new RegExp(`\\.${key}\\b`).test(code) &&
          !code.includes(`["${key}"]`) && !code.includes(`['${key}']`),
          `${f}: never reads .${key}`);
      for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\.password\b/g))
        assert.equal(m[1], "parsed", `${f}: .password only URL reject`);
      for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\.code\b/g))
        assert.equal(m[1], "err", `${f}: .code only as err.code`);
      for (const m of code.matchAll(/([A-Za-z_$][\w$]*)\.path\b/g))
        assert.equal(m[1], "report", `${f}: .path only as report.path`);
    }
  });

  test("no spread of untrusted input into outputs", () => {
    for (const f of srcFiles) {
      const code = stripComments(readSrc(f));
      assert.ok(!/\.\.\.(body|query|input|event)\b/.test(code),
        `${f}: no untrusted spread`);
    }
  });
});

describe("ads migration schema audit", () => {
  const ADS_MIGRATIONS = [
    "0005_house_ads.sql",
    "0012_house_ads_multi_isolate.sql",
    "0013_ads_rate_limit.sql",
    "0013_house_creative_reapproval.sql",
    "0014_ads_abuse.sql",
    "0015_house_per_ad_cap.sql",
  ];
  const sql = ADS_MIGRATIONS
    .map((f) => readFileSync(new URL(f, MIG_DIR), "utf8")).join("\n");

  test("no ads column stores code/prompt/path/repo/identity", () => {
    const columns = [...sql.matchAll(/^\s{2}([a-z_]+)\s+(TEXT|INTEGER|REAL|BLOB)\b/gm)]
      .map((m) => m[1]);
    assert.ok(columns.length >= 30, `columns: ${columns.length}`);
    for (const col of columns) {
      if (col === "user_action") continue;
      for (const bad of ["prompt", "code", "path", "repo", "remote",
        "email", "user", "account", "identity", "ip", "agent",
        "cwd", "cookie", "session", "device", "name"])
        assert.ok(!col.split("_").includes(bad),
          `column ${col} contains ${bad}`);
    }
  });

  test("only pseudonymous buckets: daily hash or sha256 digests", () => {
    assert.ok(sql.includes("install_day_hash"), "install_day_hash");
    assert.ok(sql.includes("bucket_digest"), "bucket_digest");
    assert.ok(/bucket_digest[\s\S]{0,200}length\(bucket_digest\) = 64/
      .test(sql), "bucket_digest length-pinned");
    assert.ok(!/install_day_hash[^,)]*DEFAULT/.test(sql),
      "no default identity bucket");
  });
});

describe("coarse tags: the only context that may accompany a decision", () => {
  test("exactly lang/engine/task/country, closed vocabularies", () => {
    assert.deepEqual([...COARSE_TAG_KEYS],
      ["lang", "engine", "task", "country"]);
    const tags = extractContextTags(marked({
      locale: "en-GB", engine: "claude-sonnet-4", task: "debug",
    }));
    assert.deepEqual(tags,
      { lang: "en", engine: "claude", task: "debug", country: "GB" });
    noMarker(tags, "tags");
    assert.ok(TASK_TAGS.includes(tags.task));
  });

  test("free text, paths, and remotes extract to nothing", () => {
    for (const signals of [
      { task: "fix the parser in src/auth.ts" },
      { engine: "/home/user/repo/model" },
      { engine: "git@github.com:org/repo" },
      { lang: "../../etc/passwd" },
      { country: "GBR" }, { country: "g1" },
    ]) {
      const tags = extractContextTags(signals);
      assert.deepEqual(Object.keys(tags).filter((k) =>
        JSON.stringify(tags[k]).includes("/")), []);
      noMarker(tags, "tags");
    }
    assert.deepEqual(extractContextTags(hostile({ task: "code" })),
      { task: "code" });
    assert.deepEqual(sanitizeCoarseTags(hostile({ lang: "en" })),
      { lang: "en" });
  });
});

describe("hostile inputs never read, never echoed", () => {
  test("next: query markers dropped, placeholder serves nothing", () => {
    const res = handleAdsNextRequest({
      query: marked({ plan: "free", turnCount: "9",
        viewableTodayHouseTotal: "0", lang: "en", task: "debug" }),
      enabled: true,
    });
    assert.equal(res.body.ad, null);
    assert.equal(res.body.reason, "no_approved_creative");
    assert.deepEqual(res.body.tags, { lang: "en", task: "debug" });
    noMarker(res, "next response");
    assert.ok(!JSON.stringify(res).includes("busker.example"),
      "no placeholder destination leak");
    const hostileRes = handleAdsNextRequest({
      query: hostile({ plan: "free", turnCount: "9",
        viewableTodayHouseTotal: "0" }),
      enabled: true,
    });
    assert.equal(hostileRes.body.ad, null);
  });

  test("impression: allowlist keys only, markers dropped", () => {
    const event = sanitizeImpressionEvent(marked({
      type: "viewable", impressionId: "imp-1", creativeId: "waitlist",
      localDate: "2026-12-23", installDayHash: "day-bucket-1",
      focusedContinuousMs: 1500, userAction: false,
    }));
    assert.deepEqual(Object.keys(event).sort(), [
      "creativeId", "focusedContinuousMs", "impressionId",
      "installDayHash", "localDate", "type", "userAction",
    ]);
    const endpoint = createImpressionEndpoint();
    const res = handleAdsImpressionRequest({
      enabled: true, endpoint,
      body: marked({
        type: "viewable", impressionId: "imp-1",
        creativeId: "waitlist", localDate: "2026-12-23",
        installDayHash: "day-bucket-1", focusedContinuousMs: 1500,
      }),
    });
    assert.equal(res.body.counted, true);
    noMarker(res, "impression response");
    assert.deepEqual(
      Object.keys(sanitizeImpressionEvent(hostile({ type: "served" }))),
      ["type"]);
  });

  test("usage: query ignored, no destination/headline/identity", () => {
    const res = handleAdsUsageRequest({
      query: marked({ enabled: "true", revenue: "999" }),
      enabled: true, plan: "free", turnCount: 9,
      localDate: "2026-12-23",
      counters: { served: 1, viewable: 1, clicked: 0 },
    });
    assert.equal(res.body.state, "placeholder");
    assert.equal(res.body.creatives.servable, 0);
    assert.equal(res.body.revenue.amount, 0);
    assert.equal(res.body.revenue.credit, 0);
    noMarker(res, "usage response");
    assert.ok(!JSON.stringify(res).includes("busker.example"));
    for (const c of PLACEHOLDER_HOUSE_CREATIVES)
      assert.ok(!JSON.stringify(res).includes(c.headline),
        "no headline in usage");
    // Missing turn count fails closed (Space153): junk/omitted
    // counts read ineligible, never placeholder/serving by omission.
    const hostileUsage = adsUsage(hostile({ enabled: true, plan: "free" }));
    assert.equal(hostileUsage.state, "ineligible");
    assert.equal(hostileUsage.reason, "invalid_turn_count");
  });

  test("observability: never-log fields unread and unlogged", () => {
    for (const f of ["prompt", "code", "path", "repo", "remote",
      "identity", "email", "installDayHash", "install_day_hash"])
      assert.ok(NEVER_LOG_FIELDS.includes(f), `NEVER_LOG_FIELDS ${f}`);
    const event = buildAdsLogEvent(marked({
      event: "ads_next_decision", surface: "next",
      outcome: "placeholder", reason: "no_approved_creative",
      plan: "free", servable: 0, latencyMs: 0.04,
      tags: marked({ lang: "en", task: "debug" }),
    }));
    assert.equal(event.servable, 0);
    assert.equal(event.revenue.amount, 0);
    noMarker(event, "log event");
    noMarker(formatAdsLogEvent(event), "log line");
    const metrics = createAdsMetrics();
    metrics.record(marked({ event: "ads_impression",
      outcome: "counted", creativeId: "waitlist", served: 1 }));
    noMarker(metrics.snapshot(), "metrics snapshot");
    assert.ok(buildAdsLogEvent(hostile({
      event: "ads_usage", outcome: "placeholder", servable: 0 })));
  });
});

describe("pseudonymous buckets stay digested", () => {
  test("rate-limit and abuse verdicts/snapshots carry no raw bucket", () => {
    const limiter = createAdsRateLimiter();
    const verdict = limiter.check({
      bucketKey: MARKER, surface: "next", nowMs: 1_000_000,
    });
    noMarker(verdict, "rate verdict");
    noMarker(limiter.snapshot(), "rate snapshot");

    const guard = createAdsAbuseGuard();
    const assessed = guard.check(marked({
      bucketKey: MARKER, type: "served", impressionId: "imp-1",
      creativeId: "waitlist", nowMs: 1_000_000,
    }));
    noMarker(assessed, "abuse verdict");
    noMarker(guard.snapshot(), "abuse snapshot");
  });
});

describe("ledger never collects user data", () => {
  test("ledger refuses never-collect fields and values", () => {
    const ledger = createLedger();
    for (const entry of [
      { kind: "house", month: "2026-12", amountMinor: 0, prompt: MARKER },
      { kind: "house", month: "2026-12", amountMinor: 0,
        note: `see /home/user/${MARKER}` },
      { kind: "house", month: "2026-12", amountMinor: 0,
        counterparty: `${MARKER}@example.com` },
    ]) {
      const result = ledger.append(entry);
      assert.equal(result.ok, false, JSON.stringify(entry));
      noMarker(result, "ledger refusal");
    }
    const summary = ledger.publicSummary("2026-12", {});
    assert.equal(summary.ok, false);
    for (const f of PUBLIC_MONTH_FIELDS)
      for (const bad of FORBIDDEN_KEYS)
        assert.notEqual(f.toLowerCase(), bad.toLowerCase());
  });
});

describe("config guard", () => {
  test("never-collect config fields dropped unread, never echoed", () => {
    const guarded = guardConfig(marked({ enabled: true,
      directEnabled: true, cpm: 5 }));
    assert.equal(guarded.config.enabled, true);
    assert.equal(guarded.config.directEnabled, false);
    assert.ok(!("cpm" in guarded.config));
    for (const k of FORBIDDEN_KEYS)
      assert.ok(!(k in guarded.config), k);
    noMarker(guarded, "guarded config");
    assert.ok(guardConfig(hostile({ enabled: true })).config.enabled);
  });
});

describe("placeholder launch state", () => {
  test("servable 0 and revenue 0 on every audited surface", () => {
    const usage = adsUsage({ enabled: true, plan: "free", turnCount: 9 });
    assert.equal(usage.creatives.servable, 0);
    assert.equal(usage.revenue.amount, 0);
    assert.equal(usage.revenue.billable, false);
    const log = buildAdsLogEvent({ event: "ads_usage",
      outcome: "placeholder", servable: 0 });
    assert.equal(log.revenue.amount, 0);
  });
});
