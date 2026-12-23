import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, NOT_FOUND = 0, 2, 7
INVALID_DATA, INVALID_PARAMETER = 30, 31
MAX_HP, PHASE2_HP, PHASE3_HP = 1000, 660, 330
INTRO, ROAR = 2.0, 1.0
STAGGER_THRESHOLD, STAGGER_SECONDS = 200, 3.0
ENRAGE_SECONDS, ENRAGE_FACTOR = 180.0, 0.5
ATTACKS = {"slash": (0.75, 1.25, 12),
           "slam": (1.5, 2.0, 30),
           "barrage": (1.0, 1.5, 18)}
PATTERNS = {1: ["slash", "slash", "slam"],
            2: ["slash", "slam", "slash", "barrage"],
            3: ["slam", "barrage", "slash", "barrage"]}


class Boss:
    def __init__(self):
        self.state = "idle"
        self.hp = MAX_HP
        self.phase = 1
        self.attack_index = 0
        self.stage = "none"
        self.stage_left = 0.0
        self.current_attack = ""
        self.current_damage = 0
        self.intro_left = 0.0
        self.roar_left = 0.0
        self.stagger_left = 0.0
        self.stagger_meter = 0
        self.fight_time = 0.0
        self.enraged = False
        self.attempts = 0
        self.victories = 0
        self.best_time = -1.0
        self.log = []

    def invulnerable(self):
        return (self.state in ("intro", "idle", "defeated")
                or self.roar_left > 0.0)

    def start_fight(self):
        if self.state in ("intro", "fighting", "staggered"):
            return UNAVAILABLE
        self.attempts += 1
        self.hp = MAX_HP
        self.phase = 1
        self.attack_index = 0
        self.stage = "none"
        self.stage_left = 0.0
        self.current_attack = ""
        self.current_damage = 0
        self.roar_left = 0.0
        self.stagger_left = 0.0
        self.stagger_meter = 0
        self.fight_time = 0.0
        self.enraged = False
        self.state = "intro"
        self.intro_left = INTRO
        self.log.append("fight_started")
        return OK

    def reset(self):
        if self.state == "idle" and self.hp == MAX_HP:
            return
        self.state = "idle"
        self.hp = MAX_HP
        self.phase = 1
        self.attack_index = 0
        self.stage = "none"
        self.stage_left = 0.0
        self.current_attack = ""
        self.current_damage = 0
        self.intro_left = 0.0
        self.roar_left = 0.0
        self.stagger_left = 0.0
        self.stagger_meter = 0
        self.fight_time = 0.0
        self.enraged = False
        self.log.append("reset")

    def _factor(self):
        return ENRAGE_FACTOR if self.enraged else 1.0

    def _begin_telegraph(self):
        pattern = PATTERNS[self.phase]
        self.current_attack = pattern[
            self.attack_index % len(pattern)]
        tele, _rec, dmg = ATTACKS[self.current_attack]
        tele *= self._factor()
        self.current_damage = dmg * 3 // 2 if self.enraged else dmg
        self.stage = "telegraph"
        self.stage_left = tele
        self.log.append(
            f"tele:{self.current_attack}:{tele}:{self.current_damage}")

    def advance(self, delta):
        if not math.isfinite(delta) or delta < 0.0:
            return INVALID_PARAMETER
        remaining = delta
        guard = 0
        while remaining > 0.0 and guard < 100000:
            guard += 1
            if self.state in ("idle", "defeated"):
                break
            if self.state == "intro":
                event_dt = self.intro_left
            elif self.state == "staggered":
                event_dt = self.stagger_left
            elif self.roar_left > 0.0:
                event_dt = self.roar_left
            else:
                event_dt = self.stage_left
            step = min(remaining, event_dt)
            if self.state != "intro" and not self.enraged:
                step = min(step, ENRAGE_SECONDS - self.fight_time)
            if step <= 0.0:
                step = event_dt
            remaining -= step
            if self.state == "intro":
                self.intro_left -= step
            else:
                self.fight_time += step
                if self.state == "staggered":
                    self.stagger_left -= step
                elif self.roar_left > 0.0:
                    self.roar_left -= step
                else:
                    self.stage_left -= step
            if (self.state != "intro" and not self.enraged
                    and self.fight_time >= ENRAGE_SECONDS):
                self.enraged = True
                self.log.append("enraged")
            if self.state == "intro" and self.intro_left <= 0.0:
                self.state = "fighting"
                self._begin_telegraph()
            elif (self.state == "staggered"
                    and self.stagger_left <= 0.0):
                self.state = "fighting"
                self.log.append("stagger_ended")
                self._begin_telegraph()
            elif (self.state == "fighting"
                    and self.roar_left <= 0.0
                    and self.stage == "none"):
                self._begin_telegraph()
            elif self.state == "fighting" and self.stage_left <= 0.0:
                if self.stage == "telegraph":
                    self.log.append(
                        f"land:{self.current_attack}:{self.current_damage}")
                    self.stage = "recover"
                    self.stage_left = (
                        ATTACKS[self.current_attack][1]
                        * self._factor())
                elif self.stage == "recover":
                    self.attack_index += 1
                    self._begin_telegraph()
        return OK

    def take_damage(self, amount):
        if amount <= 0:
            return {"ok": False, "applied": 0, "hp": self.hp,
                    "phase": self.phase,
                    "error": INVALID_PARAMETER}
        if self.invulnerable():
            return {"ok": False, "applied": 0, "hp": self.hp,
                    "phase": self.phase, "error": UNAVAILABLE}
        applied = amount * (2 if self.state == "staggered" else 1)
        applied = min(applied, self.hp)
        self.hp -= applied
        if self.hp <= 0:
            self.state = "defeated"
            self.stage = "none"
            self.current_attack = ""
            self.victories += 1
            if self.best_time < 0.0 or self.fight_time < self.best_time:
                self.best_time = self.fight_time
            self.log.append(f"defeated:{self.fight_time}")
            return {"ok": True, "applied": applied, "hp": self.hp,
                    "phase": self.phase, "error": OK}
        new_phase = 3 if self.hp <= PHASE3_HP else \
            2 if self.hp <= PHASE2_HP else 1
        if new_phase > self.phase:
            self.phase = new_phase
            self.attack_index = 0
            self.stagger_meter = 0
            self.stage = "none"
            self.current_attack = ""
            self.roar_left = ROAR
            self.state = "fighting"
            self.log.append(f"phase:{self.phase}")
        elif self.state == "fighting":
            self.stagger_meter += applied
            if self.stagger_meter >= STAGGER_THRESHOLD:
                self.stagger_meter = 0
                self.stage = "none"
                self.current_attack = ""
                self.attack_index += 1
                self.state = "staggered"
                self.stagger_left = STAGGER_SECONDS
                self.log.append("staggered")
        return {"ok": True, "applied": applied, "hp": self.hp,
                "phase": self.phase, "error": OK}

    def load_records_data(self, data):
        # Mirror of load_records validation on parsed values.
        if set(data) - {"attempts", "victories", "best_time"}:
            return INVALID_DATA
        att = data.get("attempts", 0)
        vic = data.get("victories", 0)
        best = data.get("best_time", -1.0)
        if (not isinstance(att, int) or isinstance(att, bool)
                or att < 0
                or not isinstance(vic, int)
                or isinstance(vic, bool) or vic < 0
                or vic > att
                or not isinstance(best, (int, float))
                or isinstance(best, bool)
                or not math.isfinite(float(best))
                or float(best) < -1.0
                or (float(best) >= 0.0 and vic == 0)
                or (float(best) < 0.0 and float(best) != -1.0)):
            return INVALID_DATA
        self.attempts = att
        self.victories = vic
        self.best_time = float(best)
        return OK


def fighting_boss():
    boss = Boss()
    boss.start_fight()
    boss.advance(INTRO)
    return boss


class StaticShape(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(str(p.relative_to(ROOT))
                       for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "boss.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_boss.py"])
        for name in files:
            self.assertNotIn(pathlib.Path(name).name,
                             {".env", "secret.gd", "ignored.gd"})

    def test_no_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(b"\r\n", data, str(p))
                self.assertFalse(data.startswith(b"\xef\xbb\xbf"))
                self.assertNotIn(b"uid" + b"://", data, str(p))

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("attack_boss={", text)
        self.assertIn('"physical_keycode":32', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)

    def test_source_shape_and_data(self):
        src = (ROOT / "boss.gd").read_text()
        for token in ["extends RefCounted", "signal phase_changed",
                      "signal attack_telegraphed",
                      "signal attack_landed", "signal staggered",
                      "signal enraged", "signal defeated",
                      "func start_fight", "func advance",
                      "func take_damage", "func save_records",
                      "func load_records", "ERR_INVALID_DATA",
                      "ERR_FILE_NOT_FOUND"]:
            self.assertIn(token, src)
        for name, (tele, rec, dmg) in ATTACKS.items():
            self.assertIn(f'"{name}": [{tele}, {rec}, {dmg}]', src)
        for phase, pattern in PATTERNS.items():
            joined = ", ".join(f'"{n}"' for n in pattern)
            self.assertIn(f"{phase}: [{joined}]", src)
            for name in pattern:
                self.assertIn(name, ATTACKS)
        main = (ROOT / "main.gd").read_text()
        self.assertIn('preload("res://boss.gd")', main)
        self.assertIn("user://boss.cfg", main)
        engine = (ROOT / "tests/engine_test.gd").read_text()
        self.assertIn("SAMPLE_BOSS_PASS", engine)
        self.assertIn("SAMPLE_BOSS_FAIL", engine)


class Mirror(unittest.TestCase):
    def test_defaults_and_idle_refusals(self):
        boss = Boss()
        self.assertEqual((boss.state, boss.hp, boss.phase),
                         ("idle", MAX_HP, 1))
        self.assertEqual(boss.take_damage(50)["error"], UNAVAILABLE)
        self.assertEqual(boss.advance(10.0), OK)
        self.assertEqual(boss.state, "idle")
        self.assertEqual(boss.log, [])

    def test_intro_invulnerable_then_first_telegraph(self):
        boss = Boss()
        self.assertEqual(boss.start_fight(), OK)
        self.assertEqual(boss.attempts, 1)
        self.assertEqual(boss.start_fight(), UNAVAILABLE)
        self.assertEqual(boss.take_damage(50)["error"], UNAVAILABLE)
        self.assertEqual(boss.hp, MAX_HP)
        boss.advance(1.0)
        self.assertEqual(boss.state, "intro")
        boss.advance(1.0)
        self.assertEqual(boss.state, "fighting")
        self.assertIn("tele:slash:0.75:12", boss.log)

    def test_attack_cycle_and_pattern_rotation(self):
        boss = fighting_boss()
        boss.advance(0.75)
        self.assertIn("land:slash:12", boss.log)
        boss.advance(1.25)
        boss.advance(2.0)  # slash lands, recovers, slam telegraphs
        teles = [e for e in boss.log if e.startswith("tele:")]
        self.assertEqual(teles, ["tele:slash:0.75:12",
                                 "tele:slash:0.75:12",
                                 "tele:slam:1.5:30"])
        lands = [e for e in boss.log if e.startswith("land:")]
        self.assertEqual(lands, ["land:slash:12", "land:slash:12"])

    def test_large_delta_consumes_every_event(self):
        boss = fighting_boss()
        boss.advance(20.0)
        lands = [e for e in boss.log if e.startswith("land:")]
        # Cycle slash2.0+slash2.0+slam3.5 = 7.5 s, strikes at
        # .75/2.75/5.5, 8.25/10.25/13, 15.75/17.75/20.5>20.
        self.assertEqual(len(lands), 8)
        self.assertAlmostEqual(boss.fight_time, 20.0)

    def test_stagger_double_damage_and_skip(self):
        boss = fighting_boss()
        boss.advance(2.0)  # second slash telegraphed
        boss.take_damage(150)
        self.assertEqual((boss.state, boss.stagger_meter),
                         ("fighting", 150))
        boss.take_damage(50)
        self.assertEqual((boss.state, boss.hp), ("staggered", 800))
        r = boss.take_damage(40)
        self.assertEqual((r["applied"], boss.hp), (80, 720))
        self.assertEqual(boss.stagger_meter, 0)  # no build staggered
        boss.advance(STAGGER_SECONDS)
        self.assertEqual(boss.state, "fighting")
        self.assertEqual(boss.current_attack, "slam")

    def test_phase_change_roar_and_pattern(self):
        boss = fighting_boss()
        boss.take_damage(340)  # 660, but stagger first? 340>=200
        # Phase change wins over stagger in one hit.
        self.assertEqual((boss.phase, boss.hp, boss.state),
                         (2, 660, "fighting"))
        self.assertIn("phase:2", boss.log)
        self.assertNotIn("staggered", boss.log)
        self.assertTrue(boss.invulnerable())
        self.assertEqual(boss.take_damage(10)["error"], UNAVAILABLE)
        self.assertEqual(boss.hp, 660)
        boss.advance(ROAR)
        self.assertEqual(boss.current_attack, "slash")
        boss.take_damage(330)
        self.assertEqual((boss.phase, boss.hp), (3, 330))
        boss.advance(ROAR)
        self.assertEqual(boss.current_attack, "slam")

    def test_one_hit_crosses_both_phases(self):
        boss = fighting_boss()
        boss.take_damage(700)
        self.assertEqual((boss.phase, boss.hp), (3, 300))
        self.assertEqual(boss.log.count("phase:3"), 1)
        self.assertNotIn("phase:2", boss.log)

    def test_enrage_once_faster_harder(self):
        boss = fighting_boss()
        boss.advance(179.0)
        self.assertFalse(boss.enraged)
        boss.advance(1.0)
        self.assertTrue(boss.enraged)
        self.assertEqual(boss.log.count("enraged"), 1)
        boss.log.clear()
        boss.advance(5.0)
        teles = [e for e in boss.log if e.startswith("tele:")]
        self.assertTrue(teles)
        for entry in teles:
            _t, name, secs, dmg = entry.split(":")
            tele, _rec, base = ATTACKS[name]
            self.assertEqual(float(secs), tele * ENRAGE_FACTOR)
            self.assertEqual(int(dmg), base * 3 // 2)

    def test_defeat_once_records_and_restart(self):
        boss = fighting_boss()
        boss.advance(4.0)
        r = boss.take_damage(9999)
        self.assertEqual((r["applied"], boss.hp, boss.state),
                         (1000, 0, "defeated"))
        self.assertEqual((boss.victories, boss.best_time), (1, 4.0))
        self.assertEqual(boss.take_damage(10)["error"], UNAVAILABLE)
        self.assertEqual(
            len([e for e in boss.log
                 if e.startswith("defeated:")]), 1)
        self.assertEqual(boss.start_fight(), OK)
        self.assertEqual((boss.attempts, boss.hp, boss.state),
                         (2, MAX_HP, "intro"))

    def test_best_time_only_improves(self):
        boss = fighting_boss()
        boss.advance(10.0)
        boss.take_damage(9999)
        boss.start_fight()
        boss.advance(INTRO + 20.0)
        boss.take_damage(9999)
        self.assertEqual(boss.best_time, 10.0)
        boss.start_fight()
        boss.advance(INTRO + 5.0)
        boss.take_damage(9999)
        self.assertEqual((boss.victories, boss.best_time), (3, 5.0))

    def test_invalid_inputs_unchanged(self):
        boss = fighting_boss()
        before = (boss.hp, boss.state, boss.fight_time,
                  boss.current_attack, list(boss.log))
        self.assertEqual(boss.take_damage(0)["error"],
                         INVALID_PARAMETER)
        self.assertEqual(boss.take_damage(-5)["error"],
                         INVALID_PARAMETER)
        self.assertEqual(boss.advance(-1.0), INVALID_PARAMETER)
        self.assertEqual(boss.advance(math.inf), INVALID_PARAMETER)
        self.assertEqual(boss.advance(math.nan), INVALID_PARAMETER)
        after = (boss.hp, boss.state, boss.fight_time,
                 boss.current_attack, list(boss.log))
        self.assertEqual(before, after)

    def test_reset_keeps_records(self):
        boss = fighting_boss()
        boss.take_damage(9999)
        boss.reset()
        self.assertEqual((boss.state, boss.hp, boss.phase),
                         ("idle", MAX_HP, 1))
        self.assertEqual((boss.attempts, boss.victories), (1, 1))
        log_len = len(boss.log)
        boss.reset()  # silent no-op
        self.assertEqual(len(boss.log), log_len)

    def test_records_validation(self):
        boss = Boss()
        self.assertEqual(boss.load_records_data({}), OK)
        self.assertEqual((boss.attempts, boss.best_time), (0, -1.0))
        self.assertEqual(boss.load_records_data(
            {"attempts": 3, "victories": 1, "best_time": 42.5}), OK)
        corrupt = [
            {"attempts": -1}, {"victories": 1},
            {"attempts": 1, "victories": 2},
            {"attempts": 1, "best_time": 10.0},
            {"attempts": 1, "victories": 1, "best_time": -0.5},
            {"attempts": 1, "victories": 1, "best_time": -2.0},
            {"attempts": "3"}, {"attempts": 1, "extra": 1},
            {"attempts": 1, "victories": 1,
             "best_time": math.inf},
            {"attempts": True},
        ]
        for data in corrupt:
            self.assertEqual(boss.load_records_data(data),
                             INVALID_DATA, data)
            self.assertEqual(
                (boss.attempts, boss.victories, boss.best_time),
                (3, 1, 42.5))


if __name__ == "__main__":
    unittest.main()
