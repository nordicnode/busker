import { test } from "node:test";
import assert from "node:assert/strict";
import { PROMO_BADGE, createBadgeAck } from "../src/busker/badge-ack.mjs";
import { promoOfferDecision } from "../src/busker/promo-gate.mjs";
import { scanClaimsSurface } from "../src/busker/claims-surface.mjs";

const route = { provider: "acme", model: "acme/model:free", kind: "promo", logsOrTrains: true };
const ack = createBadgeAck(route, { at: 1 });
const offer = {
  provider: "acme", model: "acme/model:free", costCents: 0,
  badge: PROMO_BADGE, termsReviewed: true, requiresCard: false,
  autoRenews: false, overageBilling: false, expires: "2027-01-01",
  allowlist: ["acme/model:free"],
};
const now = "2026-12-23";

test("valid promo with ack allowed, $0, badge pinned", () => {
  const d = promoOfferDecision(offer, { ack, now });
  assert.equal(d.allowed, true);
  assert.equal(d.costCents, 0);
  assert.equal(d.badge, PROMO_BADGE);
});
test("no ack / revoked denies", () => {
  assert.equal(promoOfferDecision(offer, { now }).allowed, false);
  assert.equal(promoOfferDecision(offer, { ack, revoked: true, now }).reason, "ack_revoked");
});
test("non-zero, card, renew, overage, unreviewed deny", () => {
  for (const patch of [{ costCents: 1 }, { costCents: "0" },
    { requiresCard: true }, { autoRenews: true },
    { overageBilling: true }, { termsReviewed: false }]) {
    assert.equal(promoOfferDecision({ ...offer, ...patch }, { ack, now }).allowed, false);
  }
});
test("allowlist empty/missing model/non-promo model deny", () => {
  assert.equal(promoOfferDecision({ ...offer, allowlist: [] }, { ack, now }).reason, "not_allowlisted");
  assert.equal(promoOfferDecision({ ...offer, model: "acme/model" }, { ack, now }).reason, "model_not_promo");
});
test("badge spoof and expired/unknown expiry deny", () => {
  assert.equal(promoOfferDecision({ ...offer, badge: "free!" }, { ack, now }).reason, "badge_mismatch");
  assert.equal(promoOfferDecision({ ...offer, expires: "2026-01-01" }, { ack, now }).reason, "promo_expired");
  assert.equal(promoOfferDecision({ ...offer, expires: "soon" }, { ack, now }).reason, "expiry_unknown");
});
test("junk and throwing getters fail closed", () => {
  assert.equal(promoOfferDecision(null, { ack, now }).allowed, false);
  const evil = { ...offer };
  Object.defineProperty(evil, "costCents", { get() { throw new Error("x"); } });
  assert.equal(promoOfferDecision(evil, { ack, now }).allowed, false);
});

const register = { claims: [
  { id: "c1", text: "ads stay outside model output", status: "approved", evidence: "plan", expires: "2027-01-01" },
  { id: "c2", text: "saves money", status: "pending", evidence: "", expires: "2027-01-01" },
]};

test("clean copy with approved claim passes", () => {
  assert.equal(scanClaimsSurface("Busker: ads stay outside model output.", register, now).ok, true);
});
test("banned and absolute claims fail, incl open source pre-licence", () => {
  assert.equal(scanClaimsSurface("Guaranteed results", register, now).ok, false);
  assert.equal(scanClaimsSurface("An open source CLI", register, now).ok, false);
  assert.equal(scanClaimsSurface("It never logs anything", register, now).ok, false);
});
test("pending/expired/evidence-free registered claim use fails", () => {
  assert.equal(scanClaimsSurface("It saves money", register, now).ok, false);
  const expired = { claims: [{ ...register.claims[0], expires: "2026-01-01" }] };
  assert.equal(scanClaimsSurface("ads stay outside model output", expired, now).ok, false);
});
test("junk inputs fail closed", () => {
  assert.equal(scanClaimsSurface(null, register, now).ok, false);
  assert.equal(scanClaimsSurface("hi", null, now).ok, false);
  assert.equal(scanClaimsSurface("hi", register, "junk").ok, false);
});
