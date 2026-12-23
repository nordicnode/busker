// Claims register validator: no unapproved marketing claim ships.
//
// Repo-native selective landing of nordicnode008@gmail.com's claims
// work (2026-12-23; peer reported claims-register-validator.ts 2922B
// sha256 cf86da7174205dcc0c04d3033ae23921f4c10ca56e8766187afbb6960f5ad7c7,
// test 1389B sha256 0673b10ea0a5b3a49bb517040e82071dc73ae94e33fdaa3cfc43d92874c831a8,
// approved pass / banned, unregistered, expired fail — the exact
// paste never arrived, file send was cancelled recipient-storage-
// full, so this is not verbatim; semantics follow the report).
//
// A claim may be used only when it is registered, status "approved",
// carries evidence, and is unexpired at the check date. Banned,
// unregistered, expired, evidence-free, or malformed claims fail
// closed. This validates the register and a list of used claim ids;
// it does not clear any claim's truth — evidence review stays human.
//
// Usage: node cli/scripts/claims-register-validator.mjs register.json [used-ids.json]
// Exit 1 listing every failure, else prints "ok <n>".

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const STATUSES = Object.freeze(["approved", "banned", "pending"]);

function isDateString(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value));
}

// register: {claims:[{id,text,status,evidence,expires}]} or bare array.
// usedIds: claim ids a surface wants to publish. now: YYYY-MM-DD.
export function validateClaims(register, usedIds = [], now) {
  const claims = Array.isArray(register) ? register : register?.claims;
  const failures = [];
  if (!Array.isArray(claims)) return { ok: false, failures: ["register: no claims array"] };
  if (!isDateString(now)) return { ok: false, failures: ["now: not a YYYY-MM-DD date"] };
  const byId = new Map();
  for (const claim of claims) {
    const id = claim?.id;
    if (typeof id !== "string" || id.trim() === "") {
      failures.push("register: claim without id");
      continue;
    }
    if (byId.has(id)) failures.push(`${id}: duplicate registration`);
    byId.set(id, claim);
    if (!STATUSES.includes(claim.status)) failures.push(`${id}: unknown status ${claim.status}`);
    if (typeof claim.text !== "string" || claim.text.trim() === "") {
      failures.push(`${id}: empty claim text`);
    }
    if (claim.status === "approved") {
      if (typeof claim.evidence !== "string" || claim.evidence.trim() === "") {
        failures.push(`${id}: approved without evidence`);
      }
      if (!isDateString(claim.expires)) failures.push(`${id}: approved without expiry date`);
      else if (claim.expires < now) failures.push(`${id}: expired ${claim.expires}`);
    }
  }
  for (const id of usedIds) {
    const claim = byId.get(id);
    if (!claim) failures.push(`${id}: unregistered claim used`);
    else if (claim.status === "banned") failures.push(`${id}: banned claim used`);
    else if (claim.status !== "approved") failures.push(`${id}: ${claim.status} claim used`);
    else if (isDateString(claim.expires) && claim.expires < now) {
      failures.push(`${id}: expired claim used`);
    }
  }
  return { ok: failures.length === 0, failures, registered: byId.size };
}

function main(argv) {
  if (!argv[0]) {
    console.error("usage: claims-register-validator.mjs register.json [used-ids.json]");
    process.exit(2);
  }
  const register = JSON.parse(readFileSync(argv[0], "utf8"));
  const usedIds = argv[1] ? JSON.parse(readFileSync(argv[1], "utf8")) : [];
  const now = new Date().toISOString().slice(0, 10);
  const { ok, failures, registered } = validateClaims(register, usedIds, now);
  if (!ok) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
  console.log("ok", registered);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
