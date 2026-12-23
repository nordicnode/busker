import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

def clamp(v, lo, hi): return max(lo, min(hi, v))

class Rig:
    """Mirror of camera_rig.gd follow/shake/zoom math."""
    DEADZONE = (64.0, 48.0); SMOOTH_RATE = 5.0
    LOOKAHEAD_TIME = 0.35; MAX_LOOKAHEAD = 160.0
    MAX_SHAKE = 24.0; TRAUMA_DECAY = 1.6
    MIN_ZOOM = 0.5; MAX_ZOOM = 2.0
    def __init__(self, limits=(0, 0, 3456, 648), view=(1152, 648)):
        self.limits, self.view = limits, view
        self.pos = (576.0, 324.0); self.offset = (0.0, 0.0)
        self.target = None; self.target_vel = (0.0, 0.0)
        self.smoothing = True; self.trauma = 0.0
        self.zoom_level = 1.0; self.shake_time = 0.0
        self.finished = 0
    def set_target(self, pos):
        if pos is None: return "ERR_INVALID_PARAMETER"
        self.target = pos; return "OK"
    def desired(self):
        look = clamp(self.target_vel[0] * self.LOOKAHEAD_TIME,
                     -self.MAX_LOOKAHEAD, self.MAX_LOOKAHEAD)
        return (self.target[0] + look, self.target[1])
    def clamp_centre(self, c):
        lx, ly, lw, lh = self.limits
        hx = self.view[0] / (2 * self.zoom_level)
        hy = self.view[1] / (2 * self.zoom_level)
        x = lx + lw / 2 if lx + hx > lx + lw - hx \
            else clamp(c[0], lx + hx, lx + lw - hx)
        y = ly + lh / 2 if ly + hy > ly + lh - hy \
            else clamp(c[1], ly + hy, ly + lh - hy)
        return (x, y)
    def snap(self):
        if self.target is None: return "ERR_UNAVAILABLE"
        self.pos = self.clamp_centre(self.desired()); return "OK"
    def add_trauma(self, amount):
        if not math.isfinite(amount) or amount <= 0:
            return "ERR_INVALID_PARAMETER"
        self.trauma = clamp(self.trauma + amount, 0.0, 1.0)
        return "OK"
    def set_zoom(self, level):
        if not math.isfinite(level) or level <= 0:
            return "ERR_INVALID_PARAMETER"
        self.zoom_level = clamp(level, self.MIN_ZOOM, self.MAX_ZOOM)
        self.pos = self.clamp_centre(self.pos); return "OK"
    def update(self, delta):
        if self.target is None or not math.isfinite(delta) \
                or delta <= 0:
            return
        d = self.desired(); goal = list(self.pos)
        for axis in (0, 1):
            diff = d[axis] - self.pos[axis]
            if diff > self.DEADZONE[axis]:
                goal[axis] = d[axis] - self.DEADZONE[axis]
            elif diff < -self.DEADZONE[axis]:
                goal[axis] = d[axis] + self.DEADZONE[axis]
        if self.smoothing:
            w = 1 - math.exp(-self.SMOOTH_RATE * delta)
            self.pos = tuple(p + (g - p) * w
                             for p, g in zip(self.pos, goal))
        else:
            self.pos = tuple(goal)
        self.pos = self.clamp_centre(self.pos)
        self._shake(delta)
    def _shake(self, delta):
        if self.trauma <= 0:
            self.offset = (0.0, 0.0); return
        self.shake_time += delta
        self.trauma = max(self.trauma - self.TRAUMA_DECAY * delta, 0.0)
        s = self.MAX_SHAKE * self.trauma ** 2
        self.offset = (math.sin(self.shake_time * 127.1) * s,
                       math.cos(self.shake_time * 311.7) * s)
        if self.trauma == 0:
            self.offset = (0.0, 0.0); self.finished += 1

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md",
            "camera_rig.gd", "main.gd", "main.tscn", "project.godot",
            "tests/engine_test.gd", "tests/test_sample_camera.py"]))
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
        # jump Space, shake S, toggle T, zoom_out Q, zoom_in E
        for code in (32, 83, 84, 81, 69):
            self.assertIn(f'"physical_keycode":{code}', t)
        self.assertNotIn("[autoload]", t)
    def test_rig_shape(self):
        r = (ROOT / "camera_rig.gd").read_text()
        for s in ["extends Camera2D", "signal shake_finished",
                  "func set_target", "func desired_position",
                  "func snap_to_target", "func add_trauma",
                  "func set_zoom_level", "func update_camera",
                  "ERR_INVALID_PARAMETER", "ERR_UNAVAILABLE",
                  "world_limits", "exp(-SMOOTH_RATE"]:
            self.assertIn(s, r)
        m = (ROOT / "main.gd").read_text()
        for s in ["set_target($Player)", "snap_to_target()",
                  "add_trauma(0.6)", "toggle_smoothing",
                  "zoom_in", "zoom_out"]:
            self.assertIn(s, m)
        e = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_CAMERA_PASS", e)
        self.assertIn("SAMPLE_CAMERA_FAIL", e)
    def test_scene_shape(self):
        t = (ROOT / "main.tscn").read_text()
        for s in ['name="Player" type="CharacterBody2D"',
                  'groups=["player"]',
                  'name="CameraRig" type="Camera2D"',
                  'name="HUD" type="CanvasLayer"',
                  'name="WallLeft" type="StaticBody2D"',
                  'name="WallRight" type="StaticBody2D"']:
            self.assertIn(s, t)

class Mirror(unittest.TestCase):
    def rig_at(self, cam, target, vel=(0.0, 0.0)):
        r = Rig(); r.pos = cam; r.set_target(target)
        r.target_vel = vel; return r
    def test_snap_clamped_to_limits(self):
        r = self.rig_at((0, 0), (100, 536)); self.assertEqual(r.snap(), "OK")
        self.assertEqual(r.pos, (576.0, 324.0))  # left limit
        r.set_target((3400, 536)); r.snap()
        self.assertEqual(r.pos, (2880.0, 324.0))  # right limit
    def test_snap_without_target_refused(self):
        r = Rig(); self.assertEqual(r.snap(), "ERR_UNAVAILABLE")
        self.assertEqual(r.pos, (576.0, 324.0))
    def test_null_target_refused(self):
        r = self.rig_at((576, 324), (100, 536))
        self.assertEqual(r.set_target(None), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.target, (100, 536))
    def test_lookahead_capped(self):
        r = self.rig_at((1000, 324), (1500, 536), vel=(300, 0))
        self.assertAlmostEqual(r.desired()[0], 1605.0)  # 300 * 0.35
        r.target_vel = (10000, 0)
        self.assertAlmostEqual(r.desired()[0], 1660.0)  # cap 160
        r.target_vel = (-10000, 0)
        self.assertAlmostEqual(r.desired()[0], 1340.0)
    def test_deadzone_holds_then_edge(self):
        r = self.rig_at((1000, 324), (1030, 536)); r.smoothing = False
        r.update(0.016); self.assertEqual(r.pos[0], 1000.0)
        r.set_target((2000, 536)); r.update(0.016)
        self.assertEqual(r.pos[0], 1936.0)  # desired - deadzone
        r.set_target((1500, 536)); r.update(0.016)
        self.assertEqual(r.pos[0], 1564.0)  # desired + deadzone
    def test_smoothing_converges_no_overshoot(self):
        r = self.rig_at((1000, 324), (2000, 536))
        prev = r.pos[0]
        for _ in range(240):
            r.update(1 / 60)
            self.assertGreaterEqual(r.pos[0], prev)
            self.assertLessEqual(r.pos[0], 1936.0)
            prev = r.pos[0]
        self.assertAlmostEqual(r.pos[0], 1936.0, delta=1.0)
    def test_delta_guard(self):
        r = self.rig_at((1000, 324), (2000, 536))
        for bad in (0, -0.016, math.nan, math.inf):
            r.update(bad); self.assertEqual(r.pos, (1000, 324))
    def test_shake_clamp_refuse_decay(self):
        r = self.rig_at((1000, 324), (1000, 536))
        for bad in (0, -1, math.nan, math.inf):
            self.assertEqual(r.add_trauma(bad), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.trauma, 0.0)
        r.add_trauma(0.6); r.add_trauma(0.6)
        self.assertEqual(r.trauma, 1.0)  # clamped
        r.update(0.016); self.assertNotEqual(r.offset, (0.0, 0.0))
        for _ in range(120): r.update(0.016)
        self.assertEqual((r.trauma, r.offset, r.finished),
                         (0.0, (0.0, 0.0), 1))
    def test_zoom_clamp_refuse_and_limits(self):
        r = self.rig_at((576, 324), (100, 536))
        for bad in (0, -2, math.nan, math.inf):
            self.assertEqual(r.set_zoom(bad), "ERR_INVALID_PARAMETER")
        self.assertEqual(r.zoom_level, 1.0)
        r.set_zoom(10); self.assertEqual(r.zoom_level, 2.0)
        r.set_zoom(0.01); self.assertEqual(r.zoom_level, 0.5)
        # Zoomed out, view is 2304 wide: centre min x grows.
        self.assertEqual(r.pos[0], 1152.0)
    def test_world_smaller_than_view_centres(self):
        r = Rig(limits=(0, 0, 800, 400))
        r.set_target((100, 100)); r.snap()
        self.assertEqual(r.pos, (400.0, 200.0))

if __name__ == "__main__":
    unittest.main()
