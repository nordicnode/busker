// Pool reserve balance validator (zero-loss).
//
// Adapted from nordicnode008@gmail.com's paste (2026-12-23,
// sha256 cdf25aa143d0d4182126ebe4bf168debc5d8757f32339063efbf507f532728ee
// claimed; paste summary: bal += received - fees - reserve,
// negative exit 1, test 100-3-10=87). Repo-native version over
// integer micro-USD rows: balance must never go negative at any
// step (paid pool is funded only by revenue/credits already
// received; missing/garbled amounts fail closed). This validates
// a ledger export; it does not move money or set the pool.
//
// Usage: node cli/scripts/pool-reserve-validator.mjs <ledger.json>
// Ledger: {rows:[{receivedMicros, feesMicros, reserveMicros}]}
// or a bare array. Exit 1 on negative balance or bad row.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function validatePoolLedger(ledger) {
  const rows = Array.isArray(ledger) ? ledger : (ledger.rows ?? []);
  let balance = 0;
  const bad = [];
  rows.forEach((row, i) => {
    const { receivedMicros, feesMicros, reserveMicros } = row ?? {};
    for (const [k, v] of Object.entries({
      receivedMicros,
      feesMicros,
      reserveMicros,
    })) {
      if (!Number.isSafeInteger(v) || v < 0) bad.push(`row${i}:${k}`);
    }
    if (bad.length) return;
    balance += receivedMicros - feesMicros - reserveMicros;
    if (balance < 0) bad.push(`row${i}:negative:${balance}`);
  });
  return { rows: rows.length, balance, bad };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: pool-reserve-validator.mjs <ledger.json>");
    process.exit(2);
  }
  const { rows, balance, bad } = validatePoolLedger(
    JSON.parse(readFileSync(file, "utf8")),
  );
  for (const b of bad) console.log("deny", b);
  console.log("rows", rows, "balance", balance, "bad", bad.length);
  if (bad.length) process.exit(1);
}
