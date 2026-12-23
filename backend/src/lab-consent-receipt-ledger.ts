// Lab consent receipt ledger (BIZ nordicnode0010@gmail.com).
// Selective TS port of exact paste
// busker-lab-consent-receipt-ledger-20261223-v1.py (11,178 B, sha256
// 4796c4fb…) + tests (6,702 B, cdf709d2…, 39 passed). Inert, not
// wired, data programme not launch: append-only hash-chained grant/
// revoke receipts per (repo, lab, scope), labs NEVER sponsors,
// consent OFF by default, metadata only, tamper/reorder/drop/forged
// transitions fail closed, aggregate counts only. Sends nothing.
import { createHash } from "node:crypto";
export const SCOPES = ["session_traces", "tool_calls", "outcomes"] as const;
export const ACTIONS = ["grant", "revoke"] as const;
export const RECIPIENT_LAB = "lab";
export const GENESIS = "0".repeat(64);
const KEYS = new Set(["seq", "repo_ref", "lab_ref", "scope", "epoch",
  "action", "day", "prev_hash", "hash"]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/, HASH = /^[0-9a-f]{64}$/;
const FORBIDDEN = new Set(["user", "user_id", "username", "email",
  "phone", "full_name", "name", "address", "ip", "repo", "code",
  "source", "prompt", "trace", "payload", "session_id", "api_key",
  "token", "password", "secret", "cookie", "card", "card_number",
  "note", "notes"]);
export class ReceiptError extends Error {}
export interface Receipt { seq: number; repo_ref: string; lab_ref: string;
  scope: string; epoch: number; action: string; day: number;
  prev_hash: string; hash: string }
const id = (n: string, v: unknown): string => {
  if (typeof v !== "string" || !ID.test(v))
    throw new ReceiptError(`${n} must be an opaque slug id`);
  return v;
};
const int = (n: string, v: unknown, lo = 0): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < lo)
    throw new ReceiptError(`${n} must be an int >= ${lo}`);
  return v;
};
export function receiptHash(fields: Record<string, unknown>): string {
  const body: Record<string, unknown> = {};
  for (const k of [...KEYS].filter((x) => x !== "hash").sort())
    body[k] = fields[k];
  return createHash("sha256")
    .update(JSON.stringify(body)).digest("hex");
}
export function validateReceipt(raw: unknown): Receipt {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)
      || !Object.keys(raw).length)
    throw new ReceiptError("receipt must be a non-empty dict");
  const r = raw as Record<string, unknown>;
  const bad = Object.keys(r).filter((k) => FORBIDDEN.has(k.toLowerCase()));
  if (bad.length) throw new ReceiptError(`forbidden keys ${bad}`);
  if (Object.keys(r).length !== KEYS.size
      || !Object.keys(r).every((k) => KEYS.has(k)))
    throw new ReceiptError("receipt keys must be exact");
  id("repo_ref", r.repo_ref); id("lab_ref", r.lab_ref);
  if (!(SCOPES as readonly string[]).includes(r.scope as string))
    throw new ReceiptError(`scope must be one of ${SCOPES}`);
  if (!(ACTIONS as readonly string[]).includes(r.action as string))
    throw new ReceiptError(`action must be one of ${ACTIONS}`);
  int("seq", r.seq, 1); int("epoch", r.epoch, 1); int("day", r.day);
  for (const k of ["prev_hash", "hash"])
    if (typeof r[k] !== "string" || !HASH.test(r[k] as string))
      throw new ReceiptError(`${k} must be 64 hex chars`);
  if (receiptHash(r) !== r.hash)
    throw new ReceiptError("receipt hash mismatch: tampered");
  return { ...(r as unknown as Receipt) };
}
type Key = string;
const keyOf = (repo: string, lab: string, scope: string): Key =>
  `${repo}\0${lab}\0${scope}`;
export function verifyChain(receipts: unknown,
    expectedHead?: string | null, expectedCount?: number | null) {
  if (!Array.isArray(receipts))
    throw new ReceiptError("receipts must be a list");
  if (expectedCount != null && receipts.length !== expectedCount)
    throw new ReceiptError("receipt count mismatch: truncated or extended");
  const state = new Map<Key, [boolean, number]>();
  let prevHash = GENESIS, prevDay: number | null = null;
  receipts.forEach((raw, i) => {
    const rec = validateReceipt(raw);
    if (rec.seq !== i + 1) throw new ReceiptError("seq not contiguous from 1");
    if (rec.prev_hash !== prevHash)
      throw new ReceiptError("prev_hash linkage broken");
    if (prevDay !== null && rec.day < prevDay)
      throw new ReceiptError("receipt days go backwards");
    const key = keyOf(rec.repo_ref, rec.lab_ref, rec.scope);
    const [active, epoch] = state.get(key) ?? [false, 0];
    if (rec.action === "grant") {
      if (active) throw new ReceiptError("grant while already consented");
      if (rec.epoch !== epoch + 1)
        throw new ReceiptError("grant epoch out of sequence");
      state.set(key, [true, rec.epoch]);
    } else {
      if (!active) throw new ReceiptError("revoke while not consented");
      if (rec.epoch !== epoch)
        throw new ReceiptError("revoke epoch does not match open grant");
      state.set(key, [false, epoch]);
    }
    prevHash = rec.hash; prevDay = rec.day;
  });
  if (expectedHead != null && prevHash !== expectedHead)
    throw new ReceiptError("head hash mismatch: chain altered");
  return state;
}
export class ConsentLedger {
  receipts: Receipt[] = [];
  #state = new Map<Key, [boolean, number]>();
  constructor(receipts: Receipt[] = []) { this.receipts = receipts; }
  get head_hash() {
    return this.receipts.length ? this.receipts.at(-1)!.hash : GENESIS;
  }
  #key(repo: string, lab: string, scope: string, recipient: string): Key {
    id("repo_ref", repo); id("lab_ref", lab);
    if (recipient !== RECIPIENT_LAB)
      throw new ReceiptError("recipient must be a lab, never sponsor");
    if (!(SCOPES as readonly string[]).includes(scope))
      throw new ReceiptError(`scope must be one of ${SCOPES}`);
    return keyOf(repo, lab, scope);
  }
  #append(key: Key, epoch: number, action: string, day: number): Receipt {
    int("day", day);
    if (this.receipts.length && day < this.receipts.at(-1)!.day)
      throw new ReceiptError("receipt days go backwards");
    const [repo_ref, lab_ref, scope] = key.split("\0");
    const rec: Record<string, unknown> = {
      seq: this.receipts.length + 1, repo_ref, lab_ref, scope, epoch,
      action, day, prev_hash: this.head_hash };
    rec.hash = receiptHash(rec);
    this.receipts.push(rec as unknown as Receipt);
    return { ...(rec as unknown as Receipt) };
  }
  grant(repo: string, lab: string, scope: string, day: number,
      recipientClass = RECIPIENT_LAB): Receipt {
    const key = this.#key(repo, lab, scope, recipientClass);
    const [active, epoch] = this.#state.get(key) ?? [false, 0];
    if (active)
      return { ...[...this.receipts].reverse().find((r) =>
        keyOf(r.repo_ref, r.lab_ref, r.scope) === key
        && r.action === "grant")! };
    const rec = this.#append(key, epoch + 1, "grant", day);
    this.#state.set(key, [true, epoch + 1]);
    return rec;
  }
  revoke(repo: string, lab: string, scope: string, day: number,
      recipientClass = RECIPIENT_LAB): Receipt | null {
    const key = this.#key(repo, lab, scope, recipientClass);
    const [active, epoch] = this.#state.get(key) ?? [false, 0];
    if (!active) return null;
    const rec = this.#append(key, epoch, "revoke", day);
    this.#state.set(key, [false, epoch]);
    return rec;
  }
  consented(repo: string, lab: string, scope: string): boolean {
    return (this.#state.get(
      this.#key(repo, lab, scope, RECIPIENT_LAB)) ?? [false, 0])[0];
  }
  epoch(repo: string, lab: string, scope: string): number {
    return (this.#state.get(
      this.#key(repo, lab, scope, RECIPIENT_LAB)) ?? [false, 0])[1];
  }
  verify(expectedHead?: string | null, expectedCount?: number | null) {
    const state = verifyChain(this.receipts, expectedHead, expectedCount);
    if (state.size !== this.#state.size
        || [...state].some(([k, v]) => {
          const mine = this.#state.get(k);
          return !mine || mine[0] !== v[0] || mine[1] !== v[1];
        }))
      throw new ReceiptError("derived state drifted from chain");
    return true;
  }
  toRecords(): Receipt[] { return this.receipts.map((r) => ({ ...r })); }
  static fromRecords(receipts: unknown): ConsentLedger {
    const state = verifyChain(receipts);
    const ledger = new ConsentLedger(
      (receipts as Receipt[]).map((r) => ({ ...r })));
    ledger.#state = state;
    return ledger;
  }
  aggregateReport() {
    const byScope: Record<string, { grants: number; revokes: number;
      active: number }> = {};
    for (const s of SCOPES) byScope[s] = { grants: 0, revokes: 0, active: 0 };
    for (const r of this.receipts)
      byScope[r.scope]![r.action === "grant" ? "grants" : "revokes"]++;
    let activeConsents = 0;
    for (const [key, [active]] of this.#state)
      if (active) { activeConsents++; byScope[key.split("\0")[2]!]!.active++; }
    let chainVerified = false;
    try { chainVerified = this.verify(); } catch { chainVerified = false; }
    return { receipts: this.receipts.length,
      grants: this.receipts.filter((r) => r.action === "grant").length,
      revokes: this.receipts.filter((r) => r.action === "revoke").length,
      active_consents: activeConsents, by_scope: byScope,
      chain_verified: chainVerified, identities_included: false,
      external_send_authorized: false };
  }
}
