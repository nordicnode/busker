"""Static + simulation tests for sample-crafting.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap alignment, absence of fixture traps,
and crafting behaviour via a Python mirror. Engine proof is
tests/engine_test.gd, run headless by whoever has Godot
(E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import copy
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class CraftingMirror:
    """Mirror of crafting.gd. Errors are Godot Error names."""

    ITEMS = {
        "wood": {"name": "Wood", "start": 6},
        "stone": {"name": "Stone", "start": 4},
        "iron_ore": {"name": "Iron Ore", "start": 4},
        "herb": {"name": "Herb", "start": 4},
        "water": {"name": "Water", "start": 2},
        "plank": {"name": "Plank", "start": 0},
        "campfire": {"name": "Campfire", "start": 0},
        "iron_ingot": {"name": "Iron Ingot", "start": 0},
        "sword": {"name": "Sword", "start": 0},
        "shield": {"name": "Shield", "start": 0},
        "potion": {"name": "Potion", "start": 0},
    }
    RECIPES = {
        "plank": {"name": "Planks", "ingredients": {"wood": 2},
                  "output": "plank", "yield": 2},
        "campfire": {"name": "Campfire",
                     "ingredients": {"wood": 3, "stone": 2},
                     "output": "campfire", "yield": 1},
        "iron_ingot": {"name": "Iron Ingot",
                       "ingredients": {"iron_ore": 2, "wood": 1},
                       "output": "iron_ingot", "yield": 1},
        "sword": {"name": "Sword",
                  "ingredients": {"iron_ingot": 2, "plank": 1},
                  "output": "sword", "yield": 1},
        "shield": {"name": "Shield",
                   "ingredients": {"plank": 3, "iron_ingot": 1},
                   "output": "shield", "yield": 1},
        "potion": {"name": "Potion",
                   "ingredients": {"herb": 2, "water": 1},
                   "output": "potion", "yield": 1},
    }

    def __init__(self):
        self._items = {k: v["start"] for k, v in self.ITEMS.items()}
        self.crafted_count = 0
        self.changed_count = 0

    def is_known_item(self, item_id):
        return item_id in self.ITEMS

    def is_known_recipe(self, recipe_id):
        return recipe_id in self.RECIPES

    def count(self, item_id):
        return self._items.get(item_id, -1)

    def ingredients(self, recipe_id):
        if not self.is_known_recipe(recipe_id):
            return {}
        return dict(self.RECIPES[recipe_id]["ingredients"])

    def output_id(self, recipe_id):
        if not self.is_known_recipe(recipe_id):
            return ""
        return self.RECIPES[recipe_id]["output"]

    def yield_amount(self, recipe_id):
        if not self.is_known_recipe(recipe_id):
            return -1
        return self.RECIPES[recipe_id]["yield"]

    def required(self, recipe_id, item_id, quantity=1):
        if not self.is_known_recipe(recipe_id) or quantity <= 0:
            return -1
        needs = self.RECIPES[recipe_id]["ingredients"]
        if item_id not in needs:
            return -1
        return needs[item_id] * quantity

    def missing_ingredients(self, recipe_id, quantity=1):
        missing = {}
        if not self.is_known_recipe(recipe_id) or quantity <= 0:
            return missing
        for item_id in self.RECIPES[recipe_id]["ingredients"]:
            shortfall = self.required(recipe_id, item_id, quantity) \
                - self.count(item_id)
            if shortfall > 0:
                missing[item_id] = shortfall
        return missing

    def max_craftable(self, recipe_id):
        if not self.is_known_recipe(recipe_id):
            return 0
        return max(0, min(
            self.count(item_id) // self.required(recipe_id, item_id)
            for item_id in self.RECIPES[recipe_id]["ingredients"]))

    def can_craft(self, recipe_id, quantity=1):
        return self.is_known_recipe(recipe_id) and quantity > 0 \
            and not self.missing_ingredients(recipe_id, quantity)

    def craft(self, recipe_id, quantity=1):
        if not self.is_known_recipe(recipe_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        if self.missing_ingredients(recipe_id, quantity):
            return "ERR_UNAVAILABLE"
        for item_id in self.RECIPES[recipe_id]["ingredients"]:
            self._items[item_id] -= self.required(
                recipe_id, item_id, quantity)
        self._items[self.output_id(recipe_id)] += \
            self.yield_amount(recipe_id) * quantity
        self.crafted_count += 1
        self.changed_count += 1
        return "OK"

    def add_item(self, item_id, quantity=1):
        if not self.is_known_item(item_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        self._items[item_id] += quantity
        self.changed_count += 1
        return "OK"

    def consume_item(self, item_id, quantity=1):
        if not self.is_known_item(item_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        if self.count(item_id) < quantity:
            return "ERR_UNAVAILABLE"
        self._items[item_id] -= quantity
        self.changed_count += 1
        return "OK"

    def save_data(self):
        return {"items": dict(self._items)}

    def load_data(self, sections):
        """Mirror of load() validation over parsed ConfigFile data."""
        for section, entries in sections.items():
            if section != "items":
                return "ERR_INVALID_DATA"
            for key, value in entries.items():
                if not self.is_known_item(key):
                    return "ERR_INVALID_DATA"
                if type(value) is not int or value < 0:
                    return "ERR_INVALID_DATA"
        for item_id in self.ITEMS:
            self._items[item_id] = sections.get("items", {}).get(item_id, 0)
        self.changed_count += 1
        return "OK"

    def snapshot(self):
        return dict(self._items)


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
            ".gitignore", "README.md", "crafting.gd", "main.gd",
            "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_crafting.py",
        ])

    def test_no_uid_bom_crlf(self):
        for rel in ("project.godot", "crafting.gd", "main.gd",
                    "main.tscn", "tests/engine_test.gd"):
            with open(os.path.join(ROOT, rel), "rb") as fh:
                raw = fh.read()
            self.assertNotIn(b"uid://", raw, rel)
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"\r\n", raw, rel)

    def test_inputmap_crafting_physical_c(self):
        project = read("project.godot")
        self.assertIn("crafting={", project)
        self.assertIn('"physical_keycode":67', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertIn('run/main_scene="res://main.tscn"', project)
        self.assertNotIn("[autoload]", project)

    def test_crafting_shape(self):
        src = read("crafting.gd")
        for needle in ("extends RefCounted", "signal changed",
                       "signal crafted", "const ITEMS",
                       "const RECIPES", '"start": 6',
                       '"ingredients": {"wood": 2}',
                       '"ingredients": {"iron_ingot": 2, "plank": 1}',
                       "func craft(", "func can_craft(",
                       "func max_craftable(",
                       "func missing_ingredients(",
                       "func add_item(", "func consume_item(",
                       "func save(", "func load(",
                       "ERR_INVALID_PARAMETER", "ERR_UNAVAILABLE",
                       "ERR_INVALID_DATA", "ERR_FILE_NOT_FOUND"):
            self.assertIn(needle, src)

    def test_main_and_scene_shape(self):
        main = read("main.gd")
        for needle in ('preload("res://crafting.gd")',
                       'is_action_pressed("crafting")',
                       "KEY_1", "KEY_6", "KEY_Q", "KEY_Y",
                       "KEY_U", "KEY_R",
                       "crafting.changed.connect",
                       "user://crafting.cfg"):
            self.assertIn(needle, main)
        scene = read("main.tscn")
        for needle in ('name="Main"', 'name="Status"',
                       'name="CraftingPanel"', 'name="Listing"',
                       "load_steps=2"):
            self.assertIn(needle, scene)

    def test_engine_draft_markers(self):
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_CRAFTING_PASS", engine)
        self.assertIn("SAMPLE_CRAFTING_FAIL", engine)
        self.assertIn("Input.parse_input_event", engine)


class TestCraftingMirror(unittest.TestCase):
    def test_chained_craft_sequence(self):
        crafting = CraftingMirror()
        self.assertEqual(crafting.craft("plank"), "OK")
        self.assertEqual((crafting.count("wood"),
                          crafting.count("plank")), (4, 2))
        self.assertEqual(crafting.craft("iron_ingot", 2), "OK")
        self.assertEqual((crafting.count("iron_ore"),
                          crafting.count("wood"),
                          crafting.count("iron_ingot")), (0, 2, 2))
        self.assertEqual(crafting.craft("sword"), "OK")
        self.assertEqual((crafting.count("iron_ingot"),
                          crafting.count("plank"),
                          crafting.count("sword")), (0, 1, 1))
        self.assertEqual(crafting.craft("potion"), "OK")
        self.assertEqual((crafting.count("herb"),
                          crafting.count("water"),
                          crafting.count("potion")), (2, 1, 1))

    def test_insufficient_refused_atomically(self):
        crafting = CraftingMirror()
        before = crafting.snapshot()
        self.assertFalse(crafting.can_craft("sword"))
        self.assertEqual(crafting.craft("sword"), "ERR_UNAVAILABLE")
        self.assertEqual(crafting.snapshot(), before)
        crafting.craft("plank")  # wood 4, plank 2
        crafting.craft("potion")
        before = crafting.snapshot()
        # Campfire needs 3 wood + 2 stone: possible here, so drain
        # wood first via ingots, then campfire must refuse whole.
        crafting.craft("iron_ingot", 2)  # wood 2
        before = crafting.snapshot()
        self.assertEqual(crafting.craft("campfire"), "ERR_UNAVAILABLE")
        self.assertEqual(crafting.snapshot(), before)
        self.assertEqual(crafting.count("stone"), 4)

    def test_invalid_refused_unchanged(self):
        crafting = CraftingMirror()
        before = crafting.snapshot()
        self.assertEqual(crafting.craft("bogus"),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.craft("plank", 0),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.craft("plank", -2),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.add_item("bogus"),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.add_item("wood", 0),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.consume_item("bogus"),
                         "ERR_INVALID_PARAMETER")
        self.assertEqual(crafting.consume_item("potion"),
                         "ERR_UNAVAILABLE")
        self.assertEqual(crafting.consume_item("wood", 99),
                         "ERR_UNAVAILABLE")
        self.assertEqual(crafting.snapshot(), before)

    def test_max_and_missing(self):
        crafting = CraftingMirror()
        self.assertEqual(crafting.max_craftable("plank"), 3)
        self.assertEqual(crafting.max_craftable("potion"), 2)
        self.assertEqual(crafting.max_craftable("sword"), 0)
        self.assertEqual(crafting.max_craftable("bogus"), 0)
        self.assertEqual(crafting.missing_ingredients("sword"),
                         {"iron_ingot": 2, "plank": 1})
        self.assertEqual(crafting.missing_ingredients("plank"), {})
        self.assertEqual(crafting.missing_ingredients("bogus"), {})
        crafting.craft("plank")
        crafting.craft("iron_ingot", 2)
        crafting.craft("sword")
        self.assertEqual(crafting.missing_ingredients("shield"),
                         {"plank": 2, "iron_ingot": 1})
        self.assertTrue(crafting.can_craft("potion", 2))
        self.assertFalse(crafting.can_craft("potion", 3))

    def test_quantity_scales_cost_and_yield(self):
        crafting = CraftingMirror()
        crafting.add_item("wood", 4)  # wood 10
        self.assertEqual(crafting.craft("plank", 3), "OK")
        self.assertEqual((crafting.count("wood"),
                          crafting.count("plank")), (4, 6))
        self.assertEqual(crafting.required("plank", "wood", 3), 6)
        self.assertEqual(crafting.required("plank", "stone"), -1)
        self.assertEqual(crafting.required("bogus", "wood"), -1)
        self.assertEqual(crafting.yield_amount("plank"), 2)
        self.assertEqual(crafting.output_id("sword"), "sword")
        self.assertEqual(crafting.output_id("bogus"), "")

    def test_gather_and_consume(self):
        crafting = CraftingMirror()
        self.assertEqual(crafting.add_item("wood", 2), "OK")
        self.assertEqual(crafting.count("wood"), 8)
        crafting.craft("potion")
        self.assertEqual(crafting.consume_item("potion"), "OK")
        self.assertEqual(crafting.count("potion"), 0)
        self.assertEqual(crafting.consume_item("potion"),
                         "ERR_UNAVAILABLE")
        self.assertEqual(crafting.count("bogus"), -1)

    def test_recipe_invariants_no_self_consumption(self):
        for recipe_id, recipe in CraftingMirror.RECIPES.items():
            self.assertIn(recipe["output"], CraftingMirror.ITEMS)
            self.assertGreater(recipe["yield"], 0, recipe_id)
            self.assertNotIn(recipe["output"],
                             recipe["ingredients"], recipe_id)
            for item_id, amount in recipe["ingredients"].items():
                self.assertIn(item_id, CraftingMirror.ITEMS)
                self.assertGreater(amount, 0, recipe_id)

    def test_signals_only_on_mutation(self):
        crafting = CraftingMirror()
        crafting.craft("sword")        # refused: no intermediates
        crafting.craft("plank")
        crafting.craft("iron_ingot", 2)
        crafting.craft("sword")
        crafting.craft("potion")
        crafting.craft("campfire")     # refused: wood 2 < 3
        crafting.add_item("wood", 2)
        crafting.craft("campfire")
        crafting.consume_item("potion")
        crafting.consume_item("potion")  # refused: none left
        self.assertEqual(crafting.crafted_count, 5)
        self.assertEqual(crafting.changed_count, 7)

    def test_save_load_roundtrip(self):
        crafting = CraftingMirror()
        crafting.craft("plank")
        crafting.craft("iron_ingot", 2)
        crafting.craft("sword")
        data = crafting.save_data()
        other = CraftingMirror()
        self.assertEqual(other.load_data(copy.deepcopy(data)), "OK")
        self.assertEqual(other.snapshot(), crafting.snapshot())
        self.assertEqual(other.count("sword"), 1)

    def test_load_validation_refused_unchanged(self):
        crafting = CraftingMirror()
        before = crafting.snapshot()
        bad_cases = [
            {"items": {"bogus": 1}},
            {"items": {"wood": -3}},
            {"items": {"wood": "lots"}},
            {"items": {"wood": True}},
            {"vault": {"wood": 3}},
            {"items": {"wood": 3}, "wallet": {"gold": 1}},
        ]
        for data in bad_cases:
            self.assertEqual(crafting.load_data(copy.deepcopy(data)),
                             "ERR_INVALID_DATA", data)
            self.assertEqual(crafting.snapshot(), before, data)
        # Missing entries default to 0.
        self.assertEqual(
            crafting.load_data({"items": {"wood": 9}}), "OK")
        self.assertEqual(crafting.count("wood"), 9)
        self.assertEqual(crafting.count("stone"), 0)


if __name__ == "__main__":
    unittest.main()
