// Tests for the `/ad` command (cli/src/busker/ad-command.mjs).
// Placeholder only, no network: opener is a recording stub.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PLACEHOLDER_HOUSE_CREATIVES } from "../src/ads/house.mjs";
import {
  AD_COMMAND, createAdCommand, createStubOpener, isAdCommand,
  parseAdCommand, resolveAdOpen, runAdCommand,
} from "../src/ads/ad-command.mjs";

const OK = {
  id: "plus", headline: "Headline a", displayDomain: "busker.example",
  destinationUrl: "https://busker.example/plus", advertiser: "Busker",
  status: "approved", approvedBy: "test", approvedAt: "2026-12-23T00:00:00Z",
  impressionId: "imp-1",
};

describe("/ad parse: exact command, no user destination", () => {
  test("exact /ad matches, trimmed", () => {
    assert.equal(AD_COMMAND, "/ad");
    assert.deepEqual(parseAdCommand("/ad"), { matched: true });
    assert.equal(isAdCommand("  /ad  "), true);
    assert.equal(isAdCommand("/ad --help"), true);
  });
  test("arguments, URLs and other commands never match/open", () => {
    assert.equal(parseAdCommand("/ad https://evil.example").error,
      "/ad takes no arguments");
    assert.equal(isAdCommand("/ads"), false);
    assert.equal(isAdCommand("ad"), false);
    assert.equal(isAdCommand(null), false);
  });
});

describe("/ad resolve: stored destination only, approved only", () => {
  test("approved stored creative resolves to its exact destination", () => {
    const r = resolveAdOpen(OK);
    assert.equal(r.ok, true);
    assert.equal(r.destinationUrl, "https://busker.example/plus");
    assert.equal(r.creativeId, "plus");
  });
  test("no stored creative refuses", () => {
    assert.deepEqual(resolveAdOpen(null).reasons, ["no_stored_creative"]);
  });
  test("all 4 placeholders refuse not_approved, no destination leak", () => {
    for (const c of PLACEHOLDER_HOUSE_CREATIVES) {
      const r = resolveAdOpen(c);
      assert.equal(r.ok, false);
      assert.ok(r.reasons.includes("not_approved"));
      assert.equal(r.destinationUrl, null);
    }
  });
  test("http, domain mismatch, expired refuse", () => {
    assert.ok(resolveAdOpen({ ...OK, destinationUrl: "http://busker.example/plus" })
      .reasons.includes("destination_not_https"));
    assert.ok(resolveAdOpen({ ...OK, destinationUrl: "https://evil.example/plus" })
      .reasons.includes("domain_mismatch"));
    assert.deepEqual(
      resolveAdOpen({ ...OK, expiresAt: 1000 }, { now: 1000 }).reasons,
      ["stored_creative_expired"]);
    assert.equal(resolveAdOpen({ ...OK, expiresAt: 1000 }, { now: 999 }).ok, true);
  });
});

describe("/ad invoke: stub opener, dedupe, click once", () => {
  test("opens stored destination once; repeat is deduped no-op", () => {
    const opener = createStubOpener();
    const clicks = [];
    const cmd = createAdCommand({
      open: opener.open, onClick: (e) => clicks.push(e) });
    cmd.remember(OK);
    const first = cmd.invoke("/ad");
    assert.equal(first.opened, true);
    assert.deepEqual(opener.calls, ["https://busker.example/plus"]);
    assert.deepEqual(clicks, [
      { type: "clicked", creativeId: "plus", impressionId: "imp-1" }]);
    const second = cmd.invoke("/ad");
    assert.equal(second.opened, false);
    assert.equal(second.duplicate, true);
    assert.equal(opener.calls.length, 1);
    assert.equal(clicks.length, 1);
  });
  test("remembering a new impression re-arms; clear refuses", () => {
    const opener = createStubOpener();
    const cmd = createAdCommand({ open: opener.open });
    cmd.remember(OK);
    cmd.invoke("/ad");
    cmd.remember({ ...OK, impressionId: "imp-2" });
    assert.equal(cmd.invoke("/ad").opened, true);
    assert.equal(opener.calls.length, 2);
    cmd.clear();
    assert.deepEqual(cmd.invoke("/ad").reasons, ["no_stored_creative"]);
  });
  test("placeholder stored: never opens, opener untouched", () => {
    const opener = createStubOpener();
    const cmd = createAdCommand({ open: opener.open });
    cmd.remember(PLACEHOLDER_HOUSE_CREATIVES[0]);
    const r = cmd.invoke("/ad");
    assert.equal(r.opened, false);
    assert.ok(r.reasons.includes("not_approved"));
    assert.deepEqual(opener.calls, []);
  });
  test("non-/ad input unhandled; /ad with URL handled-refused", () => {
    const opener = createStubOpener();
    const cmd = createAdCommand({ open: opener.open });
    cmd.remember(OK);
    assert.equal(cmd.invoke("hello").handled, false);
    assert.equal(cmd.invoke("/ad https://evil.example").opened, false);
    assert.deepEqual(opener.calls, []);
  });
});

describe("/ad runner surface", () => {
  const capture = () => {
    const out = [], err = [];
    return { out, err, stdout: (s) => out.push(s), stderr: (s) => err.push(s) };
  };
  test("approved stored: opens via stub, exact stdout, exit 0", () => {
    const io = capture();
    const opener = createStubOpener();
    assert.equal(runAdCommand([], { stored: OK, open: opener.open, ...io }), 0);
    assert.equal(io.out.join(""),
      "Opening [Ad] Busker: https://busker.example/plus\n");
    assert.deepEqual(opener.calls, ["https://busker.example/plus"]);
  });
  test("default placeholders: clean refusal, exit 0, nothing opened", () => {
    const io = capture();
    assert.equal(runAdCommand([], {
      stored: PLACEHOLDER_HOUSE_CREATIVES[0], ...io }), 0);
    assert.equal(io.out.join(""), "No ad to open (not_approved)\n");
  });
  test("URL argument is bad usage exit 2; help exit 0", () => {
    const io = capture();
    assert.equal(runAdCommand(["https://evil.example"], { stored: OK, ...io }), 2);
    assert.ok(io.err.join("").includes("takes no arguments"));
    const io2 = capture();
    assert.equal(runAdCommand(["--help"], io2), 0);
    assert.ok(io2.out.join("").startsWith("usage: /ad"));
  });
});
