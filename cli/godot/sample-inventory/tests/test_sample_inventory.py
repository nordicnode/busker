"""Static + simulation tests for sample-inventory.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap alignment, absence of fixture traps,
and slot/stack behaviour via a Python mirror. Engine proof is
tests/engine_test.gd, run headless by whoever has Godot
(E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class InventoryMirror:
    """Mirror of inventory.gd."""

    MAX_SLOTS = 8
    STACK_LIMITS = {"potion": 99, "key": 1, "coin": 999}

    def __init__(self):
        self._slots = []
        self.changed_count = 0

    def add_item(self, item_id, amount=1):
        if item_id not in self.STACK_LIMITS or amount <= 0:
            return 0
        limit = self.STACK_LIMITS[item_id]
        remaining = amount
        for slot in self._slots:
            if remaining == 0:
                break
            if slot["id"] == item_id and slot["count"] < limit:
                moved = min(limit - slot["count"], remaining)
                slot["count"] += moved
                remaining -= moved
        while remaining > 0 and len(self._slots) < self.MAX_SLOTS:
            moved = min(limit, remaining)
            self._slots.append({"id": item_id, "count": moved})
            remaining -= moved
        added = amount - remaining
        if added > 0:
            self.changed_count += 1
        return added

    def remove_item(self, item_id, amount=1):
        if item_id not in self.STACK_LIMITS or amount <= 0 \
                or self.count(item_id) < amount:
            return False
        remaining = amount
        i = len(self._slots) - 1
        while remaining > 0 and i >= 0:
            if self._slots[i]["id"] == item_id:
                moved = min(self._slots[i]["count"], remaining)
                self._slots[i]["count"] -= moved
                remaining -= moved
                if self._slots[i]["count"] == 0:
                    del self._slots[i]
            i -= 1
        self.changed_count += 1
        return True

    def count(self, item_id):
        return sum(s["count"] for s in self._slots if s["id"] == item_id)

    def slots(self):
        return [dict(s) for s in self._slots]


class TestProjectShape(unittest.TestCase):
    def test_exact_file_set_no_fixture_traps(self):
        found = []
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in dirnames if d != "__pycache__"]
            for name in filenames:
                if name.endswith(".pyc"):
                    continue
                found.append(os.path.relpath(
                    os.path.join(dirpath, name), ROOT))
        self.assertEqual(sorted(found), [
            ".gitignore", "README.md", "inventory.gd", "main.gd",
            "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_inventory.py",
        ])

    def test_no_uid_bom_crlf(self):
        for rel in ("project.godot", "inventory.gd", "main.gd",
                    "main.tscn", "tests/engine_test.gd"):
            with open(os.path.join(ROOT, rel), "rb") as fh:
                raw = fh.read()
            self.assertNotIn(b"uid://", raw, rel)
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"\r\n", raw, rel)

    def test_inputmap_inventory_physical_i(self):
        project = read("project.godot")
        self.assertIn("inventory={", project)
        self.assertIn('"physical_keycode":73', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertIn('run/main_scene="res://main.tscn"', project)
        self.assertNotIn("[autoload]", project)

    def test_inventory_shape(self):
        src = read("inventory.gd")
        for needle in ("extends RefCounted", "signal changed",
                       "const MAX_SLOTS := 8",
                       '"potion": 99', '"key": 1', '"coin": 999',
                       "func add_item", "func remove_item",
                       "func count", "func has", "func slots",
                       "changed.emit()"):
            self.assertIn(needle, src)

    def test_main_and_scene_shape(self):
        main = read("main.gd")
        for needle in ('preload("res://inventory.gd")',
                       'is_action_pressed("inventory")',
                       "KEY_1", "KEY_2", "KEY_3", "KEY_U",
                       "inventory.changed.connect"):
            self.assertIn(needle, main)
        scene = read("main.tscn")
        for needle in ('name="Main"', 'name="Status"',
                       'name="InventoryPanel"', 'name="Listing"',
                       "load_steps=2"):
            self.assertIn(needle, scene)

    def test_engine_draft_markers(self):
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_INVENTORY_PASS", engine)
        self.assertIn("SAMPLE_INVENTORY_FAIL", engine)
        self.assertIn("Input.parse_input_event", engine)


class TestInventoryMirror(unittest.TestCase):
    def test_add_and_stack(self):
        inv = InventoryMirror()
        self.assertEqual(inv.add_item("potion", 3), 3)
        self.assertEqual(inv.add_item("potion", 2), 2)
        self.assertEqual(inv.slots(), [{"id": "potion", "count": 5}])

    def test_non_stacking_keys_take_slots(self):
        inv = InventoryMirror()
        self.assertEqual(inv.add_item("key", 3), 3)
        self.assertEqual(len(inv.slots()), 3)
        self.assertEqual(inv.count("key"), 3)

    def test_stack_limit_spills_to_new_slot(self):
        inv = InventoryMirror()
        self.assertEqual(inv.add_item("potion", 100), 100)
        self.assertEqual(inv.slots(), [{"id": "potion", "count": 99},
                                       {"id": "potion", "count": 1}])

    def test_capacity_partial_add_reported(self):
        inv = InventoryMirror()
        inv.add_item("potion", 3)
        inv.add_item("key", 3)
        self.assertEqual(inv.add_item("key", 99), 4)
        self.assertEqual(len(inv.slots()), 8)
        self.assertEqual(inv.add_item("coin", 10), 0)

    def test_unknown_and_nonpositive_refused(self):
        inv = InventoryMirror()
        self.assertEqual(inv.add_item("bogus"), 0)
        self.assertEqual(inv.add_item("potion", 0), 0)
        self.assertEqual(inv.add_item("potion", -5), 0)
        self.assertFalse(inv.remove_item("bogus"))
        self.assertEqual(inv.slots(), [])
        self.assertEqual(inv.changed_count, 0)

    def test_remove_atomic(self):
        inv = InventoryMirror()
        inv.add_item("potion", 3)
        self.assertFalse(inv.remove_item("potion", 99))
        self.assertEqual(inv.count("potion"), 3)
        self.assertTrue(inv.remove_item("potion", 2))
        self.assertEqual(inv.count("potion"), 1)
        self.assertTrue(inv.remove_item("potion"))
        self.assertEqual(inv.slots(), [])

    def test_remove_across_stacks(self):
        inv = InventoryMirror()
        inv.add_item("key", 3)
        self.assertTrue(inv.remove_item("key", 2))
        self.assertEqual(inv.count("key"), 1)
        self.assertEqual(len(inv.slots()), 1)

    def test_changed_only_on_mutation(self):
        inv = InventoryMirror()
        inv.add_item("coin", 10)
        inv.remove_item("coin", 999)
        inv.add_item("bogus")
        self.assertEqual(inv.changed_count, 1)


if __name__ == "__main__":
    unittest.main()
