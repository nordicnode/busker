// Privacy audit (house-only launch): no code, prompts, paths,
// repos/remotes, or identity may be collected, stored, logged, or
// echoed by any CLI ads surface. Hostile inputs (markers +
// throwing getters) are driven through each public surface.
//
// Source: nordicnode009@gmail.com Space `busker-house-ad-package`
// Space132 (132 files, CLI603/backend557 claimed), cli/test/
// privacy-audit.test.mjs 21,528 B sha256 23cddfd7… Adapted on
// landing (HAL) to the modules that exist on main (context-tags,
// observability, suppression, kill-switch, overlay, rate-limit,
// abuse): Space-only modules (ads/ad-command/aggregate/approval/
// impression/rotation-store) are not on main, so their sections
// are dropped; the source scan is scoped to the ads modules
// because legal/fork modules legitimately use fs/env/process.
// Fixes landed with this audit: guardLaunchContext,
// killSwitchNextAd, killSwitchRenderSlot, and slot update() were
// rest-spreading unknown host fields (reading + echoing/storing
// them); all are allowlist-only now. Serving disabled,
// placeholders serve nothing, revenue/pool 0, destinations/
// approver still Mikey decisions.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  extractContextTags, COARSE_TAG_KEYS,
} from "../src/busker/context-tags.mjs";
import {
  sanitizeAdsEvent, createAdsObserver,
} from "../src/busker/observability.mjs";
import {
  guardLaunchContext, guardedNextAd, guardedRenderSlot,
} from "../src/busker/suppression.mjs";
import {
  killSwitchNextAd, killSwitchRenderSlot, createKillSwitchSlot,
} from "../src/busker/kill-switch.mjs";
import {
  houseAdEligibility, renderableHouseAd, renderHouseAd,
} from "../src/busker/overlay.mjs";
import { createAdsRateLimiter } from "../src/busker/rate-limit.mjs";
import { createAdsAbuseGuard } from "../src/busker/abuse.mjs";

const MARKER = "PRIVACY_MARKER_9f3";
const FORBIDDEN_KEYS = [
  "prompt", "prompts", "code", "sourceCode", "path", "filePath",
  "filepath", "cwd", "repo", "repository", "remote", "identity",
  "email", "userId", "user_id", "accountId", "account_id", "ip",
  "ipAddress", "userAgent", "user_agent", "deviceId", "sessionId",
  "cookie", "authorization", "password", "installDayHash",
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
  return obj;
};
const noMarker = (value, label) =>
  assert.ok(!JSON.stringify(value)?.includes(MARKER),
    `${label} must not echo marker`);

const placeholder = {
  id: "waitlist", type: "house",
  headline: "Busker is free thanks to sponsors — join the waitlist",
  displayDomain: "busker.example",
  destinationUrl: "https://busker.example/waitlist",
  advertiser: "Busker", approved: false, placeholder: true,
};

describe("source audit: CLI ads modules", () => {
  const FILES = ["context-tags.mjs", "observability.mjs",
    "suppression.mjs", "kill-switch.mjs", "rate-limit.mjs",
    "abuse.mjs"];
  test("no network/env/storage/subprocess surface in pure ads modules", () => {
    for (const f of FILES) {
      const code = readFileSync(
        new URL(`../src/busker/${f}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const bad of ["fetch(", "XMLHttpRequest", "WebSocket",
        "sendBeacon", "process.env", "localStorage", "sessionStorage",
        "indexedDB", "document.", "navigator.", "child_process"])
        assert.ok(!code.includes(bad), `${f}: no ${bad}`);
      assert.ok(!/,\s*\.\.\.(rest|opts)\s*\}\s*=/.test(code),
        `${f}: no untrusted rest-spread`);
    }
  });
});

describe("coarse tags: the only context that may leave the CLI", () => {
  test("exactly lang/engine/task/country, closed vocabularies", () => {
    assert.deepEqual([...COARSE_TAG_KEYS],
      ["lang", "engine", "task", "country"]);
    const tags = extractContextTags(marked({
      language: " TS ", modelFamily: "Anthropic",
      taskCategory: "debug", countryCode: "gb",
    }));
    assert.deepEqual(tags,
      { lang: "typescript", engine: "claude", task: "debugging",
        country: "GB" });
    noMarker(tags, "tags");
    assert.deepEqual(extractContextTags(hostile({ task: "coding" })),
      { task: "coding" });
  });

  test("free text, paths, and remotes extract to nothing", () => {
    for (const signals of [
      { task: "fix the parser in src/auth.ts" },
      { engine: "/home/user/repo/model" },
      { engine: "git@github.com:org/repo" },
      { lang: "../../etc/passwd" },
    ]) {
      const tags = extractContextTags(signals);
      assert.ok(!JSON.stringify(tags).includes("/"), JSON.stringify(tags));
      noMarker(tags, "tags");
    }
  });
});

describe("hostile inputs never read, never echoed, never stored", () => {
  test("guardLaunchContext forwards allowlisted fields only", () => {
    const ctx = guardLaunchContext(marked({
      creatives: [placeholder], paidCandidates: [],
      hasEligiblePaid: true, plan: "free", turnCount: 9,
    }));
    assert.equal(ctx.plan, "free");
    assert.equal(ctx.hasEligiblePaid, false);
    for (const k of FORBIDDEN_KEYS) assert.ok(!(k in ctx), k);
    noMarker(ctx, "launch context");
    assert.ok(guardLaunchContext(hostile({
      creatives: [placeholder], plan: "guest" })));
  });

  test("guarded decision/render: placeholder serves and renders nothing", () => {
    const decision = guardedNextAd(marked({
      creatives: [placeholder], link: true }));
    assert.equal(decision.creativeId, null);
    assert.equal(decision.row, null);
    noMarker(decision, "decision");
    assert.equal(guardedRenderSlot(placeholder, marked({})), null);
    assert.ok(guardedNextAd(hostile({ creatives: [placeholder] })));
  });

  test("kill-switch wrappers forward allowlisted fields only", () => {
    const decision = killSwitchNextAd(marked({
      creatives: [placeholder], link: true, paused: true }));
    assert.equal(decision.creativeId, null);
    assert.equal(decision.row, null);
    noMarker(decision, "kill decision");
    assert.ok(killSwitchNextAd(hostile({ creatives: [placeholder] })));
    assert.equal(
      killSwitchRenderSlot(placeholder, marked({ link: true })), null);
    assert.equal(
      killSwitchRenderSlot(placeholder, hostile({ link: true })), null);
  });

  test("slot update stores allowlisted session facts only", () => {
    const slot = createKillSwitchSlot({
      enabled: true, tier: "free", turnCount: 4, viewableToday: 0,
      creatives: [placeholder],
    });
    slot.update(marked({ turnCount: 5, paused: true,
      killSwitch: true }));
    const rendered = slot.render();
    assert.equal(rendered.row, null); // placeholder never renders
    assert.equal(rendered.creativeId, null);
    noMarker(rendered, "slot render");
    slot.update(hostile({ turnCount: 6 }));
    assert.equal(slot.render().row, null);
  });

  test("observability events are allowlist-only", () => {
    const event = sanitizeAdsEvent(marked({
      type: "decision", outcome: "placeholder",
      reason: "no_approved_creative", plan: "free", servable: 0,
      tags: marked({ lang: "en", task: "debug" }),
    }));
    noMarker(event, "ads event");
    const observer = createAdsObserver({});
    observer.record?.(marked({
      type: "decision", outcome: "placeholder", servable: 0 }));
    noMarker(observer.snapshot?.() ?? observer.events ?? [],
      "observer state");
    assert.ok(sanitizeAdsEvent(hostile({
      type: "decision", outcome: "placeholder" })));
  });

  test("overlay eligibility/render never echo host fields", () => {
    const elig = houseAdEligibility(marked({
      enabled: true, tier: "free", turnCount: 9, viewableToday: 0 }));
    noMarker(elig, "eligibility");
    assert.equal(renderableHouseAd(placeholder), null);
    assert.equal(renderHouseAd(placeholder, marked({ link: true })), null);
  });
});

describe("pseudonymous buckets stay digested", () => {
  test("rate-limit and abuse verdicts/snapshots carry no raw bucket", () => {
    const limiter = createAdsRateLimiter();
    const verdict = limiter.check?.({
      bucketKey: MARKER, surface: "next", nowMs: 1_000_000 })
      ?? limiter.acquire?.({ bucketKey: MARKER, surface: "next",
        nowMs: 1_000_000 });
    noMarker(verdict ?? {}, "rate verdict");
    noMarker(limiter.snapshot?.() ?? {}, "rate snapshot");

    const guard = createAdsAbuseGuard();
    const assessed = guard.check(marked({
      bucketKey: MARKER, type: "served", impressionId: "imp-1",
      creativeId: "waitlist", nowMs: 1_000_000,
    }));
    noMarker(assessed, "abuse verdict");
    noMarker(guard.snapshot?.() ?? {}, "abuse snapshot");
  });
});
