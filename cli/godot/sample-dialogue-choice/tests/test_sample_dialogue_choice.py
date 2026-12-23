import copy, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, INVALID_DATA = 0, 2, 30
INVALID_PARAMETER = 31
START_GOLD = 30
KNOWN_FLAGS = ["honest", "lied", "bribed",
               "helped", "grateful", "inside"]
# node: (ending or "", [(choice, next, requires,
# effects), ...]) mirroring dialogue_choice.gd
GRAPH = {
    "start": ("", [
        ("greet", "ask_name", {}, {"reputation": 2}),
        ("demand", "insulted", {},
         {"reputation": -10}),
        ("bribe_offer", "bribed_node",
         {"min_gold": 20},
         {"gold": -20, "set_flag": "bribed"}),
        ("leave_start", "end_left", {}, {})]),
    "ask_name": ("", [
        ("truth", "errand", {},
         {"reputation": 5, "set_flag": "honest"}),
        ("lie", "errand", {}, {"set_flag": "lied"}),
        ("ask_work", "errand", {},
         {"reputation": 2})]),
    "insulted": ("", [
        ("apologise", "ask_name", {},
         {"reputation": 5}),
        ("threaten", "end_arrested", {},
         {"reputation": -20}),
        ("leave_insulted", "end_left", {}, {})]),
    "bribed_node": ("", [
        ("enter_bribed", "end_welcomed", {},
         {"set_flag": "inside"}),
        ("ask_receipt", "end_welcomed", {},
         {"reputation": -2, "set_flag": "inside"})]),
    "errand": ("", [
        ("help", "gate_open", {},
         {"gold": 15, "reputation": 10,
          "set_flag": "helped"}),
        ("negotiate", "gate_open", {"flag": "honest"},
         {"gold": 25, "reputation": 5,
          "set_flag": "helped"}),
        ("refuse_errand", "gate_closed", {},
         {"reputation": -5})]),
    "gate_open": ("", [
        ("enter_open", "end_welcomed", {},
         {"set_flag": "inside"}),
        ("thank", "end_welcomed", {},
         {"reputation": 5,
          "set_flag": "grateful"})]),
    "gate_closed": ("", [
        ("bribe_closed", "bribed_node",
         {"min_gold": 20},
         {"gold": -20, "set_flag": "bribed"}),
        ("sneak", "end_sneaked", {"flag": "lied"},
         {"reputation": -5, "set_flag": "inside"}),
        ("plead", "gate_open",
         {"min_reputation": 5}, {}),
        ("leave_closed", "end_left", {}, {})]),
    "end_welcomed": ("welcomed", []),
    "end_left": ("left", []),
    "end_arrested": ("arrested", []),
    "end_sneaked": ("sneaked", []),
}
ALL_CHOICES = [c[0] for _, cs in GRAPH.values()
               for c in cs]
ALL_ENDINGS = [e for e, _ in GRAPH.values() if e]


class Dialogue:
    """Python mirror of dialogue_choice.gd."""

    def __init__(self):
        self.completed = 0
        self.endings_seen = []
        self.total_choices = 0
        self.restart()

    def reset(self):
        self.completed = 0
        self.endings_seen = []
        self.total_choices = 0
        self.restart()

    def restart(self):
        self.node = "start"
        self.gold = START_GOLD
        self.reputation = 0
        self.flags = []
        self.history = []
        self.visited = ["start"]
        self.finished = False
        self.log = []

    def ending(self):
        return GRAPH[self.node][0]

    def lock_reason(self, requires):
        if "min_gold" in requires \
                and self.gold < requires["min_gold"]:
            return "needs %d gold" \
                % requires["min_gold"]
        if "min_reputation" in requires and \
                self.reputation \
                < requires["min_reputation"]:
            return "needs reputation %d" \
                % requires["min_reputation"]
        if "flag" in requires \
                and requires["flag"] not in self.flags:
            return "needs flag %s" % requires["flag"]
        if "not_flag" in requires \
                and requires["not_flag"] in self.flags:
            return "blocked by flag %s" \
                % requires["not_flag"]
        return ""

    def choices(self):
        if self.finished:
            return []
        return [(cid, self.lock_reason(req) == "",
                 self.lock_reason(req))
                for cid, _, req, _ in GRAPH[self.node][1]]

    def available(self):
        return [c for c in self.choices() if c[1]]

    def choose(self, choice_id):
        if self.finished:
            return UNAVAILABLE
        picked = None
        for choice in GRAPH[self.node][1]:
            if choice[0] == choice_id:
                picked = choice
        if picked is None:
            return INVALID_PARAMETER
        if self.lock_reason(picked[2]) != "":
            return UNAVAILABLE
        effects = picked[3]
        self.gold = max(0, self.gold
                        + effects.get("gold", 0))
        self.reputation = max(-100, min(100,
            self.reputation
            + effects.get("reputation", 0)))
        if "clear_flag" in effects \
                and effects["clear_flag"] in self.flags:
            self.flags.remove(effects["clear_flag"])
        if "set_flag" in effects \
                and effects["set_flag"] not in self.flags:
            self.flags.append(effects["set_flag"])
            self.log.append("flag:%s"
                            % effects["set_flag"])
        self.history.append(choice_id)
        self.total_choices += 1
        self.node = picked[1]
        self.visited.append(self.node)
        self.log.append("choice:%s:%s"
                        % (choice_id, self.node))
        if self.ending():
            self.finished = True
            self.completed += 1
            if self.ending() not in self.endings_seen:
                self.endings_seen.append(self.ending())
            self.log.append("finished:%s"
                            % self.ending())
        return OK

    def choose_index(self, index):
        available = self.available()
        if index < 0 or index >= len(available):
            return INVALID_PARAMETER
        return self.choose(available[index][0])

    def snapshot(self):
        return (self.node, self.gold, self.reputation,
                tuple(self.flags), tuple(self.history),
                tuple(self.visited), self.finished,
                self.completed,
                tuple(self.endings_seen),
                self.total_choices, tuple(self.log))

    def save_dict(self):
        return {"node": self.node, "gold": self.gold,
                "reputation": self.reputation,
                "flags": list(self.flags),
                "history": list(self.history),
                "visited": list(self.visited),
                "finished": self.finished,
                "completed": self.completed,
                "endings_seen": list(self.endings_seen),
                "total_choices": self.total_choices}

    def load_dict(self, data):
        def strings(value):
            return isinstance(value, list) and all(
                isinstance(v, str) for v in value)
        try:
            node = data["node"]
            if node not in GRAPH \
                    or not isinstance(data["gold"], int) \
                    or isinstance(data["gold"], bool) \
                    or data["gold"] < 0 \
                    or not isinstance(
                        data["reputation"], int) \
                    or not -100 <= data["reputation"] <= 100 \
                    or not strings(data["flags"]) \
                    or not strings(data["history"]) \
                    or not strings(data["visited"]) \
                    or not isinstance(
                        data["finished"], bool) \
                    or not isinstance(
                        data["completed"], int) \
                    or data["completed"] < 0 \
                    or not strings(data["endings_seen"]) \
                    or not isinstance(
                        data["total_choices"], int) \
                    or data["total_choices"] \
                    < len(data["history"]) \
                    or not data["visited"] \
                    or data["visited"][-1] != node \
                    or data["finished"] \
                    != bool(GRAPH[node][0]):
                return INVALID_DATA
            for flag in data["flags"]:
                if flag not in KNOWN_FLAGS \
                        or data["flags"].count(flag) > 1:
                    return INVALID_DATA
            for cid in data["history"]:
                if cid not in ALL_CHOICES:
                    return INVALID_DATA
            for vid in data["visited"]:
                if vid not in GRAPH:
                    return INVALID_DATA
            for seen in data["endings_seen"]:
                if seen not in ALL_ENDINGS \
                        or data["endings_seen"] \
                        .count(seen) > 1:
                    return INVALID_DATA
            if data["completed"] \
                    < len(data["endings_seen"]) \
                    or (data["finished"] and (
                        data["completed"] < 1
                        or GRAPH[node][0]
                        not in data["endings_seen"])):
                return INVALID_DATA
        except (KeyError, TypeError):
            return INVALID_DATA
        self.node = node
        self.gold = data["gold"]
        self.reputation = data["reputation"]
        self.flags = list(data["flags"])
        self.history = list(data["history"])
        self.visited = list(data["visited"])
        self.finished = data["finished"]
        self.completed = data["completed"]
        self.endings_seen = list(data["endings_seen"])
        self.total_choices = data["total_choices"]
        return OK


def read(rel):
    return (ROOT / rel).read_text()


class TestFiles(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT))
            for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "dialogue_choice.gd",
            "main.gd", "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_dialogue_choice.py"])
        for rel in files:
            data = (ROOT / rel).read_bytes()
            self.assertNotIn(b"\r\n", data, rel)
            self.assertNotIn(b"uid" + b"://", data, rel)
            for trap in (".env", "secret", "ignored"):
                self.assertNotIn(trap, rel)

    def test_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("restart_dialogue", project)
        self.assertIn('"physical_keycode":32', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertNotIn("[autoload]", project)
        self.assertIn('run/main_scene="res://main.tscn"',
                      project)

    def test_source_shape(self):
        src = read("dialogue_choice.gd")
        self.assertTrue(src.startswith(
            "extends RefCounted"))
        for token in ("START_GOLD := 30",
                      "MIN_REPUTATION := -100",
                      "MAX_REPUTATION := 100",
                      "func validate_graph()",
                      "func choose(", "func choices()",
                      "conversation_finished",
                      "ERR_INVALID_DATA",
                      "ERR_FILE_NOT_FOUND"):
            self.assertIn(token, src)
        for node in GRAPH:
            self.assertIn('"%s"' % node, src)
        for cid in ALL_CHOICES:
            self.assertIn('"%s"' % cid, src)
        for flag in KNOWN_FLAGS:
            self.assertIn('"%s"' % flag, src)
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_DIALOGUE_CHOICE_PASS",
                      engine)
        self.assertIn("SAMPLE_DIALOGUE_CHOICE_FAIL",
                      engine)


class TestGraph(unittest.TestCase):
    def test_graph_valid_reachable(self):
        self.assertEqual(len(ALL_CHOICES),
                         len(set(ALL_CHOICES)))
        for node, (ending, choices) in GRAPH.items():
            if ending:
                self.assertEqual(choices, [], node)
            else:
                self.assertTrue(choices, node)
            for cid, nxt, req, eff in choices:
                self.assertIn(nxt, GRAPH, cid)
                for key in req:
                    self.assertIn(key, (
                        "min_gold", "min_reputation",
                        "flag", "not_flag"))
                for key in eff:
                    self.assertIn(key, (
                        "gold", "reputation",
                        "set_flag", "clear_flag"))
        reached, queue = {"start"}, ["start"]
        while queue:
            current = queue.pop(0)
            for _, nxt, _, _ in GRAPH[current][1]:
                if nxt not in reached:
                    reached.add(nxt)
                    queue.append(nxt)
        self.assertEqual(reached, set(GRAPH))
        self.assertEqual(sorted(ALL_ENDINGS),
                         ["arrested", "left", "sneaked",
                          "welcomed"])


class TestMirror(unittest.TestCase):
    def test_defaults(self):
        d = Dialogue()
        self.assertEqual((d.node, d.gold, d.reputation),
                         ("start", 30, 0))
        self.assertEqual(len(d.choices()), 4)
        self.assertEqual(len(d.available()), 4)
        self.assertFalse(d.finished)

    def test_honest_path(self):
        d = Dialogue()
        for cid in ("greet", "truth", "negotiate",
                    "thank"):
            self.assertEqual(d.choose(cid), OK, cid)
        self.assertEqual((d.gold, d.reputation),
                         (55, 17))
        self.assertTrue(d.finished)
        self.assertEqual(d.ending(), "welcomed")
        self.assertEqual(d.flags,
                         ["honest", "helped", "grateful"])
        self.assertEqual(d.completed, 1)
        self.assertEqual(d.endings_seen, ["welcomed"])
        self.assertEqual(d.choose("enter_open"),
                         UNAVAILABLE)
        self.assertEqual(d.choices(), [])

    def test_bribe_and_restart_records(self):
        d = Dialogue()
        d.choose("bribe_offer")
        self.assertEqual(d.gold, 10)
        d.choose("ask_receipt")
        self.assertEqual((d.ending(), d.reputation),
                         ("welcomed", -2))
        d.restart()
        self.assertEqual((d.node, d.gold, d.completed,
                          d.total_choices),
                         ("start", 30, 1, 2))
        d.choose("leave_start")
        self.assertEqual(d.endings_seen,
                         ["welcomed", "left"])
        d.reset()
        self.assertEqual((d.completed, d.endings_seen,
                          d.total_choices), (0, [], 0))

    def test_locked_choices(self):
        d = Dialogue()
        d.choose("greet")
        d.choose("ask_work")
        d.choose("refuse_errand")
        self.assertEqual(d.node, "gate_closed")
        self.assertEqual(d.reputation, -1)
        locked = {c[0]: c[2] for c in d.choices()
                  if not c[1]}
        self.assertEqual(locked, {
            "sneak": "needs flag lied",
            "plead": "needs reputation 5"})
        before = d.snapshot()
        self.assertEqual(d.choose("sneak"), UNAVAILABLE)
        self.assertEqual(d.choose("plead"), UNAVAILABLE)
        self.assertEqual(d.snapshot(), before)
        # Bribe still available at 30 gold.
        self.assertEqual(
            [c[0] for c in d.available()],
            ["bribe_closed", "leave_closed"])

    def test_plead_and_sneak_paths(self):
        d = Dialogue()
        d.choose("greet")
        d.choose("truth")
        d.choose("refuse_errand")
        self.assertEqual(d.reputation, 2)
        self.assertEqual(d.choose("plead"),
                         UNAVAILABLE)
        d.restart()
        d.choose("demand")
        d.choose("apologise")
        d.choose("truth")
        d.choose("refuse_errand")
        self.assertEqual(d.reputation, -5)
        d.restart()
        d.choose("greet")
        d.choose("lie")
        d.choose("refuse_errand")
        self.assertEqual(d.choose("sneak"), OK)
        self.assertEqual(d.ending(), "sneaked")
        self.assertIn("inside", d.flags)

    def test_arrested_and_apology(self):
        d = Dialogue()
        d.choose("demand")
        self.assertEqual(d.reputation, -10)
        d.choose("threaten")
        self.assertEqual((d.ending(), d.reputation),
                         ("arrested", -30))
        d.restart()
        d.choose("demand")
        d.choose("apologise")
        self.assertEqual((d.node, d.reputation),
                         ("ask_name", -5))

    def test_refusals_unchanged(self):
        d = Dialogue()
        before = d.snapshot()
        self.assertEqual(d.choose("fly"),
                         INVALID_PARAMETER)
        self.assertEqual(d.choose("truth"),
                         INVALID_PARAMETER)
        self.assertEqual(d.choose_index(-1),
                         INVALID_PARAMETER)
        self.assertEqual(d.choose_index(4),
                         INVALID_PARAMETER)
        self.assertEqual(d.snapshot(), before)

    def test_choose_index_available_only(self):
        d = Dialogue()
        d.choose("greet")
        d.choose("ask_work")
        d.choose("refuse_errand")
        # Index 0 is bribe_closed, not locked sneak.
        self.assertEqual(d.choose_index(0), OK)
        self.assertEqual(d.node, "bribed_node")
        self.assertEqual(d.gold, 10)

    def test_negotiate_locked_without_honest(self):
        d = Dialogue()
        d.choose("greet")
        d.choose("lie")
        locked = {c[0]: c[2] for c in d.choices()
                  if not c[1]}
        self.assertEqual(locked, {
            "negotiate": "needs flag honest"})
        self.assertEqual(d.choose("negotiate"),
                         UNAVAILABLE)
        self.assertEqual(d.choose("help"), OK)
        self.assertEqual((d.gold, d.reputation),
                         (45, 12))

    def test_all_endings(self):
        d = Dialogue()
        paths = [("greet", "truth", "help",
                  "enter_open"),
                 ("leave_start",),
                 ("demand", "threaten"),
                 ("greet", "lie", "refuse_errand",
                  "sneak")]
        for path in paths:
            d.restart()
            for cid in path:
                self.assertEqual(d.choose(cid), OK, cid)
            self.assertTrue(d.finished)
        self.assertEqual(d.completed, 4)
        self.assertEqual(sorted(d.endings_seen),
                         ["arrested", "left", "sneaked",
                          "welcomed"])

    def test_save_load_round_trip(self):
        d = Dialogue()
        d.choose("greet")
        d.choose("truth")
        data = d.save_dict()
        other = Dialogue()
        self.assertEqual(other.load_dict(
            copy.deepcopy(data)), OK)
        self.assertEqual(other.save_dict(), data)

    def test_corrupt_saves_refused(self):
        d = Dialogue()
        d.choose("greet")
        good = d.save_dict()
        variants = []
        for key, value in [
                ("node", "nowhere"), ("gold", -1),
                ("gold", "30"), ("reputation", 101),
                ("flags", ["nope"]),
                ("flags", ["honest", "honest"]),
                ("history", ["fly"]),
                ("visited", ["start", "nowhere"]),
                ("visited", ["start"]),
                ("finished", True),
                ("completed", -1),
                ("endings_seen", ["nope"]),
                ("endings_seen", ["left", "left"]),
                ("total_choices", 0)]:
            bad = copy.deepcopy(good)
            bad[key] = value
            variants.append(bad)
        bad = copy.deepcopy(good)
        del bad["node"]
        variants.append(bad)
        # Finished at ending but ending not recorded.
        bad = copy.deepcopy(good)
        bad.update(node="end_left", finished=True,
                   visited=["start", "end_left"],
                   completed=1, endings_seen=[])
        variants.append(bad)
        before = d.snapshot()
        for bad in variants:
            self.assertEqual(d.load_dict(bad),
                             INVALID_DATA, bad)
        self.assertEqual(d.snapshot(), before)


if __name__ == "__main__":
    unittest.main()
