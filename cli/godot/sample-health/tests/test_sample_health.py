import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent

class Health:
    def __init__(self, max_health=100):
        self.max_health=max(1,max_health); self.current=self.max_health
        self.invulnerable=False; self.events=[]
    def is_dead(self): return self.current==0
    def fraction(self): return self.current/self.max_health
    def take_damage(self, amount):
        if amount<=0 or self.invulnerable or self.is_dead(): return 0
        dealt=min(amount,self.current); self.current-=dealt
        self.events.append("changed")
        if self.is_dead(): self.events.append("died")
        return dealt
    def heal(self, amount):
        if amount<=0 or self.is_dead(): return 0
        healed=min(amount,self.max_health-self.current)
        if healed==0: return 0
        self.current+=healed; self.events.append("changed"); return healed
    def revive(self, to=1):
        if not self.is_dead(): return False
        self.current=max(1,min(to,self.max_health))
        self.events += ["changed","revived"]; return True
    def set_max(self, new):
        new=max(1,new)
        if new==self.max_health: return
        self.max_health=new; self.current=min(self.current,new)
        self.events.append("changed")

class Files(unittest.TestCase):
    def test_exact_set(self):
        got=sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore","README.md","health.gd","main.gd","main.tscn","project.godot","tests/engine_test.gd","tests/test_sample_health.py"]))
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
        h=(ROOT/"health.gd").read_text()
        for s in ["signal died","signal revived","signal health_changed","func take_damage","func heal","func revive","invulnerable"]:
            self.assertIn(s,h)
        self.assertIn("SAMPLE_HEALTH_PASS",(ROOT/"tests/engine_test.gd").read_text())

class Mirror(unittest.TestCase):
    def test_damage_clamp_death_once(self):
        h=Health(100); self.assertEqual(h.take_damage(30),30); self.assertEqual(h.current,70)
        self.assertEqual(h.take_damage(999),70); self.assertTrue(h.is_dead())
        self.assertEqual(h.events.count("died"),1)
        self.assertEqual(h.take_damage(10),0); self.assertEqual(h.events.count("died"),1)
    def test_refusals(self):
        h=Health(); self.assertEqual(h.take_damage(0),0); self.assertEqual(h.take_damage(-5),0)
        h.invulnerable=True; self.assertEqual(h.take_damage(50),0); self.assertEqual(h.current,100)
        self.assertEqual(h.events,[])
    def test_heal_clamp_no_revive(self):
        h=Health(); h.take_damage(40)
        self.assertEqual(h.heal(999),40); self.assertEqual(h.heal(10),0)
        h.take_damage(100); self.assertEqual(h.heal(50),0); self.assertTrue(h.is_dead())
    def test_revive(self):
        h=Health(); self.assertFalse(h.revive(50))
        h.take_damage(100); self.assertTrue(h.revive(999)); self.assertEqual(h.current,100)
        h.take_damage(100); self.assertTrue(h.revive(0)); self.assertEqual(h.current,1)
    def test_set_max(self):
        h=Health(); h.set_max(200); self.assertEqual((h.current,h.max_health),(100,200))
        h.heal(100); h.set_max(50); self.assertEqual(h.current,50)
        h.set_max(0); self.assertEqual(h.max_health,1)
    def test_fraction_and_min_max(self):
        h=Health(0); self.assertEqual(h.max_health,1); self.assertEqual(h.fraction(),1.0)
        h.take_damage(1); self.assertEqual(h.fraction(),0.0)

if __name__=="__main__": unittest.main()
