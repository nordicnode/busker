// House rotation persistence tests: rotation position + aggregate
// house cap 6/day/user total survive restart; corrupt state fails
// closed (cap reached), new local date resets count only, creative
// list changes never multiply/reset the cap. Placeholder only, local
// tmp files, no network.
// Run: node --test cli/test/rotation-store.test.mjs
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DAILY_VIEWABLE_CAP, advance, canServe, isViewable, recordViewable,
  startRotation,
} from "../src/ads/house.mjs";
import {
  ROTATION_RECORD_KEYS, createMemoryRotationStore, createRotationStore,
  serializeRotation, validateRotationRecord,
} from "../src/ads/rotation-store.mjs";

const IDS = ["waitlist", "github", "plus", "sponsor"];
const DAY = "2026-12-23";
const NEXT_DAY = "2026-12-24";
const tmpPath = () =>
  join(mkdtempSync(join(tmpdir(), "busker-rotation-")), "sub", "rotation.json");
// Rotate A->B->C while active (t=0 start, boundaries 60/120).
const toC = () => advance(
  advance(startRotation(IDS, { now: 0 }), { now: 60, lastActivityAt: 60 }),
  { now: 120, lastActivityAt: 120 });

describe("serialize/validate record", () => {
  test("exact allowlisted record, no identity/prompt/path fields", () => {
    const record = serializeRotation(toC(),
      { localDate: DAY, viewableTodayHouseTotal: 4 });
    assert.deepEqual(record, {
      version: 1, creativeIds: IDS, index: 2, shown: 3,
      localDate: DAY, viewableTodayHouseTotal: 4,
    });
    assert.deepEqual(Object.keys(record), [...ROTATION_RECORD_KEYS]);
    assert.deepEqual(validateRotationRecord(record), []);
  });

  test("invalid records rejected exactly", () => {
    const good = serializeRotation(toC(),
      { localDate: DAY, viewableTodayHouseTotal: 0 });
    const cases = [
      [null, ["record_not_object"]],
      [[], ["record_not_object"]],
      [{ ...good, version: 2 }, ["version_invalid"]],
      [{ ...good, creativeIds: ["a", "a"], index: 0 }, ["creative_ids_invalid"]],
      [{ ...good, creativeIds: ["bad;id"], index: 0 }, ["creative_ids_invalid"]],
      [{ ...good, index: 4 }, ["index_invalid"]],
      [{ ...good, index: -1 }, ["index_invalid"]],
      [{ ...good, index: 1.5 }, ["index_invalid"]],
      [{ ...good, shown: 0 }, ["shown_invalid"]],
      [{ ...good, localDate: "2026-02-30" }, ["local_date_invalid"]],
      [{ ...good, localDate: "23/12/2026" }, ["local_date_invalid"]],
      [{ ...good, viewableTodayHouseTotal: 7 }, ["viewable_total_invalid"]],
      [{ ...good, viewableTodayHouseTotal: -1 }, ["viewable_total_invalid"]],
      [{ ...good, viewableTodayHouseTotal: 2.5 }, ["viewable_total_invalid"]],
      [{ ...good, prompt: "x" }, ["unknown_key:prompt"]],
      [{ ...good, installDayHash: "x" }, ["unknown_key:installDayHash"]],
    ];
    for (const [record, errors] of cases)
      assert.deepEqual(validateRotationRecord(record), errors,
        JSON.stringify(record));
  });
});

describe("file store round-trip", () => {
  test("missing file: fresh rotation at A, count 0", () => {
    const store = createRotationStore({ path: tmpPath() });
    const loaded = store.load({ creativeIds: IDS, now: 1000, localDate: DAY });
    assert.equal(loaded.status, "fresh");
    assert.equal(loaded.state.currentId, "waitlist");
    assert.equal(loaded.state.shown, 1);
    assert.equal(loaded.state.nextRotationAt, 1060);
    assert.equal(loaded.viewableTodayHouseTotal, 0);
  });

  test("save then restart resumes same creative, shown and cap total", () => {
    const path = tmpPath();
    createRotationStore({ path }).save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: 4,
    });
    // New store instance = new session, much later clock.
    const loaded = createRotationStore({ path })
      .load({ creativeIds: IDS, now: 99999, localDate: DAY });
    assert.equal(loaded.status, "restored");
    assert.equal(loaded.state.currentId, "plus"); // C, not restarted at A
    assert.equal(loaded.state.index, 2);
    assert.equal(loaded.state.shown, 3);
    assert.equal(loaded.viewableTodayHouseTotal, 4);
    // Timers re-anchored: no burst for closed time, restart is activity.
    assert.equal(loaded.state.nextRotationAt, 99999 + 60);
    assert.equal(loaded.state.lastActivityAt, 99999);
    assert.equal(loaded.state.frozen, false);
    assert.equal(Object.isFrozen(loaded.state), true);
    // Idle freeze still applies from restored shown=3: idle >=30.000
    // at the next boundary freezes on C, sponsor withheld.
    const frozen = advance(loaded.state,
      { now: 99999 + 60, lastActivityAt: 99999 + 30 });
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.currentId, "plus");
  });

  test("cap persists across restart: 6th allowed, 7th blocked", () => {
    const path = tmpPath();
    let total = 5;
    createRotationStore({ path }).save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: total,
    });
    total = createRotationStore({ path })
      .load({ creativeIds: IDS, now: 0, localDate: DAY })
      .viewableTodayHouseTotal;
    assert.equal(canServe(total), true);
    assert.equal(isViewable({ focusedContinuousMs: 999 }), false);
    assert.equal(isViewable({ focusedContinuousMs: 1000 }), true);
    total = recordViewable(total); // 6th viewable (>=1s) counts
    assert.equal(total, DAILY_VIEWABLE_CAP);
    createRotationStore({ path }).save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: total,
    });
    const reloaded = createRotationStore({ path })
      .load({ creativeIds: IDS, now: 0, localDate: DAY });
    assert.equal(reloaded.viewableTodayHouseTotal, 6);
    assert.equal(canServe(reloaded.viewableTodayHouseTotal), false);
    assert.equal(recordViewable(reloaded.viewableTodayHouseTotal), null);
  });

  test("new local date resets count, keeps rotation position", () => {
    const path = tmpPath();
    createRotationStore({ path }).save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: 6,
    });
    const loaded = createRotationStore({ path })
      .load({ creativeIds: IDS, now: 0, localDate: NEXT_DAY });
    assert.equal(loaded.status, "reset_new_day");
    assert.equal(loaded.viewableTodayHouseTotal, 0);
    assert.equal(loaded.state.currentId, "plus");
    assert.equal(loaded.state.shown, 3);
  });

  test("creative list changed: resume by id if present, else fresh; cap kept", () => {
    const path = tmpPath();
    createRotationStore({ path }).save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: 6,
    });
    const store = createRotationStore({ path });
    const reordered = store.load({
      creativeIds: ["sponsor", "plus", "waitlist"], now: 0, localDate: DAY,
    });
    assert.equal(reordered.status, "restored");
    assert.equal(reordered.state.currentId, "plus");
    assert.equal(reordered.state.index, 1);
    assert.equal(reordered.viewableTodayHouseTotal, 6);
    const gone = store.load({
      creativeIds: ["waitlist", "github"], now: 0, localDate: DAY,
    });
    assert.equal(gone.status, "creative_list_changed");
    assert.equal(gone.state.currentId, "waitlist");
    assert.equal(gone.viewableTodayHouseTotal, 6); // cap not reset/multiplied
  });

  test("corrupt file fails closed at cap, save repairs it", () => {
    const path = tmpPath();
    const store = createRotationStore({ path });
    store.save({ state: toC(), localDate: DAY, viewableTodayHouseTotal: 1 });
    for (const corrupt of ["{not json", "{}", JSON.stringify({
      version: 1, creativeIds: IDS, index: 99, shown: 3,
      localDate: DAY, viewableTodayHouseTotal: 0,
    })]) {
      writeFileSync(path, corrupt);
      const loaded = store.load({ creativeIds: IDS, now: 0, localDate: DAY });
      assert.equal(loaded.status, "corrupt_fail_closed", corrupt);
      assert.equal(loaded.viewableTodayHouseTotal, DAILY_VIEWABLE_CAP);
      assert.equal(canServe(loaded.viewableTodayHouseTotal), false);
      assert.ok(loaded.errors.length >= 1);
    }
    store.save({ state: toC(), localDate: DAY, viewableTodayHouseTotal: 6 });
    assert.equal(store.load({ creativeIds: IDS, now: 0, localDate: DAY }).status,
      "restored");
  });

  test("save is atomic-shaped, mode 0600, exact JSON on disk; invalid save throws", () => {
    const path = tmpPath();
    const store = createRotationStore({ path });
    const record = store.save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: 2,
    });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), record);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.throws(() => store.save({
      state: toC(), localDate: DAY, viewableTodayHouseTotal: 7,
    }), /viewable_total_invalid/);
    assert.throws(() => store.load(
      { creativeIds: IDS, now: 0, localDate: "nope" }), /localDate invalid/);
    assert.throws(() => createRotationStore({}), /path required/);
  });
});

describe("memory store parity", () => {
  test("seeded record restores; empty seed fresh; corrupt seed fail-closed", () => {
    const seeded = createMemoryRotationStore(serializeRotation(toC(),
      { localDate: DAY, viewableTodayHouseTotal: 3 }));
    const loaded = seeded.load({ creativeIds: IDS, now: 10, localDate: DAY });
    assert.equal(loaded.status, "restored");
    assert.equal(loaded.state.currentId, "plus");
    assert.equal(loaded.viewableTodayHouseTotal, 3);

    assert.equal(createMemoryRotationStore()
      .load({ creativeIds: IDS, now: 0, localDate: DAY }).status, "fresh");
    const corrupt = createMemoryRotationStore("garbage")
      .load({ creativeIds: IDS, now: 0, localDate: DAY });
    assert.equal(corrupt.status, "corrupt_fail_closed");
    assert.equal(corrupt.viewableTodayHouseTotal, DAILY_VIEWABLE_CAP);

    const store = createMemoryRotationStore();
    store.save({ state: toC(), localDate: DAY, viewableTodayHouseTotal: 6 });
    assert.equal(JSON.parse(store.raw()).viewableTodayHouseTotal, 6);
    assert.equal(store.load({ creativeIds: IDS, now: 0, localDate: DAY })
      .viewableTodayHouseTotal, 6);
  });
});
