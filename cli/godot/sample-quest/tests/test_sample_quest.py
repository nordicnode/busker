"""Static + mirror tests for sample-quest. PROTOTYPE."""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
EXPECTED = {
    ".gitignore", "README.md", "main.gd", "main.tscn",
    "project.godot", "quests.gd",
    "tests/engine_test.gd", "tests/test_sample_quest.py",
}
TRAPS = (".env", "secret", "ignored.gd")
STATES = ("not_started", "active", "complete", "failed")


def read(name):
    return (ROOT / name).read_text()


class Mirror:
    """Python mirror of quests.gd state logic (no persistence
    file format; save/load mirror uses plain dicts)."""

    def __init__(self):
        self.quests = {}
        self.order = []
        self.completed = []
        self.started = []

    def define(self, qid, title, objectives, prereqs=()):
        if not qid or not title:
            return "ERR_INVALID_DATA"
        if qid in self.quests:
            return "ERR_ALREADY_EXISTS"
        if not objectives:
            return "ERR_INVALID_DATA"
        seen = set()
        normalized = []
        for entry in objectives:
            if not isinstance(entry, dict):
                return "ERR_INVALID_DATA"
            oid, text, target = (entry.get("id"), entry.get("text"),
                                 entry.get("target"))
            if not oid or oid in seen or not text:
                return "ERR_INVALID_DATA"
            if not isinstance(target, int) or isinstance(target, bool) \
                    or target <= 0:
                return "ERR_INVALID_DATA"
            seen.add(oid)
            normalized.append({"id": oid, "text": text, "target": target})
        prereq_list = []
        for pre in prereqs:
            if pre not in self.quests or pre in prereq_list:
                return "ERR_INVALID_DATA"
            prereq_list.append(pre)
        self.quests[qid] = {
            "title": title, "objectives": normalized,
            "prerequisites": prereq_list, "state": "not_started",
            "progress": {o["id"]: 0 for o in normalized},
        }
        self.order.append(qid)
        return "OK"

    def state(self, qid):
        return self.quests[qid]["state"] if qid in self.quests else ""

    def objective_progress(self, qid, oid):
        if qid not in self.quests:
            return -1
        return self.quests[qid]["progress"].get(oid, -1)

    def prerequisites_met(self, qid):
        if qid not in self.quests:
            return False
        return all(self.quests[p]["state"] == "complete"
                   for p in self.quests[qid]["prerequisites"])

    def _zero(self, quest):
        quest["progress"] = {o["id"]: 0 for o in quest["objectives"]}

    def start(self, qid):
        if qid not in self.quests:
            return "ERR_INVALID_PARAMETER"
        quest = self.quests[qid]
        if quest["state"] == "active":
            return "ERR_ALREADY_IN_USE"
        if quest["state"] == "complete":
            return "ERR_UNAVAILABLE"
        if not self.prerequisites_met(qid):
            return "ERR_UNAVAILABLE"
        self._zero(quest)
        quest["state"] = "active"
        self.started.append(qid)
        return "OK"

    def progress(self, qid, oid, amount=1):
        if amount <= 0 or qid not in self.quests:
            return 0
        quest = self.quests[qid]
        if quest["state"] != "active":
            return 0
        target = next((o["target"] for o in quest["objectives"]
                       if o["id"] == oid), -1)
        if target < 0:
            return 0
        applied = min(amount, target - quest["progress"][oid])
        if applied <= 0:
            return 0
        quest["progress"][oid] += applied
        if all(quest["progress"][o["id"]] >= o["target"]
               for o in quest["objectives"]):
            quest["state"] = "complete"
            self.completed.append(qid)
        return applied

    def fail(self, qid):
        if qid not in self.quests:
            return "ERR_INVALID_PARAMETER"
        if self.quests[qid]["state"] != "active":
            return "ERR_UNAVAILABLE"
        self.quests[qid]["state"] = "failed"
        return "OK"

    def abandon(self, qid):
        if qid not in self.quests:
            return "ERR_INVALID_PARAMETER"
        quest = self.quests[qid]
        if quest["state"] != "active":
            return "ERR_UNAVAILABLE"
        self._zero(quest)
        quest["state"] = "not_started"
        return "OK"

    def reset(self, qid):
        if qid not in self.quests:
            return "ERR_INVALID_PARAMETER"
        quest = self.quests[qid]
        self._zero(quest)
        quest["state"] = "not_started"
        return "OK"

    def snapshot(self):
        return {qid: {"state": self.quests[qid]["state"],
                      "progress": [self.quests[qid]["progress"][o["id"]]
                                   for o in self.quests[qid]["objectives"]]}
                for qid in self.order}

    def restore(self, data):
        """Mirror of load() validation; data is snapshot-shaped."""
        if any(qid not in self.quests for qid in data):
            return "ERR_INVALID_DATA"
        staged = {}
        for qid in self.order:
            quest = self.quests[qid]
            if qid not in data:
                staged[qid] = ("not_started",
                               {o["id"]: 0 for o in quest["objectives"]})
                continue
            entry = data[qid]
            saved_state = entry.get("state")
            saved_progress = entry.get("progress")
            if saved_state not in STATES:
                return "ERR_INVALID_DATA"
            if not isinstance(saved_progress, list) \
                    or len(saved_progress) != len(quest["objectives"]):
                return "ERR_INVALID_DATA"
            progress_map = {}
            for obj, value in zip(quest["objectives"], saved_progress):
                if not isinstance(value, int) \
                        or isinstance(value, bool) \
                        or value < 0 or value > obj["target"]:
                    return "ERR_INVALID_DATA"
                progress_map[obj["id"]] = value
            all_full = all(progress_map[o["id"]] >= o["target"]
                           for o in quest["objectives"])
            all_zero = all(v == 0 for v in progress_map.values())
            if saved_state == "complete" and not all_full:
                return "ERR_INVALID_DATA"
            if saved_state != "complete" and all_full:
                return "ERR_INVALID_DATA"
            if saved_state == "not_started" and not all_zero:
                return "ERR_INVALID_DATA"
            staged[qid] = (saved_state, progress_map)
        for qid in self.order:
            if staged[qid][0] == "not_started":
                continue
            for pre in self.quests[qid]["prerequisites"]:
                if staged[pre][0] != "complete":
                    return "ERR_INVALID_DATA"
        for qid in self.order:
            self.quests[qid]["state"] = staged[qid][0]
            self.quests[qid]["progress"] = staged[qid][1]
        return "OK"


def demo():
    log = Mirror()
    assert log.define("errands", "Errands", [
        {"id": "coins", "text": "Collect coins", "target": 3},
        {"id": "talk", "text": "Talk to Ada", "target": 1},
    ]) == "OK"
    assert log.define("training", "Training", [
        {"id": "hits", "text": "Hit the dummy", "target": 2},
        {"id": "flag", "text": "Reach the flag", "target": 1},
    ], ["errands"]) == "OK"
    return log


class StaticTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for name in found:
            for trap in TRAPS:
                self.assertNotIn(trap, name)

    def test_no_uid_crlf(self):
        needle = "uid" + "://"
        for name in EXPECTED:
            data = (ROOT / name).read_bytes()
            self.assertNotIn(needle.encode(), data, name)
            self.assertNotIn(b"\r\n", data, name)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), name)

    def test_project_inputmap_no_autoload(self):
        project = read("project.godot")
        self.assertIn("config_version=5", project)
        self.assertIn('run/main_scene="res://main.tscn"', project)
        self.assertNotIn("[autoload]", project)
        for action, code in (("jump", 32), ("interact", 69),
                             ("hit", 72), ("reset", 82)):
            self.assertIn(action + "={", project)
            self.assertIn(f'"physical_keycode":{code}', project)
        self.assertEqual(project.count('"deadzone": 0.5'), 4)

    def test_quests_shape(self):
        gd = read("quests.gd")
        for needle in ("extends RefCounted", "signal quest_completed",
                       "func define_quest", "func start_quest",
                       "func progress", "func fail_quest",
                       "func abandon_quest", "func reset_quest",
                       "func save", "func load",
                       "ERR_ALREADY_EXISTS", "ERR_INVALID_DATA",
                       "ERR_UNAVAILABLE", "ConfigFile"):
            self.assertIn(needle, gd)

    def test_main_and_scene_shape(self):
        main = read("main.gd")
        for needle in ('preload("res://quests.gd")', '"errands"',
                       '"training"', '["errands"]',
                       'user://quests.cfg', "_refresh"):
            self.assertIn(needle, main)
        scene = read("main.tscn")
        for node in ("Player", "Coin1", "Coin2", "Coin3", "Ada",
                     "Dummy", "Flag", "Tracker", "Status"):
            self.assertIn(f'name="{node}"', scene)
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_QUEST_PASS", engine)
        self.assertIn("SAMPLE_QUEST_FAIL", engine)


class MirrorTests(unittest.TestCase):
    def test_define_validation(self):
        log = Mirror()
        obj = [{"id": "a", "text": "A", "target": 1}]
        self.assertEqual(log.define("", "X", obj), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "", obj), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", []), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", [
            {"id": "a", "text": "A", "target": 0}]), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", [
            {"id": "a", "text": "A", "target": 1.5}]), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", [
            {"id": "a", "text": "", "target": 1}]), "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", obj + obj),
                         "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", obj, ["nope"]),
                         "ERR_INVALID_DATA")
        self.assertEqual(log.define("x", "X", obj, ["x"]),
                         "ERR_INVALID_DATA")
        self.assertNotIn("x", log.quests)
        self.assertEqual(log.define("x", "X", obj), "OK")
        self.assertEqual(log.define("x", "X", obj), "ERR_ALREADY_EXISTS")
        self.assertEqual(log.define("y", "Y", obj, ["x", "x"]),
                         "ERR_INVALID_DATA")

    def test_prerequisite_gate_and_completion_once(self):
        log = demo()
        self.assertEqual(log.start("nope"), "ERR_INVALID_PARAMETER")
        self.assertEqual(log.start("training"), "ERR_UNAVAILABLE")
        self.assertEqual(log.progress("errands", "coins"), 0)
        self.assertEqual(log.start("errands"), "OK")
        self.assertEqual(log.start("errands"), "ERR_ALREADY_IN_USE")
        self.assertEqual(log.progress("errands", "coins", 2), 2)
        self.assertEqual(log.progress("errands", "coins", 5), 1)
        self.assertEqual(log.state("errands"), "active")
        self.assertEqual(log.progress("errands", "talk"), 1)
        self.assertEqual(log.state("errands"), "complete")
        self.assertEqual(log.completed, ["errands"])
        self.assertEqual(log.progress("errands", "talk"), 0)
        self.assertEqual(log.completed, ["errands"])
        self.assertEqual(log.start("errands"), "ERR_UNAVAILABLE")
        self.assertEqual(log.start("training"), "OK")

    def test_progress_refusals_unchanged(self):
        log = demo()
        log.start("errands")
        log.progress("errands", "coins")
        before = log.snapshot()
        for args in (("errands", "nope", 1), ("nope", "coins", 1),
                     ("errands", "coins", 0), ("errands", "coins", -2),
                     ("training", "hits", 1)):
            self.assertEqual(log.progress(*args), 0, args)
        self.assertEqual(log.snapshot(), before)

    def test_fail_restart_abandon_reset(self):
        log = demo()
        log.start("errands")
        log.progress("errands", "coins", 3)
        log.progress("errands", "talk")
        self.assertEqual(log.fail("errands"), "ERR_UNAVAILABLE")
        log.start("training")
        log.progress("training", "hits")
        self.assertEqual(log.fail("training"), "OK")
        self.assertEqual(log.progress("training", "hits"), 0)
        self.assertEqual(log.start("training"), "OK")
        self.assertEqual(log.objective_progress("training", "hits"), 0)
        log.progress("training", "hits")
        self.assertEqual(log.abandon("training"), "OK")
        self.assertEqual(log.state("training"), "not_started")
        self.assertEqual(log.objective_progress("training", "hits"), 0)
        self.assertEqual(log.abandon("training"), "ERR_UNAVAILABLE")
        self.assertEqual(log.reset("errands"), "OK")
        self.assertEqual(log.state("errands"), "not_started")
        self.assertEqual(log.start("training"), "ERR_UNAVAILABLE")
        self.assertEqual(log.reset("nope"), "ERR_INVALID_PARAMETER")

    def test_save_load_roundtrip(self):
        log = demo()
        log.start("errands")
        log.progress("errands", "coins", 3)
        log.progress("errands", "talk")
        log.start("training")
        log.progress("training", "hits", 2)
        data = log.snapshot()
        log2 = demo()
        self.assertEqual(log2.restore(data), "OK")
        self.assertEqual(log2.snapshot(), data)
        self.assertEqual(log2.state("training"), "active")

    def test_load_validation_unchanged(self):
        log = demo()
        log.start("errands")
        log.progress("errands", "coins")
        before = log.snapshot()
        bad = [
            {"nope": {"state": "active", "progress": [0]}},
            {"errands": {"state": "bogus", "progress": [0, 0]}},
            {"errands": {"state": "active", "progress": [1]}},
            {"errands": {"state": "active", "progress": [4, 0]}},
            {"errands": {"state": "active", "progress": [-1, 0]}},
            {"errands": {"state": "active", "progress": [1.0, 0]}},
            {"errands": {"state": "complete", "progress": [3, 0]}},
            {"errands": {"state": "active", "progress": [3, 1]}},
            {"errands": {"state": "not_started", "progress": [1, 0]}},
            # Training started without errands complete.
            {"training": {"state": "active", "progress": [1, 0]}},
        ]
        for data in bad:
            self.assertEqual(log.restore(data), "ERR_INVALID_DATA", data)
            self.assertEqual(log.snapshot(), before)
        # Partial file: missing section loads as not_started.
        self.assertEqual(log.restore({}), "OK")
        self.assertEqual(log.state("errands"), "not_started")
        self.assertEqual(log.objective_progress("errands", "coins"), 0)


if __name__ == "__main__":
    unittest.main()
