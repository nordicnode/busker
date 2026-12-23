import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

def move_toward(x, target, step):
    if x < target: return min(target, x + step)
    return max(target, x - step)

class Hud:
    FILL_RATE=1.5; GHOST_RATE=0.35; LOW=0.25; MID=0.5
    def __init__(self):
        self.current=100; self.max_health=100
        self.displayed=1.0; self.ghost=1.0; self.elapsed=0.0; self.events=0
    def fraction(self): return self.current/self.max_health
    def set_health(self, c, m):
        m=max(1,m); c=max(0,min(c,m))
        if c==self.current and m==self.max_health: return False
        healed=(c/m)>self.fraction()
        self.current=c; self.max_health=m
        if healed: self.ghost=self.fraction()
        self.events+=1; return True
    def bar_color(self, f):
        if f>self.MID: return "green"
        if f>self.LOW: return "amber"
        return "red"
    def pulse_alpha(self):
        if self.current==0 or self.fraction()>self.LOW: return 1.0
        return 0.65+0.35*math.sin(self.elapsed*6.0)
    def process(self, delta):
        self.elapsed+=delta; target=self.fraction()
        self.displayed=move_toward(self.displayed,target,self.FILL_RATE*delta)
        self.ghost=move_toward(self.ghost,target,self.GHOST_RATE*delta)
        if self.ghost<self.displayed: self.ghost=self.displayed

class Files(unittest.TestCase):
    def test_exact_set(self):
        got=sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore","README.md","hud.gd","main.gd","main.tscn","project.godot","tests/engine_test.gd","tests/test_sample_hud.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b=p.read_bytes(); self.assertNotIn(b"\r\n",b,p)
                self.assertNotIn(b"uid"+b"://",b,p)
                self.assertNotIn(p.name,{"secret.gd",".env","ignored.gd","Player.cs"})
    def test_inputmap(self):
        t=(ROOT/"project.godot").read_text()
        self.assertIn('"physical_keycode":72',t); self.assertIn("hurt=",t)
    def test_shape(self):
        h=(ROOT/"hud.gd").read_text()
        for s in ["extends CanvasLayer","signal health_display_changed","func set_health","func bar_color","func pulse_alpha","ghost_fraction","displayed_fraction"]:
            self.assertIn(s,h)
        self.assertIn("SAMPLE_HUD_PASS",(ROOT/"tests/engine_test.gd").read_text())

class Mirror(unittest.TestCase):
    def test_clamp_and_unchanged(self):
        h=Hud(); self.assertFalse(h.set_health(100,100)); self.assertEqual(h.events,0)
        h.set_health(50,100)
        self.assertTrue(h.set_health(999,100)); self.assertEqual(h.current,100)
        h.set_health(-5,100); self.assertEqual(h.current,0)
        h.set_health(5,0); self.assertEqual((h.current,h.max_health),(1,1))
    def test_colour_thresholds(self):
        h=Hud()
        self.assertEqual(h.bar_color(1.0),"green"); self.assertEqual(h.bar_color(0.51),"green")
        self.assertEqual(h.bar_color(0.5),"amber"); self.assertEqual(h.bar_color(0.26),"amber")
        self.assertEqual(h.bar_color(0.25),"red"); self.assertEqual(h.bar_color(0.0),"red")
    def test_damage_ghost_lags(self):
        h=Hud(); h.set_health(40,100); h.process(0.1)
        self.assertAlmostEqual(h.displayed,0.85)
        self.assertAlmostEqual(h.ghost,0.965)
        self.assertGreater(h.ghost,h.displayed)
        for _ in range(100): h.process(0.1)
        self.assertAlmostEqual(h.displayed,0.4); self.assertAlmostEqual(h.ghost,0.4)
    def test_heal_ghost_snaps(self):
        h=Hud(); h.set_health(40,100); h.process(0.1)
        h.set_health(90,100); self.assertAlmostEqual(h.ghost,0.9)
        h.process(0.1); self.assertGreaterEqual(h.ghost,h.displayed)
    def test_max_change_fraction(self):
        h=Hud(); h.set_health(50,100); h.process(10.0)
        h.set_health(100,200); self.assertAlmostEqual(h.fraction(),0.5)
        self.assertAlmostEqual(h.ghost,0.5)
    def test_pulse_only_low_alive(self):
        h=Hud(); self.assertEqual(h.pulse_alpha(),1.0)
        h.set_health(20,100)
        for t in (0.0,0.1,0.26,0.5,1.0):
            h.elapsed=t; self.assertTrue(0.3<=h.pulse_alpha()<=1.0)
        h.set_health(0,100); self.assertEqual(h.pulse_alpha(),1.0)

if __name__=="__main__": unittest.main()
