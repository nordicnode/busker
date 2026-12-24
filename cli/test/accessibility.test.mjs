// Accessibility / no-color contract (Space134 selective, adapted to
// main overlay surface; source nordicnode009@gmail.com Space134
// CLI635/backend575, cli/test/accessibility.test.mjs sha256
// 0fb8ada6... not verbatim). Serving disabled, placeholders serve
// nothing, destinations/approver Mikey's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { noColorRequested, renderHouseAd } from "../src/busker/overlay.mjs";

const AD = {
  type: "house", advertiser: "Busker", headline: "Sponsor Busker",
  destinationUrl: "https://busker.dev/sponsor",
};
const PLAIN = "[Ad] Sponsored — Busker: Sponsor Busker (busker.dev)";

test("NO_COLOR presence any value, CLICOLOR=0 only", () => {
  for (const v of ["", "0", "1", "false", 0, false, null])
    assert.equal(noColorRequested({ NO_COLOR: v }), true);
  assert.equal(noColorRequested(Object.create({ NO_COLOR: "1" })), true);
  assert.equal(noColorRequested({ CLICOLOR: "0" }), true);
  assert.equal(noColorRequested({ CLICOLOR: 0 }), true);
  for (const v of ["1", "", "false", undefined])
    assert.equal(noColorRequested({ CLICOLOR: v }), false);
  for (const env of [{}, null, undefined, "NO_COLOR", 42])
    assert.equal(noColorRequested(env), false);
  const hostile = {};
  Object.defineProperty(hostile, "CLICOLOR", { get() { throw new Error("x"); } });
  assert.equal(noColorRequested(hostile), true);
});

test("no-color forces plain over link; FORCE_COLOR cannot override", () => {
  assert.equal(renderHouseAd(AD, { env: { NO_COLOR: "" } }), PLAIN);
  assert.equal(renderHouseAd(AD, { env: { CLICOLOR: "0" } }), PLAIN);
  assert.equal(
    renderHouseAd(AD, { env: { NO_COLOR: "1", FORCE_COLOR: "3" } }), PLAIN);
  assert.ok(renderHouseAd(AD).includes("\x1b]8;;https://busker.dev/sponsor"));
  assert.ok(!/\x1b\[[0-9;]*m/.test(renderHouseAd(AD)));
  assert.ok(PLAIN.startsWith("[Ad] "));
});

test("bidi/format/C1 injection never reaches the terminal; ZWJ/RTL ok", () => {
  // Backend validateCreative rejects format-carrying creatives;
  // CLI strip-to-space (Space135 parity) is the second line, so a
  // rendered line must never carry the char itself.
  for (const ch of ["\u202E", "\u2066", "\u200B", "\uFEFF", "\u009B", "\u00AD"]) {
    const line = renderHouseAd({ ...AD, headline: `Hi${ch}there` });
    assert.ok(line === null || !line.includes(ch), ch.codePointAt(0).toString(16));
  }
  assert.notEqual(renderHouseAd({ ...AD, headline: "Join 👩‍💻 today" }), null);
  assert.equal(renderHouseAd({ ...AD, headline: "   " }), null);
  assert.equal(renderHouseAd({ ...AD, advertiser: "  " }), null);
  assert.equal(renderHouseAd({ ...AD, destinationUrl: "https://busker.example/s" }), null);
});
