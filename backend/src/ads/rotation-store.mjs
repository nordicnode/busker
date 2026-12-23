// House-ad rotation + daily-cap persistence for Busker (B-020).
// Local file only: no network, no clock of its own (caller supplies
// now/localDate), placeholder creatives unaffected (still pending /
// not_approved in ads.mjs; this store grants no serving eligibility).
//
// Persists exactly two things across sessions:
//   1. rotation position (creativeIds, index, shown) so a restart
//      resumes on the same house creative instead of restarting at A;
//   2. house viewable count for one local date (aggregate cap
//      6/day/user TOTAL across creatives, impressions >=1s or user
//      action -- counting itself stays in ads.mjs isViewable /
//      recordViewable; this store only persists the total).
//
// Privacy: allowlisted fields only. No stable user ID, no
// install_day_hash, no prompt/path/repo/remote/IP/UA data is stored.
// The file is local state, keyed by nothing but its path.
//
// Fail-closed rules (INTEGRATE.md section 6):
//   - missing file  -> fresh rotation, count 0 (first run);
//   - corrupt file  -> fresh rotation, count = cap (treat as cap
//     reached for the day rather than resetting to 0 and
//     over-serving); a later save() repairs the file;
//   - new localDate -> count resets to 0, rotation position kept;
//   - creative list changed -> resume at the persisted current
//     creative if it still exists, else fresh rotation; count kept
//     (splitting/changing creatives must not multiply the cap).
//
// Restart semantics: timers re-anchor to load-time `now`
// (nextRotationAt = now + 60s, lastActivityAt = now, frozen cleared).
// A restart is activity, never a burst: no catch-up rotations for
// time the CLI was closed, and the idle-freeze rule re-applies from
// the restored `shown` count at later boundaries via advance().

import {
  mkdirSync, readFileSync, renameSync, writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  DAILY_VIEWABLE_CAP, ROTATE_SECONDS, startRotation,
} from "./house.mjs";

export const ROTATION_STORE_VERSION = 1;
export const ROTATION_RECORD_KEYS = Object.freeze([
  "version", "creativeIds", "index", "shown",
  "localDate", "viewableTodayHouseTotal",
]);

const hasControls = (t) =>
  [...String(t)].some((ch) => ch.codePointAt(0) < 32 || ch.codePointAt(0) === 127);
const isToken = (t) =>
  typeof t === "string" && t.length >= 1 && t.length <= 128 &&
  !hasControls(t) && !t.includes(";");
const isLocalDate = (t) => {
  if (typeof t !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t)) return false;
  const [y, m, d] = t.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d;
};

// Rotation state (ads.mjs) + cap total -> plain persistable record.
// Only allowlisted fields are emitted, whatever else the caller holds.
export function serializeRotation(state, { localDate, viewableTodayHouseTotal } = {}) {
  return {
    version: ROTATION_STORE_VERSION,
    creativeIds: [...state.creativeIds],
    index: state.index,
    shown: state.shown,
    localDate,
    viewableTodayHouseTotal,
  };
}

export function validateRotationRecord(record) {
  const errors = [];
  if (record === null || typeof record !== "object" || Array.isArray(record))
    return ["record_not_object"];
  for (const key of Object.keys(record))
    if (!ROTATION_RECORD_KEYS.includes(key)) errors.push(`unknown_key:${key}`);
  if (record.version !== ROTATION_STORE_VERSION) errors.push("version_invalid");
  if (!Array.isArray(record.creativeIds) ||
      record.creativeIds.some((id) => !isToken(id)) ||
      new Set(record.creativeIds).size !== record.creativeIds.length)
    errors.push("creative_ids_invalid");
  const n = Array.isArray(record.creativeIds) ? record.creativeIds.length : 0;
  if (!Number.isInteger(record.index) || record.index < 0 ||
      (n === 0 ? record.index !== 0 : record.index >= n))
    errors.push("index_invalid");
  if (!Number.isInteger(record.shown) || record.shown < 1)
    errors.push("shown_invalid");
  if (!isLocalDate(record.localDate)) errors.push("local_date_invalid");
  if (!Number.isInteger(record.viewableTodayHouseTotal) ||
      record.viewableTodayHouseTotal < 0 ||
      record.viewableTodayHouseTotal > DAILY_VIEWABLE_CAP)
    errors.push("viewable_total_invalid");
  return errors;
}

// Record -> live rotation state, timers re-anchored to `now`.
// Caller must have validated the record and matched creativeIds.
function restoreState(record, creativeIds, now) {
  const currentId = record.creativeIds[record.index] ?? null;
  const index = currentId === null ? 0 : creativeIds.indexOf(currentId);
  if (index < 0) return null; // creative list changed under us
  return Object.freeze({
    creativeIds: [...creativeIds],
    index,
    shown: record.shown,
    nextRotationAt: now + ROTATE_SECONDS,
    lastActivityAt: now,
    frozen: false,
    frozenAt: null,
    freezeExemptNext: false,
    get currentId() {
      return this.creativeIds.length ? this.creativeIds[this.index] : null;
    },
    get current_id() { return this.currentId; },
  });
}

// File-backed store. `path` is host-chosen local state (e.g. under the
// CLI config dir); fs is injectable for tests. Writes are atomic
// (tmp file + rename, mode 0600) so a crash mid-save cannot leave a
// torn record that would reset the cap.
export function createRotationStore({ path, fs } = {}) {
  if (!path || typeof path !== "string")
    throw new Error("rotation store path required");
  const io = fs ?? { mkdirSync, readFileSync, renameSync, writeFileSync };

  function load({ creativeIds, now = 0, localDate } = {}) {
    if (!isLocalDate(localDate))
      throw new Error(`localDate invalid: ${JSON.stringify(localDate)}`);
    const fresh = (status, viewableTodayHouseTotal, errors = []) => ({
      status, errors, viewableTodayHouseTotal,
      state: startRotation(creativeIds, { now }),
    });
    let raw;
    try {
      raw = io.readFileSync(path, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return fresh("fresh", 0);
      return fresh("corrupt_fail_closed", DAILY_VIEWABLE_CAP,
        [`read_error:${err?.code ?? "unknown"}`]);
    }
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      return fresh("corrupt_fail_closed", DAILY_VIEWABLE_CAP, ["json_invalid"]);
    }
    const errors = validateRotationRecord(record);
    if (errors.length)
      return fresh("corrupt_fail_closed", DAILY_VIEWABLE_CAP, errors);

    const sameDay = record.localDate === localDate;
    const viewableTodayHouseTotal = sameDay ? record.viewableTodayHouseTotal : 0;
    const state = restoreState(record, creativeIds, now);
    if (state === null)
      return { ...fresh("creative_list_changed", viewableTodayHouseTotal) };
    return {
      status: sameDay ? "restored" : "reset_new_day",
      errors: [], viewableTodayHouseTotal, state,
    };
  }

  function save({ state, localDate, viewableTodayHouseTotal } = {}) {
    const record = serializeRotation(state, { localDate, viewableTodayHouseTotal });
    const errors = validateRotationRecord(record);
    if (errors.length)
      throw new Error(`rotation record invalid: ${errors.join(",")}`);
    io.mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}`;
    io.writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o600 });
    io.renameSync(tmp, path);
    return record;
  }

  return Object.freeze({ load, save, path });
}

// In-memory twin with identical semantics, for host tests/dogfood
// without touching disk. `seed` is a raw string or record object.
export function createMemoryRotationStore(seed = null) {
  let raw = seed === null ? null
    : typeof seed === "string" ? seed : JSON.stringify(seed);
  const files = new Map();
  const fs = {
    mkdirSync() {},
    readFileSync(p) {
      if (p === "memory" && raw !== null) return raw;
      if (files.has(p)) return files.get(p);
      const err = new Error("ENOENT"); err.code = "ENOENT"; throw err;
    },
    writeFileSync(p, data) { files.set(p, data); },
    renameSync(from, to) {
      const data = files.get(from); files.delete(from);
      if (to === "memory") raw = data; else files.set(to, data);
    },
  };
  const store = createRotationStore({ path: "memory", fs });
  return Object.freeze({ ...store, raw: () => raw });
}
