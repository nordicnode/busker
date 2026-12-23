import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Rig:
    """Mirror of parallax_rig.gd registration/offset math."""
    MIN_FACTOR = 0.0; MAX_FACTOR = 2.0
    def __init__(self, reference=(576.0, 324.0)):
        self.reference = reference
        self.factors = {}; self.positions = {}
        self.enabled = True; self.last_camera = reference
        self.changed = []
    @staticmethod
    def layer_offset(cam, ref, factor):
        return ((cam[0] - ref[0]) * (1.0 - factor),
                (cam[1] - ref[1]) * (1.0 - factor))
    def _valid(self, factor):
        return math.isfinite(factor) and \
            self.MIN_FACTOR <= factor <= self.MAX_FACTOR
    def _apply(self, layer):
        self.positions[layer] = self.layer_offset(
            self.last_camera, self.reference,
            self.factors[layer]) if self.enabled else (0.0, 0.0)
    def register(self, layer, factor):
        if layer is None or not self._valid(factor):
            return "ERR_INVALID_PARAMETER"
        if layer in self.factors: return "ERR_ALREADY_IN_USE"
        self.factors[layer] = factor; self._apply(layer)
        return "OK"
    def set_factor(self, layer, factor):
        if layer is None or layer not in self.factors \
                or not self._valid(factor):
            return "ERR_INVALID_PARAMETER"
        if self.factors[layer] == factor: return "OK"
        self.factors[layer] = factor; self._apply(layer)
        self.changed.append((layer, factor)); return "OK"
    def set_enabled(self, enabled):
        self.enabled = enabled
        for layer in self.factors: self._apply(layer)
    def update(self, cam):
        if not all(math.isfinite(v) for v in cam):
            return "ERR_INVALID_PARAMETER"
        self.last_camera = cam
        for layer in self.factors: self._apply(layer)
        return "OK"
    def demo(self):
        for name, f in [("Sky", 0.1), ("Mountains", 0.3),
                        ("Hills", 0.6), ("Foreground", 1.2)]:
            assert self.register(name, f) == "OK"
        return self

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "main.gd", "main.tscn", "parallax_rig.gd",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_parallax.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name,
                    {"secret.gd", ".env", "ignored.gd", "Player.cs"})
    def test_project(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('run/main_scene="res://main.tscn"', t)
        # jump Space, toggle_parallax P
        for code in (32, 80):
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_rig_shape(self):
        r = (ROOT / "parallax_rig.gd").read_text()
        for s in ["extends Node2D", "signal factor_changed",
                  "func register_layer", "func set_factor",
                  "func set_parallax_enabled",
                  "func update_layers", "func layer_offset",
                  "ERR_INVALID_PARAMETER", "ERR_ALREADY_IN_USE",
                  "reference_position",
                  "register_layer($Sky, 0.1)",
                  "register_layer($Mountains, 0.3)",
                  "register_layer($Hills, 0.6)",
                  "register_layer($Foreground, 1.2)"]:
            self.assertIn(s, r)
        m = (ROOT / "main.gd").read_text()
        for s in ["toggle_parallax", "update_layers",
                  "CAMERA_MIN_X", "CAMERA_MAX_X"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_PARALLAX_PASS", e)
        self.assertIn("SAMPLE_PARALLAX_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="ParallaxRig" type="Node2D"',
                  'name="Sky" type="Node2D" parent="ParallaxRig"',
                  'name="Mountains" type="Node2D"',
                  'name="Hills" type="Node2D"',
                  'name="Foreground" type="Node2D"',
                  'name="Player" type="CharacterBody2D"',
                  'groups=["player"]',
                  'name="Camera2D" type="Camera2D"',
                  'name="HUD" type="CanvasLayer"']:
            self.assertIn(s, t)
        # Far layers behind the world, foreground in front.
        for z in ("z_index = -30", "z_index = -20",
                  "z_index = -10", "z_index = 10"):
            self.assertIn(z, t)

class Mirror(unittest.TestCase):
    def test_offset_zero_at_reference(self):
        r = Rig().demo(); r.update((576.0, 324.0))
        for name in r.factors:
            self.assertEqual(r.positions[name], (0.0, 0.0))
    def test_offset_scales_with_one_minus_factor(self):
        r = Rig().demo(); r.update((1576.0, 324.0))  # cam +1000
        self.assertAlmostEqual(r.positions["Sky"][0], 900.0)
        self.assertAlmostEqual(r.positions["Mountains"][0], 700.0)
        self.assertAlmostEqual(r.positions["Hills"][0], 400.0)
        self.assertAlmostEqual(r.positions["Foreground"][0], -200.0)
    def test_factor_zero_fixed_factor_one_world_locked(self):
        r = Rig(); r.register("fixed", 0.0); r.register("world", 1.0)
        r.update((1576.0, 424.0))
        self.assertEqual(r.positions["fixed"], (1000.0, 100.0))
        self.assertEqual(r.positions["world"], (0.0, 0.0))
    def test_screen_speed_equals_factor(self):
        # Content authored at x appears at x + offset - cam;
        # moving the camera by d moves it on screen by -factor*d.
        for factor in (0.0, 0.1, 0.6, 1.0, 1.2, 2.0):
            off1 = Rig.layer_offset((576, 324), (576, 324), factor)
            off2 = Rig.layer_offset((1576, 324), (576, 324), factor)
            screen_delta = (off2[0] - 1576) - (off1[0] - 576)
            self.assertAlmostEqual(screen_delta, -factor * 1000)
    def test_farther_layers_offset_more(self):
        r = Rig().demo(); r.update((2880.0, 324.0))  # camera max
        xs = [r.positions[n][0] for n in
              ("Sky", "Mountains", "Hills", "Foreground")]
        self.assertEqual(xs, sorted(xs, reverse=True))
        self.assertAlmostEqual(xs[0], 2304 * 0.9)
        self.assertAlmostEqual(xs[-1], 2304 * -0.2)
    def test_toggle_off_zeroes_and_on_restores(self):
        r = Rig().demo(); r.update((1576.0, 324.0))
        r.set_enabled(False)
        for name in r.factors:
            self.assertEqual(r.positions[name], (0.0, 0.0))
        r.update((2000.0, 324.0))  # still zero while off
        self.assertEqual(r.positions["Sky"], (0.0, 0.0))
        r.set_enabled(True)  # reapplies at last camera
        self.assertAlmostEqual(r.positions["Sky"][0], 1424 * 0.9)
    def test_register_refusals_change_nothing(self):
        r = Rig().demo(); r.update((1576.0, 324.0))
        before = dict(r.positions)
        self.assertEqual(r.register(None, 0.5),
                         "ERR_INVALID_PARAMETER")
        for bad in (-0.1, 2.1, math.nan, math.inf):
            self.assertEqual(r.register("new", bad),
                             "ERR_INVALID_PARAMETER")
        self.assertEqual(r.register("Sky", 0.5),
                         "ERR_ALREADY_IN_USE")
        self.assertEqual(r.factors["Sky"], 0.1)
        self.assertEqual(r.positions, before)
        self.assertEqual(len(r.factors), 4)
    def test_factor_bounds_accepted(self):
        r = Rig()
        self.assertEqual(r.register("a", 0.0), "OK")
        self.assertEqual(r.register("b", 2.0), "OK")
    def test_set_factor_retunes_and_signals_once(self):
        r = Rig().demo(); r.update((1576.0, 324.0))
        self.assertEqual(r.set_factor("Hills", 0.5), "OK")
        self.assertAlmostEqual(r.positions["Hills"][0], 500.0)
        self.assertEqual(r.changed, [("Hills", 0.5)])
        self.assertEqual(r.set_factor("Hills", 0.5), "OK")  # no-op
        self.assertEqual(len(r.changed), 1)
    def test_set_factor_refusals_change_nothing(self):
        r = Rig().demo(); r.update((1576.0, 324.0))
        for layer, bad in [(None, 0.5), ("nope", 0.5),
                           ("Sky", -1), ("Sky", math.nan)]:
            self.assertEqual(r.set_factor(layer, bad),
                             "ERR_INVALID_PARAMETER")
        self.assertEqual(r.factors["Sky"], 0.1)
        self.assertAlmostEqual(r.positions["Sky"][0], 900.0)
        self.assertEqual(r.changed, [])
    def test_nonfinite_camera_refused(self):
        r = Rig().demo(); r.update((1576.0, 324.0))
        for bad in [(math.nan, 324), (576, math.inf)]:
            self.assertEqual(r.update(bad), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.last_camera, (1576.0, 324.0))
        self.assertAlmostEqual(r.positions["Sky"][0], 900.0)

if __name__ == "__main__":
    unittest.main()
