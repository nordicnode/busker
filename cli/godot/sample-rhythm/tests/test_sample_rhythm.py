import copy, math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, INVALID_DATA = 0, 2, 30
INVALID_PARAMETER, FILE_NOT_FOUND = 31, 7
LEAD, COUNTDOWN = 4.0, 1.5
WIN = (0.045, 0.09, 0.14)
CHARTS = {
    "first_steps": dict(bpm=100, step=0.5, length=32.0,
        pattern="0-1-2-3-3-2-1-0-0-2-1-3-2-0-3-1-0-1-2-3-3-2-1-0-1-3-0-2-",
        holds=[(28.0, 1, 2.0)]),
    "neon_run": dict(bpm=132, step=0.25, length=32.0,
        pattern="0--1--2--3--2--1--2--3--0--1--2--3--0--1--2--3--2--1--0--3--0--1--2--3--2--1--2--3--0--1--2--3--0--1--2--",
        holds=[(28.0, 2, 2.0)]),
    "final_encore": dict(bpm=150, step=0.25, length=32.0,
        pattern="x--1-y--2--3---y--0-x--3--2---x--2-y--1--0---3--y-2--x--1---x--1-y--2--3---y--0-x--3--2---x--2-y--1--0---",
        holds=[(28.0, 0, 3.0)]),
}
ORDER = list(CHARTS)


def grade(bp):
    for cut, g in [(9500, "S"), (9000, "A"),
                   (8000, "B"), (6500, "C"),
                   (5000, "D")]:
        if bp >= cut:
            return g
    return "F"


def chart_notes(chart):
    spb = 60.0 / chart["bpm"]
    notes = []
    for i, ch in enumerate(chart["pattern"]):
        lanes = ([int(ch)] if ch.isdigit() else
                 [0, 3] if ch == "x" else
                 [1, 2] if ch == "y" else [])
        for lane in lanes:
            notes.append(dict(
                time=(LEAD + i * chart["step"]) * spb,
                lane=lane, hold_end=-1.0,
                state="pending"))
    for beat, lane, dur in chart["holds"]:
        notes.append(dict(
            time=(LEAD + beat) * spb, lane=lane,
            hold_end=(LEAD + beat + dur) * spb,
            state="pending"))
    return sorted(notes,
                  key=lambda n: (n["time"], n["lane"]))


def max_score(chart_id):
    notes = chart_notes(CHARTS[chart_id])
    holds = sum(n["hold_end"] > 0 for n in notes)
    return (len(notes) * 300 + holds * 150) * 4


class Rhythm:
    """Python mirror of rhythm.gd."""

    def __init__(self):
        self.records = {}
        self.calibration = 0
        self.state = "idle"
        self.chart_id = ""
        self.notes = []
        self.log = []
        self._clear_song()

    def _clear_song(self):
        self.countdown = 0.0
        self.song_time = 0.0
        self.score = self.combo = self.max_combo = 0
        self.health = 100
        self.counts = dict(perfect=0, great=0,
                           good=0, miss=0)
        self.strays = self.holds_done = 0
        self.holds_broken = 0
        self.last = ""

    def multiplier(self):
        return min(1 + self.combo // 10, 4)

    def song_length(self):
        c = CHARTS[self.chart_id]
        return (LEAD + c["length"]) * 60.0 / c["bpm"]

    def accuracy_bp(self):
        holds = sum(n["hold_end"] > 0
                    for n in self.notes)
        denom = len(self.notes) + holds
        if not denom:
            return 0
        points = (self.counts["perfect"]
                  + 0.8 * self.counts["great"]
                  + 0.5 * self.counts["good"]
                  + self.holds_done)
        return round(10000 * points / denom)

    def grade(self):
        return grade(self.accuracy_bp())

    def full_combo(self):
        return (self.state == "finished"
                and not self.counts["miss"]
                and not self.holds_broken
                and not self.strays)

    def start(self, chart):
        if chart not in CHARTS:
            return INVALID_PARAMETER
        if self.state in ("playing", "countdown"):
            return UNAVAILABLE
        self.chart_id = chart
        self.notes = chart_notes(CHARTS[chart])
        self.state = "countdown"
        self._clear_song()
        self.countdown = COUNTDOWN
        self.log.append("started:" + chart)
        return OK

    def restart(self):
        if not self.chart_id:
            return UNAVAILABLE
        self.state = "idle"
        return self.start(self.chart_id)

    def quit_song(self):
        if self.state == "idle":
            return UNAVAILABLE
        self.state = "idle"
        return OK

    def pause(self):
        if self.state not in ("playing", "countdown"):
            return UNAVAILABLE
        self.paused_from = self.state
        self.state = "paused"
        return OK

    def resume(self):
        if self.state != "paused":
            return UNAVAILABLE
        self.state = self.paused_from
        return OK

    def set_calibration(self, value):
        if not -100 <= value <= 100:
            return INVALID_PARAMETER
        if self.state in ("playing", "countdown",
                          "paused"):
            return UNAVAILABLE
        self.calibration = value
        return OK

    def reset(self):
        self.__init__()

    def advance(self, delta):
        if (not math.isfinite(delta) or delta <= 0
                or delta > 5.0):
            return INVALID_PARAMETER
        if self.state not in ("countdown", "playing"):
            return UNAVAILABLE
        remaining = delta
        if self.state == "countdown":
            used = min(remaining, self.countdown)
            self.countdown -= used
            remaining -= used
            if self.countdown <= 0:
                self.countdown = 0.0
                self.state = "playing"
        while remaining > 0 and self.state == "playing":
            step = min(0.01, remaining)
            remaining -= step
            self.song_time += step
            self._process()
        return OK

    def _process(self):
        for n in self.notes:
            if (n["state"] == "holding"
                    and self.song_time >= n["hold_end"]):
                self._complete_hold(n)
        for n in self.notes:
            if (n["state"] == "pending"
                    and self.song_time
                    > n["time"] + WIN[2]):
                n["state"] = "missed"
                self.counts["miss"] += 1
                self.combo = 0
                self.health = max(0, self.health - 10)
                self.last = "miss"
                self.log.append("miss:%d" % n["lane"])
                if self.health <= 0:
                    self._fail()
                    return
        if self.song_time >= self.song_length():
            self.state = "finished"
            self._record(True)
            self.log.append("finished:%s:%d"
                            % (self.grade(), self.score))

    def press(self, lane):
        if not 0 <= lane < 4:
            return INVALID_PARAMETER
        if self.state != "playing":
            return UNAVAILABLE
        at = self.song_time + self.calibration / 1000
        best, best_diff = None, WIN[2] + 1
        for n in self.notes:
            if n["state"] != "pending" \
                    or n["lane"] != lane:
                continue
            diff = abs(at - n["time"])
            if diff <= WIN[2] and diff < best_diff:
                best, best_diff = n, diff
        if best is None:
            self.strays += 1
            self.combo = 0
            self.health = max(0, self.health - 2)
            self.last = "stray"
            self.log.append("stray:%d" % lane)
            if self.health <= 0:
                self._fail()
            return OK
        if best_diff <= WIN[0]:
            judgement, base = "perfect", 300
            self.health = min(100, self.health + 2)
        elif best_diff <= WIN[1]:
            judgement, base = "great", 200
            self.health = min(100, self.health + 1)
        else:
            judgement, base = "good", 100
        self.score += base * self.multiplier()
        self.counts[judgement] += 1
        self.combo += 1
        self.max_combo = max(self.max_combo, self.combo)
        self.last = judgement
        best["state"] = ("holding"
                         if best["hold_end"] > 0
                         else "hit")
        self.log.append("judged:%d:%s:%d"
                        % (lane, judgement, self.combo))
        return OK

    def release(self, lane):
        if not 0 <= lane < 4:
            return INVALID_PARAMETER
        for n in self.notes:
            if n["state"] == "holding" \
                    and n["lane"] == lane:
                if self.state == "playing" and \
                        self.song_time >= \
                        n["hold_end"] - WIN[2]:
                    self._complete_hold(n)
                elif self.state == "playing":
                    n["state"] = "broken"
                    self.holds_broken += 1
                    self.combo = 0
                    self.health = max(0, self.health - 6)
                    self.last = "hold_break"
                    self.log.append("break:%d" % lane)
                    if self.health <= 0:
                        self._fail()
                return OK
        return OK

    def _complete_hold(self, note):
        note["state"] = "held"
        self.holds_done += 1
        self.score += 150 * self.multiplier()
        self.combo += 1
        self.max_combo = max(self.max_combo, self.combo)
        self.log.append("hold:%d" % note["lane"])

    def _record(self, finished):
        rec = self.records.setdefault(
            self.chart_id,
            dict(best_score=0, best_accuracy_bp=0,
                 best_grade="F", plays=0,
                 full_combos=0))
        rec["plays"] += 1
        if finished:
            rec["best_score"] = max(rec["best_score"],
                                    self.score)
            if self.accuracy_bp() \
                    > rec["best_accuracy_bp"]:
                rec["best_accuracy_bp"] = \
                    self.accuracy_bp()
                rec["best_grade"] = self.grade()
            if self.full_combo():
                rec["full_combos"] += 1

    def _fail(self):
        if self.state != "playing":
            return
        self.state = "failed"
        self._record(False)
        self.log.append("failed:" + self.chart_id)

    def snapshot(self):
        return (self.state, self.chart_id,
                self.song_time, self.score,
                self.combo, self.health,
                copy.deepcopy(self.counts),
                self.strays, self.calibration,
                copy.deepcopy(self.records),
                [n["state"] for n in self.notes],
                list(self.log))

    def validate_load(self, calibration, records):
        if self.state in ("playing", "countdown",
                          "paused"):
            return UNAVAILABLE
        if not isinstance(calibration, int) \
                or isinstance(calibration, bool) \
                or not -100 <= calibration <= 100 \
                or not isinstance(records, dict):
            return INVALID_DATA
        for chart_id, rec in records.items():
            if chart_id not in CHARTS \
                    or not isinstance(rec, dict) \
                    or len(rec) != 5:
                return INVALID_DATA
            for key in ("best_score",
                        "best_accuracy_bp", "plays",
                        "full_combos"):
                if key not in rec \
                        or not isinstance(rec[key], int) \
                        or isinstance(rec[key], bool) \
                        or rec[key] < 0:
                    return INVALID_DATA
            if rec.get("best_grade") != grade(
                    rec["best_accuracy_bp"]) \
                    or rec["plays"] < 1 \
                    or rec["full_combos"] > rec["plays"] \
                    or rec["best_accuracy_bp"] > 10000 \
                    or rec["best_score"] \
                    > max_score(chart_id) \
                    or (rec["full_combos"]
                        and rec["best_accuracy_bp"]
                        != 10000):
                return INVALID_DATA
        self.calibration = calibration
        self.records = copy.deepcopy(records)
        return OK


def play_perfect(r):
    """Advance/press every note on time."""
    guard = 0
    while r.state in ("countdown", "playing"):
        guard += 1
        assert guard < 10000
        if r.state == "countdown":
            assert r.advance(r.countdown) == OK
            continue
        pending = [n for n in r.notes
                   if n["state"] == "pending"]
        holding = [n for n in r.notes
                   if n["state"] == "holding"]
        targets = [n["time"] for n in pending] + \
            [n["hold_end"] for n in holding]
        if not targets:
            assert r.advance(min(
                5.0, r.song_length() - r.song_time
                + 0.01)) == OK
            continue
        wait = min(targets) - r.song_time
        if wait > 0:
            assert r.advance(min(wait, 5.0)) == OK
            continue
        for n in list(holding):
            if r.song_time >= n["hold_end"] - 0.001:
                assert r.release(n["lane"]) == OK
        for n in list(pending):
            if abs(n["time"] - r.song_time) < 0.001:
                assert r.press(n["lane"]) == OK


class TestRhythm(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "project.godot", "rhythm.gd",
            "tests/engine_test.gd",
            "tests/test_sample_rhythm.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertNotIn(b"uid" + b"://", data, rel)
            for trap in (".env", "secret", "ignored"):
                self.assertNotIn(trap, rel)

    def test_inputmap_no_autoload(self):
        project = (ROOT / "project.godot").read_text()
        self.assertIn("start_pause", project)
        self.assertIn('"physical_keycode":32', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertNotIn("[autoload]", project)
        self.assertIn("config_version=5", project)

    def test_source_shape_and_chart_data(self):
        src = (ROOT / "rhythm.gd").read_text()
        self.assertIn("extends RefCounted", src)
        self.assertNotIn("randf", src)
        self.assertNotIn("randi", src)
        for chart in CHARTS.values():
            self.assertIn(chart["pattern"], src)
        for token in ("SAMPLE_RHYTHM_PASS",
                      "WINDOW_PERFECT := 0.045",
                      "validate_charts",
                      "ERR_FILE_NOT_FOUND",
                      "ERR_INVALID_DATA"):
            where = src if token != \
                "SAMPLE_RHYTHM_PASS" else \
                (ROOT / "tests/engine_test.gd") \
                .read_text()
            self.assertIn(token, where)

    def test_chart_shapes(self):
        counts = {cid: len(chart_notes(c))
                  for cid, c in CHARTS.items()}
        self.assertEqual(counts, {
            "first_steps": 29, "neon_run": 36,
            "final_encore": 50})
        for chart in CHARTS.values():
            notes = chart_notes(chart)
            seen = set()
            for n in notes:
                key = (round(n["time"], 6), n["lane"])
                self.assertNotIn(key, seen)
                seen.add(key)
                for other in notes:
                    if other is n or \
                            other["lane"] != n["lane"]:
                        continue
                    if n["hold_end"] > 0:
                        self.assertFalse(
                            n["time"] < other["time"]
                            < n["hold_end"])
        # Chords: encore opens with lanes 0+3 together.
        first = chart_notes(CHARTS["final_encore"])[:2]
        self.assertEqual([n["lane"] for n in first],
                         [0, 3])
        self.assertEqual(first[0]["time"],
                         first[1]["time"])

    def test_defaults_and_countdown(self):
        r = Rhythm()
        self.assertEqual(r.state, "idle")
        self.assertEqual(r.press(0), UNAVAILABLE)
        self.assertEqual(r.start("nope"),
                         INVALID_PARAMETER)
        self.assertEqual(r.start("first_steps"), OK)
        self.assertEqual(r.state, "countdown")
        self.assertEqual(r.press(0), UNAVAILABLE)
        self.assertEqual(r.start("neon_run"),
                         UNAVAILABLE)
        self.assertEqual(r.advance(1.0), OK)
        self.assertEqual(r.state, "countdown")
        self.assertEqual(r.advance(0.5), OK)
        self.assertEqual(r.state, "playing")
        self.assertEqual(r.song_time, 0.0)
        self.assertEqual(r.notes[0]["time"], 2.4)
        self.assertEqual(r.notes[0]["lane"], 0)

    def test_judgement_windows(self):
        cases = [(0.0, "perfect", 300),
                 (0.04, "perfect", 300),
                 (0.07, "great", 200),
                 (0.13, "good", 100),
                 (-0.13, "good", 100)]
        for offset, judgement, score in cases:
            r = Rhythm()
            r.start("first_steps")
            r.advance(1.5)
            r.advance(2.4 + offset)
            self.assertEqual(r.press(0), OK)
            self.assertEqual(r.last, judgement, offset)
            self.assertEqual(r.score, score, offset)
            self.assertEqual(r.combo, 1)
        # Just outside the window: stray, note lives,
        # then it misses as time passes.
        r = Rhythm()
        r.start("first_steps")
        r.advance(1.5)
        r.advance(2.4 - 0.15)
        r.press(0)
        self.assertEqual(r.last, "stray")
        self.assertEqual(r.strays, 1)
        self.assertEqual(r.health, 98)
        r.advance(0.3)
        self.assertEqual(r.counts["miss"], 1)
        self.assertEqual(r.health, 88)

    def test_combo_multiplier_and_stray_break(self):
        r = Rhythm()
        r.start("first_steps")
        play_until = 0
        r.advance(1.5)
        # Hit the first 11 notes perfectly: the 11th
        # scores at x2 (combo 10 before it).
        for note in list(r.notes[:11]):
            r.advance(note["time"] - r.song_time)
            r.press(note["lane"])
            play_until += 1
        self.assertEqual(r.combo, 11)
        self.assertEqual(r.score, 10 * 300 + 600)
        self.assertEqual(r.multiplier(), 2)
        r.press(0)  # no note due: stray breaks combo
        self.assertEqual(r.combo, 0)
        self.assertEqual(r.max_combo, 11)
        self.assertEqual(r.multiplier(), 1)

    def test_miss_health_and_fail(self):
        r = Rhythm()
        r.start("first_steps")
        r.advance(1.5)
        # Never press: 10 misses empty the health.
        while r.state == "playing":
            r.advance(1.0)
        self.assertEqual(r.state, "failed")
        self.assertEqual(r.counts["miss"], 10)
        self.assertEqual(r.health, 0)
        rec = r.records["first_steps"]
        self.assertEqual(rec["plays"], 1)
        self.assertEqual(rec["best_score"], 0)
        self.assertEqual(r.press(0), UNAVAILABLE)
        self.assertEqual(r.advance(0.1), UNAVAILABLE)

    def test_hold_complete_and_break(self):
        r = Rhythm()
        r.start("first_steps")
        play_perfect(r)
        self.assertEqual(r.state, "finished")
        self.assertEqual(r.holds_done, 1)
        self.assertEqual(r.counts["perfect"], 29)
        self.assertEqual(r.accuracy_bp(), 10000)
        self.assertEqual(r.grade(), "S")
        self.assertTrue(r.full_combo())
        # Same run but release the hold early.
        r2 = Rhythm()
        r2.start("first_steps")
        r2.advance(1.5)
        hold = [n for n in r2.notes
                if n["hold_end"] > 0][0]
        for note in list(r2.notes):
            if note is hold:
                break
            r2.advance(note["time"] - r2.song_time)
            r2.press(note["lane"])
        r2.advance(hold["time"] - r2.song_time)
        r2.press(hold["lane"])
        self.assertEqual(hold["state"], "holding")
        r2.advance(0.2)
        health = r2.health
        self.assertEqual(r2.release(hold["lane"]), OK)
        self.assertEqual(hold["state"], "broken")
        self.assertEqual(r2.holds_broken, 1)
        self.assertEqual(r2.combo, 0)
        self.assertEqual(r2.health, health - 6)
        # Releasing a lane with no hold is a no-op.
        self.assertEqual(r2.release(0), OK)
        self.assertEqual(r2.release(9),
                         INVALID_PARAMETER)

    def test_perfect_all_charts_records(self):
        r = Rhythm()
        for chart_id in ORDER:
            self.assertEqual(r.start(chart_id), OK)
            play_perfect(r)
            self.assertEqual(r.state, "finished",
                             chart_id)
            self.assertEqual(r.grade(), "S", chart_id)
            self.assertTrue(r.full_combo(), chart_id)
            rec = r.records[chart_id]
            self.assertEqual(rec["plays"], 1)
            self.assertEqual(rec["full_combos"], 1)
            self.assertEqual(rec["best_grade"], "S")
            self.assertEqual(rec["best_score"], r.score)
            self.assertLessEqual(r.score,
                                 max_score(chart_id))
        # Replay keeps the best, counts another play.
        r.start("first_steps")
        r.advance(1.5)
        while r.state == "playing":
            r.advance(1.0)
        self.assertEqual(r.state, "failed")
        rec = r.records["first_steps"]
        self.assertEqual(rec["plays"], 2)
        self.assertEqual(rec["full_combos"], 1)
        self.assertGreater(rec["best_score"], 0)

    def test_pause_resume_quit(self):
        r = Rhythm()
        self.assertEqual(r.pause(), UNAVAILABLE)
        r.start("neon_run")
        self.assertEqual(r.pause(), OK)
        self.assertEqual(r.advance(0.1), UNAVAILABLE)
        self.assertEqual(r.resume(), OK)
        self.assertEqual(r.state, "countdown")
        r.advance(1.5)
        r.advance(1.0)
        self.assertEqual(r.pause(), OK)
        snap = r.snapshot()
        self.assertEqual(r.press(0), UNAVAILABLE)
        self.assertEqual(r.snapshot(), snap)
        self.assertEqual(r.resume(), OK)
        self.assertEqual(r.state, "playing")
        self.assertEqual(r.quit_song(), OK)
        self.assertEqual(r.state, "idle")
        self.assertEqual(r.records, {})

    def test_calibration(self):
        r = Rhythm()
        self.assertEqual(r.set_calibration(101),
                         INVALID_PARAMETER)
        self.assertEqual(r.set_calibration(-101),
                         INVALID_PARAMETER)
        self.assertEqual(r.set_calibration(100), OK)
        r.start("first_steps")
        self.assertEqual(r.set_calibration(0),
                         UNAVAILABLE)
        r.advance(1.5)
        # Press 100ms early; +100ms offset lands it
        # exactly on the note.
        r.advance(2.3)
        r.press(0)
        self.assertEqual(r.last, "perfect")
        # Without calibration that press is only good
        # at best (100ms > great window).
        r2 = Rhythm()
        r2.start("first_steps")
        r2.advance(1.5)
        r2.advance(2.3)
        r2.press(0)
        self.assertEqual(r2.last, "good")

    def test_refusals_unchanged(self):
        r = Rhythm()
        r.start("final_encore")
        r.advance(1.5)
        r.advance(1.6)
        snap = r.snapshot()
        self.assertEqual(r.press(4), INVALID_PARAMETER)
        self.assertEqual(r.press(-1),
                         INVALID_PARAMETER)
        self.assertEqual(r.release(4),
                         INVALID_PARAMETER)
        self.assertEqual(r.advance(0),
                         INVALID_PARAMETER)
        self.assertEqual(r.advance(-1),
                         INVALID_PARAMETER)
        self.assertEqual(r.advance(5.1),
                         INVALID_PARAMETER)
        self.assertEqual(r.advance(float("nan")),
                         INVALID_PARAMETER)
        self.assertEqual(r.advance(float("inf")),
                         INVALID_PARAMETER)
        self.assertEqual(r.start("neon_run"),
                         UNAVAILABLE)
        self.assertEqual(r.snapshot(), snap)

    def test_grade_bands(self):
        self.assertEqual(
            [grade(bp) for bp in
             (10000, 9500, 9499, 9000, 8000, 6500,
              5000, 4999, 0)],
            ["S", "S", "A", "A", "B", "C", "D",
             "F", "F"])

    def test_accuracy_mixed(self):
        r = Rhythm()
        r.start("first_steps")
        r.advance(1.5)
        # perfect, great, good, then miss the rest by
        # quitting accuracy is over the whole chart.
        r.advance(2.4)
        r.press(0)
        r.advance(0.6 + 0.07)
        r.press(1)
        r.advance(0.6 - 0.07 + 0.13)
        r.press(2)
        self.assertEqual(r.counts["perfect"], 1)
        self.assertEqual(r.counts["great"], 1)
        self.assertEqual(r.counts["good"], 1)
        # (1 + 0.8 + 0.5) / (29 notes + 1 hold)
        self.assertEqual(r.accuracy_bp(),
                         round(10000 * 2.3 / 30))

    def test_save_validation(self):
        r = Rhythm()
        r.start("first_steps")
        play_perfect(r)
        good_records = copy.deepcopy(r.records)
        r2 = Rhythm()
        self.assertEqual(
            r2.validate_load(25, good_records), OK)
        self.assertEqual(r2.calibration, 25)
        self.assertEqual(r2.records, good_records)
        bad_variants = []
        def variant(mutate):
            recs = copy.deepcopy(good_records)
            mutate(recs)
            bad_variants.append(recs)
        variant(lambda recs: recs.update(nope=dict(
            best_score=0, best_accuracy_bp=0,
            best_grade="F", plays=1, full_combos=0)))
        variant(lambda recs: recs["first_steps"]
                .update(plays=0))
        variant(lambda recs: recs["first_steps"]
                .update(full_combos=2))
        variant(lambda recs: recs["first_steps"]
                .update(best_accuracy_bp=9000))
        variant(lambda recs: recs["first_steps"]
                .update(best_grade="A"))
        variant(lambda recs: recs["first_steps"]
                .update(best_score=10 ** 9))
        variant(lambda recs: recs["first_steps"]
                .update(best_score=-1))
        variant(lambda recs: recs["first_steps"]
                .pop("plays"))
        variant(lambda recs: recs["first_steps"]
                .update(extra=1))
        variant(lambda recs: recs["first_steps"]
                .update(plays="1"))
        for recs in bad_variants:
            before = r2.snapshot()
            self.assertEqual(
                r2.validate_load(0, recs),
                INVALID_DATA)
            self.assertEqual(r2.snapshot(), before)
        self.assertEqual(r2.validate_load(101, {}),
                         INVALID_DATA)
        self.assertEqual(r2.validate_load(0, []),
                         INVALID_DATA)
        # Loading mid-song is refused untouched.
        r2.start("neon_run")
        self.assertEqual(
            r2.validate_load(0, good_records),
            UNAVAILABLE)

    def test_reset(self):
        r = Rhythm()
        r.set_calibration(40)
        r.start("first_steps")
        play_perfect(r)
        self.assertTrue(r.records)
        r.reset()
        self.assertEqual(r.state, "idle")
        self.assertEqual(r.records, {})
        self.assertEqual(r.calibration, 0)
        self.assertEqual(r.restart(), UNAVAILABLE)


if __name__ == "__main__":
    unittest.main()
