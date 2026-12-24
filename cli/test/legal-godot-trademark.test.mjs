import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTrademarkUse, GODOT_DISCLAIMER } from "../src/busker/trademark-gate.mjs";

test("nominative compatibility copy with disclaimer passes", () => {
  const r = checkTrademarkUse({
    text: `Busker tunes its agent for Godot projects. ${GODOT_DISCLAIMER}`,
    surface: "readme", product_name: "Busker",
  });
  assert.equal(r.allowed, true);
  assert.equal(r.publish_authorized, false);
});

test("marketing Godot mention without disclaimer refused", () => {
  const r = checkTrademarkUse({ text: "Great for Godot games", surface: "website" });
  assert.equal(r.allowed, false);
  assert.ok(r.reasons.includes("godot_disclaimer_missing"));
});

test("internal surface needs no disclaimer", () => {
  const r = checkTrademarkUse({ text: "detect Godot project", surface: "code" });
  assert.equal(r.allowed, true);
});

test("endorsement claim refused without permission", () => {
  const r = checkTrademarkUse({
    text: `Official Godot coding tool. ${GODOT_DISCLAIMER}`, surface: "readme",
  });
  assert.equal(r.allowed, false);
  assert.ok(r.reasons.some((x) => x.startsWith("endorsement_claim")));
});

test("recorded written permission covers exact claim only", () => {
  const base = { text: `Endorsed by Godot. ${GODOT_DISCLAIMER}`, surface: "readme" };
  assert.equal(checkTrademarkUse({ ...base, permissions: [
    { mark: "godot", claim: "endorsement", written: true },
  ] }).allowed, true);
  assert.equal(checkTrademarkUse({ ...base, permissions: [
    { mark: "godot", claim: "logo", written: true },
  ] }).allowed, false);
  assert.equal(checkTrademarkUse({ ...base, permissions: [
    { mark: "godot", claim: "endorsement", written: "yes" },
  ] }).allowed, false);
  assert.equal(checkTrademarkUse({ ...base, permissions: [
    { mark: "godot", claim: "endorsement", written: true, revoked: true },
  ] }).allowed, false);
});

test("third-party mark in product name refused", () => {
  const r = checkTrademarkUse({ text: "hi", surface: "code", product_name: "GodotBusker" });
  assert.equal(r.allowed, false);
});

test("logo bundling refused by default, unknown logo refused", () => {
  assert.equal(checkTrademarkUse({ text: "hi", surface: "code", logos: ["godot"] }).allowed, false);
  assert.equal(checkTrademarkUse({ text: "hi", surface: "code", logos: ["acme"] }).allowed, false);
  assert.equal(checkTrademarkUse({ text: "hi", surface: "code", logos: ["godot"],
    permissions: [{ mark: "godot", claim: "logo", written: true }] }).allowed, true);
});

test("own registration claim refused", () => {
  assert.equal(checkTrademarkUse({ text: "Busker® is great", surface: "code" }).allowed, false);
  assert.equal(checkTrademarkUse({ text: "Busker, a registered trademark", surface: "code" }).allowed, false);
});

test("junk and throwing getters fail closed", () => {
  assert.equal(checkTrademarkUse(null).allowed, false);
  assert.equal(checkTrademarkUse({ text: 42 }).allowed, false);
  const evil = {};
  Object.defineProperty(evil, "text", { get() { throw new Error("x"); } });
  assert.equal(checkTrademarkUse(evil).allowed, false);
});
