"""Static + mirror tests for sample-questlog. PROTOTYPE."""
import copy
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
EXPECTED = {
    ".gitignore", "README.md", "main.gd", "main.tscn",
    "project.godot", "quest_log.gd",
    "tests/engine_test.gd", "tests/test_sample_questlog.py",
}
TRAPS = (".env", "secret", "ignored.gd")
STATES = ("not_started", "active", "complete", "failed")
FILTERS = ("active", "complete", "all")
UID_NEEDLE = "ui" + "d://"


def read(name):
    return (ROOT / name).read_text()


def demo_entries():
    return [
        {"id": "errands", "title": "Errands", "state": "active",
         "description": "Help Ada.",
         "objectives": [
             {"text": "Collect coins", "current": 1, "target": 3},
             {"text": "Talk to Ada", "current": 0, "target": 1}]},
        {"id": "training", "title": "Training",
         "state": "not_started", "description": "",
         "objectives": [
             {"text": "Hit the dummy", "current": 0, "target": 2}]},
        {"id": "old_debt", "title": "An Old Debt",
         "state": "complete", "description": "",
         "objectives": [
             {"text": "Repay Bram", "current": 50, "target": 50}]},
        {"id": "lost_cat", "title": "Lost Cat", "state": "failed",
         "description": "",
         "objectives": [
             {"text": "Find Miso", "current": 0, "target": 1}]},
    ]


class Mirror:
    """Python mirror of quest_log.gd filter/select/track logic."""

    def __init__(self):
        self.entries = []
        self.filter = "active"
        self.selected = ""
        self.tracked = ""
        self.is_open = False
        self.selection_events = []
        self.tracked_events = []
        self.filter_events = []

    def _find(self, qid):
        for entry in self.entries:
            if entry["id"] == qid:
                return entry
        return None

    def visible_ids(self):
        return [e["id"] for e in self.entries
                if self.filter == "all" or e["state"] == self.filter]

    def _set_selected(self, qid):
        if qid == self.selected:
            return
        self.selected = qid
        self.selection_events.append(qid)

    def set_quests(self, entries):
        normalized, seen = [], set()
        for entry in entries:
            if not isinstance(entry, dict):
                return "ERR_INVALID_DATA"
            qid = entry.get("id", "")
            title = entry.get("title", "")
            state = entry.get("state", "")
            description = entry.get("description", "")
            objectives = entry.get("objectives")
            if not isinstance(qid, str) or not qid or qid in seen:
                return "ERR_INVALID_DATA"
            if not isinstance(title, str) or not title:
                return "ERR_INVALID_DATA"
            if state not in STATES:
                return "ERR_INVALID_DATA"
            if not isinstance(description, str):
                return "ERR_INVALID_DATA"
            if not isinstance(objectives, list) or not objectives:
                return "ERR_INVALID_DATA"
            objs = []
            for obj in objectives:
                if not isinstance(obj, dict):
                    return "ERR_INVALID_DATA"
                text = obj.get("text", "")
                current = obj.get("current", -1)
                target = obj.get("target", 0)
                if not isinstance(text, str) or not text:
                    return "ERR_INVALID_DATA"
                if not isinstance(target, int) \
                        or isinstance(target, bool) or target <= 0:
                    return "ERR_INVALID_DATA"
                if not isinstance(current, int) \
                        or isinstance(current, bool) \
                        or current < 0 or current > target:
                    return "ERR_INVALID_DATA"
                objs.append({"text": text, "current": current,
                             "target": target})
            seen.add(qid)
            normalized.append({"id": qid, "title": title,
                               "state": state,
                               "description": description,
                               "objectives": objs})
        self.entries = normalized
        if self.tracked:
            tracked = self._find(self.tracked)
            if tracked is None or tracked["state"] != "active":
                self.tracked = ""
                self.tracked_events.append("")
        if self.selected not in self.visible_ids():
            ids = self.visible_ids()
            self._set_selected(ids[0] if ids else "")
        return "OK"

    def set_filter(self, new_filter):
        if new_filter not in FILTERS:
            return "ERR_INVALID_PARAMETER"
        if new_filter == self.filter:
            return "OK"
        self.filter = new_filter
        self.filter_events.append(new_filter)
        if self.selected not in self.visible_ids():
            ids = self.visible_ids()
            self._set_selected(ids[0] if ids else "")
        return "OK"

    def select(self, qid):
        if self._find(qid) is None:
            return "ERR_INVALID_PARAMETER"
        if qid not in self.visible_ids():
            return "ERR_UNAVAILABLE"
        self._set_selected(qid)
        return "OK"

    def move_selection(self, delta):
        ids = self.visible_ids()
        if not ids or delta == 0:
            return self.selected
        if self.selected not in ids:
            index = 0 if delta > 0 else len(ids) - 1
        else:
            index = (ids.index(self.selected) + delta) % len(ids)
        self._set_selected(ids[index])
        return self.selected

    def toggle_track(self, qid):
        entry = self._find(qid)
        if entry is None:
            return "ERR_INVALID_PARAMETER"
        if self.tracked == qid:
            self.tracked = ""
            self.tracked_events.append("")
            return "OK"
        if entry["state"] != "active":
            return "ERR_UNAVAILABLE"
        self.tracked = qid
        self.tracked_events.append(qid)
        return "OK"

    def detail_text(self):
        entry = self._find(self.selected)
        if entry is None:
            return "No quests here."
        lines = ["%s  [%s]" % (entry["title"], entry["state"])]
        if entry["description"]:
            lines.append(entry["description"])
        for obj in entry["objectives"]:
            mark = "[x]" if obj["current"] >= obj["target"] else "[ ]"
            lines.append("%s %s  %d/%d" % (mark, obj["text"],
                                           obj["current"],
                                           obj["target"]))
        if self.tracked == entry["id"]:
            lines.append("(tracked)")
        return "\n".join(lines)

    def tracker_text(self):
        entry = self._find(self.tracked)
        if entry is None:
            return ""
        lines = [entry["title"]]
        for obj in entry["objectives"]:
            if obj["current"] < obj["target"]:
                lines.append("- %s  %d/%d" % (obj["text"],
                                               obj["current"],
                                               obj["target"]))
        return "\n".join(lines)


class FileSetTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = {str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc"}
        self.assertEqual(found, EXPECTED)
        for name in found:
            for trap in TRAPS:
                self.assertNotIn(trap, name)

    def test_no_uid_crlf_bom(self):
        for name in EXPECTED:
            data = (ROOT / name).read_bytes()
            self.assertNotIn(UID_NEEDLE.encode(), data, name)
            self.assertNotIn(b"\r\n", data, name)
            self.assertFalse(data.startswith(b"\xef\xbb\xbf"), name)

    def test_project_inputmap_no_autoload(self):
        text = read("project.godot")
        self.assertIn('config/name="BuskerSampleQuestLog"', text)
        self.assertNotIn("[autoload]", text)
        for action, code in (("quest_log", 76), ("track_quest", 84),
                             ("advance_quest", 32)):
            self.assertIn(action + "={", text)
            self.assertIn('"physical_keycode":%d' % code, text)
        self.assertEqual(text.count('"deadzone": 0.5'), 3)

    def test_panel_and_demo_shape(self):
        panel = read("quest_log.gd")
        for needle in ("extends CanvasLayer", "func set_quests",
                       "func set_filter", "func select",
                       "func move_selection", "func toggle_track",
                       "func detail_text", "func tracker_text",
                       "signal tracked_changed", "ItemList",
                       "ERR_INVALID_DATA", "ERR_UNAVAILABLE"):
            self.assertIn(needle, panel)
        main = read("main.gd")
        for needle in ('preload("res://quest_log.gd")',
                       "func advance_selected", '"errands"',
                       '"training"', '"old_debt"', '"lost_cat"'):
            self.assertIn(needle, main)
        self.assertIn('path="res://main.gd"', read("main.tscn"))


class MirrorTests(unittest.TestCase):
    def setUp(self):
        self.log = Mirror()
        self.assertEqual(self.log.set_quests(demo_entries()), "OK")

    def test_default_filter_selects_first_active(self):
        self.assertEqual(self.log.filter, "active")
        self.assertEqual(self.log.visible_ids(), ["errands"])
        self.assertEqual(self.log.selected, "errands")

    def test_filter_switch_reselects(self):
        self.assertEqual(self.log.set_filter("complete"), "OK")
        self.assertEqual(self.log.visible_ids(), ["old_debt"])
        self.assertEqual(self.log.selected, "old_debt")
        self.assertEqual(self.log.set_filter("all"), "OK")
        # Selection still visible under "all": kept.
        self.assertEqual(self.log.selected, "old_debt")
        self.assertEqual(self.log.set_filter("bogus"),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(self.log.filter, "all")
        # Same filter is a silent no-op.
        events = list(self.log.filter_events)
        self.assertEqual(self.log.set_filter("all"), "OK")
        self.assertEqual(self.log.filter_events, events)

    def test_select_refusals_unchanged(self):
        self.assertEqual(self.log.select("nope"),
                         "ERR_INVALID_PARAMETER")
        # Exists but filtered out under "active".
        self.assertEqual(self.log.select("old_debt"),
                         "ERR_UNAVAILABLE")
        self.assertEqual(self.log.selected, "errands")
        self.log.set_filter("all")
        self.assertEqual(self.log.select("lost_cat"), "OK")
        self.assertEqual(self.log.selected, "lost_cat")

    def test_move_selection_wraps(self):
        self.log.set_filter("all")
        self.assertEqual(self.log.move_selection(1), "training")
        self.assertEqual(self.log.move_selection(1), "old_debt")
        self.assertEqual(self.log.move_selection(1), "lost_cat")
        self.assertEqual(self.log.move_selection(1), "errands")
        self.assertEqual(self.log.move_selection(-1), "lost_cat")
        self.assertEqual(self.log.move_selection(0), "lost_cat")

    def test_track_only_active_and_toggle(self):
        self.assertEqual(self.log.toggle_track("nope"),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(self.log.toggle_track("old_debt"),
                         "ERR_UNAVAILABLE")
        self.assertEqual(self.log.toggle_track("training"),
                         "ERR_UNAVAILABLE")
        self.assertEqual(self.log.tracked, "")
        self.assertEqual(self.log.toggle_track("errands"), "OK")
        self.assertEqual(self.log.tracked, "errands")
        self.assertEqual(self.log.toggle_track("errands"), "OK")
        self.assertEqual(self.log.tracked, "")
        self.assertEqual(self.log.tracked_events, ["errands", ""])

    def test_completion_untracks_and_reselects(self):
        self.log.toggle_track("errands")
        entries = demo_entries()
        entries[0]["state"] = "complete"
        entries[0]["objectives"][0]["current"] = 3
        entries[0]["objectives"][1]["current"] = 1
        entries[1]["state"] = "active"
        self.assertEqual(self.log.set_quests(entries), "OK")
        self.assertEqual(self.log.tracked, "")
        self.assertEqual(self.log.tracked_events[-1], "")
        # Errands left the active filter; training selected.
        self.assertEqual(self.log.selected, "training")

    def test_invalid_entries_change_nothing(self):
        self.log.toggle_track("errands")
        before = copy.deepcopy(self.log.entries)
        bad_variants = []
        dup = demo_entries()
        dup.append(dict(dup[0]))
        bad_variants.append(dup)
        bad_state = demo_entries()
        bad_state[0]["state"] = "paused"
        bad_variants.append(bad_state)
        over = demo_entries()
        over[0]["objectives"][0]["current"] = 4
        bad_variants.append(over)
        zero_target = demo_entries()
        zero_target[0]["objectives"][0]["target"] = 0
        bad_variants.append(zero_target)
        no_objectives = demo_entries()
        no_objectives[0]["objectives"] = []
        bad_variants.append(no_objectives)
        empty_title = demo_entries()
        empty_title[0]["title"] = ""
        bad_variants.append(empty_title)
        for bad in bad_variants:
            self.assertEqual(self.log.set_quests(bad),
                             "ERR_INVALID_DATA")
            self.assertEqual(self.log.entries, before)
            self.assertEqual(self.log.selected, "errands")
            self.assertEqual(self.log.tracked, "errands")

    def test_detail_and_tracker_text(self):
        self.log.toggle_track("errands")
        detail = self.log.detail_text()
        self.assertIn("Errands  [active]", detail)
        self.assertIn("[ ] Collect coins  1/3", detail)
        self.assertIn("(tracked)", detail)
        tracker = self.log.tracker_text()
        self.assertEqual(tracker.splitlines()[0], "Errands")
        self.assertIn("- Talk to Ada  0/1", tracker)
        self.log.toggle_track("errands")
        self.assertEqual(self.log.tracker_text(), "")
        self.log.set_filter("complete")
        self.assertIn("[x] Repay Bram  50/50",
                      self.log.detail_text())

    def test_empty_log(self):
        log = Mirror()
        self.assertEqual(log.set_quests([]), "OK")
        self.assertEqual(log.selected, "")
        self.assertEqual(log.move_selection(1), "")
        self.assertEqual(log.detail_text(), "No quests here.")
        self.assertEqual(log.tracker_text(), "")


if __name__ == "__main__":
    unittest.main()
