import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
FILE_NOT_FOUND = 7
MAX_DELTA, EPS = 30.0, 1e-9
ENEMIES = {"grunt": 10, "runner": 15,
           "spitter": 25, "brute": 40}
WAVES = [
    dict(budget=60, allowed=["grunt"],
         interval=1.0, points=2,
         intermission=0.0),
    dict(budget=120,
         allowed=["grunt", "runner"],
         interval=0.8, points=3,
         intermission=5.0),
    dict(budget=200,
         allowed=["grunt", "runner", "spitter"],
         interval=0.7, points=3,
         intermission=5.0),
    dict(budget=320,
         allowed=["grunt", "runner", "spitter",
                  "brute"],
         interval=0.6, points=4,
         intermission=6.0),
    dict(budget=500,
         allowed=["grunt", "runner", "spitter",
                  "brute"],
         interval=0.5, points=4,
         intermission=6.0),
]


def composition_order(n):
    if n < 1 or n > len(WAVES):
        return []
    budget = WAVES[n - 1]["budget"]
    order, bought = [], True
    while bought:
        bought = False
        for e in WAVES[n - 1]["allowed"]:
            if ENEMIES[e] <= budget:
                budget -= ENEMIES[e]
                order.append(e)
                bought = True
    return order


class Wave:
    """Python mirror of wave.gd."""

    def __init__(self):
        self.log = []
        self.best_wave = 0
        self.best_score = 0
        self.reset()

    def reset(self):
        self.state = "idle"
        self.wave = 0
        self.queue = []
        self.spawn_timer = 0.0
        self.spawned_in_wave = 0
        self.alive = 0
        self.spawned_total = 0
        self.killed_total = 0
        self.score = 0
        self.intermission = 0.0

    def start(self):
        if self.state != "idle":
            return UNAVAILABLE
        self.score = self.alive = 0
        self.spawned_total = self.killed_total = 0
        self._begin(1)
        return OK

    def call_early(self):
        if self.state != "intermission":
            return UNAVAILABLE
        bonus = math.ceil(self.intermission) * 10
        self.score += bonus
        self.log.append("early:%d" % bonus)
        self._begin(self.wave + 1)
        return OK

    def notify_spawned(self):
        if self.state != "active":
            return UNAVAILABLE
        self.alive += 1
        self.spawned_total += 1
        return OK

    def notify_death(self):
        if self.state != "active" \
                or self.alive < 1:
            return UNAVAILABLE
        self.alive -= 1
        self.killed_total += 1
        self.log.append("died:%d" % self.alive)
        self._check_clear()
        return OK

    def advance(self, delta):
        if math.isnan(delta) or delta <= 0.0 \
                or delta > MAX_DELTA:
            return INVALID_PARAMETER
        left = delta
        while left > EPS:
            if self.state == "intermission":
                step = min(left, self.intermission)
                self.intermission -= step
                left -= step
                if self.intermission <= EPS:
                    self.intermission = 0.0
                    self._begin(self.wave + 1)
            elif self.state == "active" \
                    and self.queue:
                step = min(left, self.spawn_timer)
                self.spawn_timer -= step
                left -= step
                if self.spawn_timer <= EPS:
                    self._spawn_next()
            else:
                break
        return OK

    def _begin(self, n):
        self.wave = n
        self.queue = composition_order(n)
        self.spawned_in_wave = 0
        self.state = "active"
        self.intermission = 0.0
        self.best_wave = max(self.best_wave, n)
        self.log.append("started:%d" % n)
        self._spawn_next()

    def _spawn_next(self):
        if not self.queue:
            return
        enemy = self.queue.pop(0)
        point = self.spawned_in_wave \
            % WAVES[self.wave - 1]["points"]
        self.spawned_in_wave += 1
        self.alive += 1
        self.spawned_total += 1
        self.spawn_timer = \
            WAVES[self.wave - 1]["interval"] \
            if self.queue else 0.0
        self.log.append("spawn:%d:%s:%d"
                        % (self.wave, enemy, point))

    def _check_clear(self):
        if self.state != "active" or self.queue \
                or self.alive > 0:
            return
        cleared = self.wave
        self.log.append("cleared:%d" % cleared)
        if cleared >= len(WAVES):
            self.state = "finished"
            self.best_score = max(self.best_score,
                                  self.score)
            self.log.append("all:%d" % self.score)
        else:
            self.state = "intermission"
            self.intermission = \
                WAVES[cleared]["intermission"]
            self.log.append(
                "intermission:%d" % (cleared + 1))

    def save_data(self):
        return dict(best_wave=self.best_wave,
                    best_score=self.best_score)

    def load_data(self, data):
        if set(data) != {"best_wave",
                         "best_score"}:
            return INVALID_DATA
        bw, bs = data["best_wave"], \
            data["best_score"]
        if type(bw) is not int \
                or type(bs) is not int \
                or not 0 <= bw <= len(WAVES) \
                or bs < 0:
            return INVALID_DATA
        self.best_wave, self.best_score = bw, bs
        return OK


def clear_active(w):
    guard = 0
    while w.state == "active":
        guard += 1
        assert guard < 1000
        if w.queue:
            w.advance(30.0)
        while w.alive > 0:
            w.notify_death()


class TestWave(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file()
            and "__pycache__" not in p.parts
            and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "main.gd", "main.tscn",
            "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_wave.py",
            "wave.gd"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertNotIn(b"uid" + b"://",
                             data, rel)
            for trap in (".env", "secret",
                         "ignored"):
                self.assertNotIn(trap, rel)

    def test_inputmap_no_autoload(self):
        project = (ROOT / "project.godot") \
            .read_text()
        self.assertIn("start_wave", project)
        self.assertIn('"physical_keycode":32',
                      project)
        self.assertNotIn("[autoload]", project)
        self.assertIn("config_version=5", project)

    def test_source_shape(self):
        src = (ROOT / "wave.gd").read_text()
        self.assertIn("extends RefCounted", src)
        self.assertNotIn("randf", src)
        self.assertNotIn("randi", src)
        for token in ("validate_waves",
                      "composition_order",
                      "spawn_requested",
                      "ERR_INVALID_DATA",
                      "ConfigFile"):
            self.assertIn(token, src)
        engine = (ROOT / "tests/engine_test.gd") \
            .read_text()
        self.assertIn("SAMPLE_WAVE_PASS", engine)
        self.assertIn("SAMPLE_WAVE_FAIL", engine)

    def test_composition_exact(self):
        counts = []
        for n in range(1, 6):
            order = composition_order(n)
            counts.append(len(order))
            self.assertEqual(
                sum(ENEMIES[e] for e in order),
                WAVES[n - 1]["budget"])
        self.assertEqual(counts,
                         [6, 10, 12, 15, 23])
        self.assertEqual(composition_order(2), [
            "grunt", "runner"] * 4
            + ["grunt", "grunt"])
        self.assertEqual(composition_order(0), [])
        self.assertEqual(composition_order(6), [])

    def test_start_first_spawn_immediate(self):
        w = Wave()
        self.assertEqual(w.state, "idle")
        self.assertEqual(w.start(), OK)
        self.assertEqual((w.wave, w.alive,
                          len(w.queue)), (1, 1, 5))
        self.assertIn("spawn:1:grunt:0", w.log)

    def test_spawn_schedule_and_points(self):
        w = Wave()
        w.start()
        w.advance(0.5)
        self.assertEqual(w.alive, 1)
        w.advance(0.5)
        self.assertEqual(w.alive, 2)
        self.assertIn("spawn:1:grunt:1", w.log)
        w.advance(10.0)
        self.assertEqual((w.alive, len(w.queue)),
                         (6, 0))
        points = [e.rsplit(":", 1)[1]
                  for e in w.log
                  if e.startswith("spawn:")]
        self.assertEqual(points,
                         ["0", "1", "0", "1",
                          "0", "1"])

    def test_clear_needs_queue_and_alive(self):
        w = Wave()
        w.start()
        w.notify_death()
        self.assertEqual(w.state, "active")
        w.advance(30.0)
        for _ in range(4):
            w.notify_death()
        self.assertEqual(w.state, "active")
        w.notify_death()
        self.assertEqual(w.state, "intermission")
        self.assertAlmostEqual(w.intermission,
                               5.0)
        self.assertIn("cleared:1", w.log)

    def test_early_call_bonus(self):
        w = Wave()
        w.start()
        clear_active(w)
        w.advance(2.0)
        self.assertEqual(w.call_early(), OK)
        self.assertEqual(w.score, 30)
        self.assertEqual(w.wave, 2)
        self.assertEqual((w.alive, len(w.queue)),
                         (1, 9))

    def test_intermission_auto_start(self):
        w = Wave()
        w.start()
        clear_active(w)
        w.advance(4.0)
        self.assertEqual(w.state, "intermission")
        w.advance(1.0)
        self.assertEqual((w.state, w.wave),
                         ("active", 2))
        self.assertEqual(w.score, 0)

    def test_summon_blocks_clear(self):
        w = Wave()
        w.start()
        self.assertEqual(w.notify_spawned(), OK)
        w.advance(30.0)
        while w.alive > 1:
            w.notify_death()
        self.assertEqual(w.state, "active")
        w.notify_death()
        self.assertEqual(w.state, "intermission")
        self.assertEqual(w.spawned_total, 7)
        self.assertEqual(w.killed_total, 7)

    def test_full_run_all_clear_once(self):
        w = Wave()
        w.start()
        clear_active(w)
        w.advance(2.0)
        w.call_early()
        guard = 0
        while w.state != "finished":
            guard += 1
            self.assertLess(guard, 100)
            if w.state == "intermission":
                w.advance(30.0)
            else:
                clear_active(w)
        self.assertEqual(w.log.count("all:30"), 1)
        self.assertEqual(w.best_wave, 5)
        self.assertEqual(w.best_score, 30)
        self.assertEqual(w.spawned_total, 66)
        self.assertEqual(w.killed_total, 66)
        for n in range(1, 6):
            self.assertEqual(
                w.log.count("cleared:%d" % n), 1)

    def test_refusals_unchanged(self):
        w = Wave()
        self.assertEqual(w.notify_death(),
                         UNAVAILABLE)
        self.assertEqual(w.call_early(),
                         UNAVAILABLE)
        self.assertEqual(w.notify_spawned(),
                         UNAVAILABLE)
        w.start()
        before = (w.state, w.wave, list(w.queue),
                  w.alive, w.score, list(w.log))
        self.assertEqual(w.start(), UNAVAILABLE)
        self.assertEqual(w.call_early(),
                         UNAVAILABLE)
        self.assertEqual(w.advance(0.0),
                         INVALID_PARAMETER)
        self.assertEqual(w.advance(30.1),
                         INVALID_PARAMETER)
        self.assertEqual(w.advance(float("nan")),
                         INVALID_PARAMETER)
        after = (w.state, w.wave, list(w.queue),
                 w.alive, w.score, list(w.log))
        self.assertEqual(before, after)

    def test_death_refused_at_zero_alive(self):
        w = Wave()
        w.start()
        w.notify_death()
        self.assertEqual(w.alive, 0)
        self.assertEqual(w.notify_death(),
                         UNAVAILABLE)
        self.assertEqual(w.killed_total, 1)

    def test_persistence_validation(self):
        w = Wave()
        w.best_wave, w.best_score = 5, 30
        data = w.save_data()
        fresh = Wave()
        self.assertEqual(fresh.load_data(data), OK)
        self.assertEqual(
            (fresh.best_wave, fresh.best_score),
            (5, 30))
        for bad in (dict(best_wave=99,
                         best_score=30),
                    dict(best_wave=5),
                    dict(best_wave=5, best_score=30,
                         extra=1),
                    dict(best_wave="5",
                         best_score=30),
                    dict(best_wave=True,
                         best_score=30),
                    dict(best_wave=5,
                         best_score=-1)):
            self.assertEqual(fresh.load_data(bad),
                             INVALID_DATA)
            self.assertEqual(fresh.best_wave, 5)

    def test_reset_keeps_records(self):
        w = Wave()
        w.start()
        clear_active(w)
        w.reset()
        self.assertEqual(w.state, "idle")
        self.assertEqual(w.best_wave, 1)
        self.assertEqual(w.start(), OK)
        self.assertEqual(w.wave, 1)


if __name__ == "__main__":
    unittest.main()
