import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE = 0, 2
INVALID_DATA, INVALID_PARAMETER = 30, 31
GCD, MAX_HASTE, MAX_DELTA = 1.0, 2.0, 5.0
EPS = 1e-9
ORDER = ["dash", "fireball", "heal", "blink"]
ABILITIES = {
    "dash": dict(title="Dash", cooldown=3.0,
                 charges=2),
    "fireball": dict(title="Fireball",
                     cooldown=6.0, charges=1),
    "heal": dict(title="Heal", cooldown=12.0,
                 charges=1),
    "blink": dict(title="Blink", cooldown=5.0,
                  charges=3),
}


class Cooldown:
    """Python mirror of cooldown.gd."""

    def __init__(self):
        self.log = []
        self.reset()

    def reset(self):
        self._charges = {
            a: ABILITIES[a]["charges"]
            for a in ORDER}
        self._timer = {a: 0.0 for a in ORDER}
        self._gcd = 0.0
        self._gcd_source = ""
        self._haste = 0.0

    def charges(self, a):
        return self._charges.get(a, -1)

    def remaining(self, a):
        if a not in ABILITIES:
            return -1.0
        return self._timer[a] / (1.0 + self._haste)

    def remaining_fraction(self, a):
        if a not in ABILITIES:
            return -1.0
        if self._charges[a] >= \
                ABILITIES[a]["charges"]:
            return 0.0
        return min(max(self._timer[a]
                       / ABILITIES[a]["cooldown"],
                       0.0), 1.0)

    def gcd_remaining(self):
        return self._gcd / (1.0 + self._haste)

    def is_ready(self, a):
        if a not in ABILITIES:
            return False
        if self._charges[a] < 1:
            return False
        return not (self._gcd > EPS
                    and self._gcd_source != a)

    def set_haste(self, value):
        if math.isnan(value) or value < 0.0 \
                or value > MAX_HASTE:
            return INVALID_PARAMETER
        if abs(value - self._haste) <= EPS:
            return OK
        self._haste = value
        self.log.append("haste:%s" % value)
        return OK

    def use(self, a):
        if a not in ABILITIES:
            return INVALID_PARAMETER
        if self._gcd > EPS \
                and self._gcd_source != a:
            return UNAVAILABLE
        if self._charges[a] < 1:
            return UNAVAILABLE
        self._charges[a] -= 1
        if self._timer[a] <= EPS:
            self._timer[a] = \
                ABILITIES[a]["cooldown"]
        self._gcd = GCD
        self._gcd_source = a
        self.log.append("used:" + a)
        return OK

    def advance(self, delta):
        if math.isnan(delta) or delta <= 0.0 \
                or delta > MAX_DELTA:
            return INVALID_PARAMETER
        scaled = delta * (1.0 + self._haste)
        if self._gcd > EPS:
            self._gcd -= scaled
            if self._gcd <= EPS:
                self._gcd = 0.0
                self._gcd_source = ""
                self.log.append("gcd_done")
        for a in ORDER:
            timer = self._timer[a]
            if timer <= EPS:
                continue
            timer -= scaled
            full = ABILITIES[a]["charges"]
            cd = ABILITIES[a]["cooldown"]
            while timer <= EPS \
                    and self._charges[a] < full:
                was_empty = self._charges[a] < 1
                self._charges[a] += 1
                self.log.append(
                    "charge:%s:%d"
                    % (a, self._charges[a]))
                if was_empty:
                    self.log.append("ready:" + a)
                timer = timer + cd \
                    if self._charges[a] < full \
                    else 0.0
            if self._charges[a] >= full:
                timer = 0.0
            self._timer[a] = max(timer, 0.0)
        return OK


class TestCooldown(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file()
            and "__pycache__" not in p.parts
            and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "cooldown.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_cooldown.py"])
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
        self.assertIn("reset_cooldowns", project)
        self.assertIn('"physical_keycode":82',
                      project)
        self.assertNotIn("[autoload]", project)
        self.assertIn("config_version=5", project)

    def test_source_shape(self):
        src = (ROOT / "cooldown.gd").read_text()
        self.assertIn("extends RefCounted", src)
        self.assertNotIn("randf", src)
        self.assertNotIn(":=", src.replace(
            "const GCD_SECONDS :=",
            "").replace("const MAX_HASTE :=", "")
            .replace("const MAX_DELTA :=", "")
            .replace("const EPSILON :=", "")
            .replace("const ABILITY_ORDER :=", "")
            .replace("const ABILITIES :=", ""))
        for token in ("GCD_SECONDS := 1.0",
                      "validate_abilities",
                      "ability_ready",
                      "remaining_fraction"):
            self.assertIn(token, src)
        engine = (ROOT / "tests/engine_test.gd") \
            .read_text()
        self.assertIn("SAMPLE_COOLDOWN_PASS",
                      engine)
        self.assertIn("SAMPLE_COOLDOWN_FAIL",
                      engine)

    def test_defaults_full(self):
        c = Cooldown()
        self.assertEqual(
            [c.charges(a) for a in ORDER],
            [2, 1, 1, 3])
        self.assertTrue(all(c.is_ready(a)
                            for a in ORDER))
        self.assertEqual(c.gcd_remaining(), 0.0)
        self.assertEqual(c.charges("nope"), -1)
        self.assertEqual(c.remaining("nope"), -1.0)

    def test_use_and_gcd_blocks_others(self):
        c = Cooldown()
        self.assertEqual(c.use("dash"), OK)
        self.assertEqual(c.charges("dash"), 1)
        self.assertAlmostEqual(c.remaining("dash"),
                               3.0)
        self.assertAlmostEqual(
            c.remaining_fraction("dash"), 1.0)
        self.assertEqual(c.use("fireball"),
                         UNAVAILABLE)
        self.assertEqual(c.charges("fireball"), 1)
        self.assertFalse(c.is_ready("fireball"))
        self.assertTrue(c.is_ready("dash"))

    def test_self_chains_then_empty(self):
        c = Cooldown()
        c.use("dash")
        self.assertEqual(c.use("dash"), OK)
        self.assertEqual(c.charges("dash"), 0)
        self.assertEqual(c.use("dash"),
                         UNAVAILABLE)
        self.assertEqual(c.use("nope"),
                         INVALID_PARAMETER)

    def test_exact_timing_and_refill_order(self):
        c = Cooldown()
        c.use("dash")
        c.use("dash")
        c.advance(1.0)
        self.assertEqual(c.gcd_remaining(), 0.0)
        self.assertIn("gcd_done", c.log)
        self.assertEqual(c.use("fireball"), OK)
        c.advance(2.0)
        self.assertEqual(c.charges("dash"), 1)
        self.assertIn("charge:dash:1", c.log)
        self.assertIn("ready:dash", c.log)
        self.assertAlmostEqual(c.remaining("dash"),
                               3.0)
        c.advance(3.0)
        self.assertEqual(c.charges("dash"), 2)
        self.assertEqual(c.remaining("dash"), 0.0)
        self.assertEqual(c.charges("fireball"), 0)
        c.advance(1.0)
        self.assertEqual(c.charges("fireball"), 1)

    def test_fraction_mid_recharge(self):
        c = Cooldown()
        c.use("fireball")
        c.advance(1.5)
        self.assertAlmostEqual(
            c.remaining("fireball"), 4.5)
        self.assertAlmostEqual(
            c.remaining_fraction("fireball"), 0.75)

    def test_haste_scales_all(self):
        c = Cooldown()
        self.assertEqual(c.set_haste(1.0), OK)
        c.use("heal")
        self.assertAlmostEqual(c.remaining("heal"),
                               6.0)
        c.advance(0.5)
        self.assertEqual(c.gcd_remaining(), 0.0)
        c.advance(5.0)
        c.advance(0.5)
        self.assertEqual(c.charges("heal"), 1)

    def test_haste_mid_recharge(self):
        c = Cooldown()
        c.use("heal")
        c.advance(5.0)
        c.advance(1.0)
        self.assertAlmostEqual(c.remaining("heal"),
                               6.0)
        c.set_haste(1.0)
        self.assertAlmostEqual(c.remaining("heal"),
                               3.0)
        c.advance(3.0)
        self.assertEqual(c.charges("heal"), 1)

    def test_refusals_unchanged(self):
        c = Cooldown()
        c.use("dash")
        before = (dict(c._charges),
                  dict(c._timer), c._gcd,
                  c._gcd_source, c._haste,
                  list(c.log))
        self.assertEqual(c.use("heal"),
                         UNAVAILABLE)
        self.assertEqual(c.set_haste(-0.1),
                         INVALID_PARAMETER)
        self.assertEqual(c.set_haste(2.1),
                         INVALID_PARAMETER)
        self.assertEqual(c.set_haste(
            float("nan")), INVALID_PARAMETER)
        self.assertEqual(c.advance(0.0),
                         INVALID_PARAMETER)
        self.assertEqual(c.advance(-1.0),
                         INVALID_PARAMETER)
        self.assertEqual(c.advance(5.1),
                         INVALID_PARAMETER)
        after = (dict(c._charges), dict(c._timer),
                 c._gcd, c._gcd_source, c._haste,
                 list(c.log))
        self.assertEqual(before, after)

    def test_overshoot_carries(self):
        c = Cooldown()
        for _ in range(3):
            self.assertEqual(c.use("blink"), OK)
        c.advance(5.0)
        self.assertEqual(c.charges("blink"), 1)
        self.assertAlmostEqual(
            c.remaining("blink"), 5.0)
        c.advance(4.0)
        self.assertAlmostEqual(
            c.remaining("blink"), 1.0)
        c.advance(2.0)
        # 1s finishes charge 2, 1s into charge 3.
        self.assertEqual(c.charges("blink"), 2)
        self.assertAlmostEqual(
            c.remaining("blink"), 4.0)

    def test_ready_signal_once_per_empty(self):
        c = Cooldown()
        c.use("fireball")
        c.advance(5.0)
        c.advance(1.0)
        c.advance(1.0)
        self.assertEqual(
            c.log.count("ready:fireball"), 1)
        self.assertEqual(
            c.log.count("charge:fireball:1"), 1)

    def test_reset(self):
        c = Cooldown()
        c.set_haste(0.5)
        c.use("dash")
        c.use("dash")
        c.reset()
        self.assertEqual(c.charges("dash"), 2)
        self.assertEqual(c.gcd_remaining(), 0.0)
        self.assertEqual(c._haste, 0.0)
        self.assertTrue(c.is_ready("heal"))


if __name__ == "__main__":
    unittest.main()
