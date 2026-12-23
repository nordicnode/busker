"""Static + simulation tests for sample-shop.

No Godot engine on this VM: GDScript is NOT executed here. Tests
prove file shape, InputMap alignment, absence of fixture traps,
and shop transaction behaviour via a Python mirror. Engine proof
is tests/engine_test.gd, run headless by whoever has Godot
(E1/E2 owed). PROTOTYPE — NOT SHIPPED.
"""
import copy
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as fh:
        return fh.read()


class ShopMirror:
    """Mirror of shop.gd. Errors are Godot Error names as strings."""

    CATALOGUE = {
        "potion": {"name": "Potion", "buy_price": 30,
                   "sell_price": 12, "stock": 5},
        "sword": {"name": "Sword", "buy_price": 150,
                  "sell_price": 60, "stock": 1},
        "shield": {"name": "Shield", "buy_price": 90,
                   "sell_price": 36, "stock": 2},
        "gem": {"name": "Gem", "buy_price": 200,
                "sell_price": 80, "stock": 1},
    }
    DEFAULT_GOLD = 200

    def __init__(self, starting_gold=DEFAULT_GOLD):
        self._gold = max(0, starting_gold)
        self._stock = {k: v["stock"] for k, v in self.CATALOGUE.items()}
        self._owned = {k: 0 for k in self.CATALOGUE}
        self.bought_count = 0
        self.sold_count = 0
        self.changed_count = 0

    def is_known(self, item_id):
        return item_id in self.CATALOGUE

    def gold(self):
        return self._gold

    def stock(self, item_id):
        return self._stock.get(item_id, -1)

    def owned(self, item_id):
        return self._owned.get(item_id, -1)

    def buy_price(self, item_id):
        if not self.is_known(item_id):
            return -1
        return self.CATALOGUE[item_id]["buy_price"]

    def sell_price(self, item_id):
        if not self.is_known(item_id):
            return -1
        return self.CATALOGUE[item_id]["sell_price"]

    def total_buy_cost(self, item_id, quantity=1):
        if not self.is_known(item_id) or quantity <= 0:
            return -1
        return self.buy_price(item_id) * quantity

    def total_sell_value(self, item_id, quantity=1):
        if not self.is_known(item_id) or quantity <= 0:
            return -1
        return self.sell_price(item_id) * quantity

    def can_afford(self, item_id, quantity=1):
        total = self.total_buy_cost(item_id, quantity)
        return total >= 0 and self._gold >= total

    def can_buy(self, item_id, quantity=1):
        return self.can_afford(item_id, quantity) \
            and self.stock(item_id) >= quantity

    def buy(self, item_id, quantity=1):
        if not self.is_known(item_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        if self.stock(item_id) < quantity:
            return "ERR_UNAVAILABLE"
        total = self.total_buy_cost(item_id, quantity)
        if self._gold < total:
            return "ERR_UNAVAILABLE"
        self._gold -= total
        self._stock[item_id] -= quantity
        self._owned[item_id] += quantity
        self.bought_count += 1
        self.changed_count += 1
        return "OK"

    def sell(self, item_id, quantity=1):
        if not self.is_known(item_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        if self.owned(item_id) < quantity:
            return "ERR_UNAVAILABLE"
        total = self.total_sell_value(item_id, quantity)
        self._gold += total
        self._owned[item_id] -= quantity
        self._stock[item_id] += quantity
        self.sold_count += 1
        self.changed_count += 1
        return "OK"

    def restock(self, item_id, quantity=1):
        if not self.is_known(item_id) or quantity <= 0:
            return "ERR_INVALID_PARAMETER"
        self._stock[item_id] += quantity
        self.changed_count += 1
        return "OK"

    def grant_gold(self, amount):
        if amount <= 0:
            return "ERR_INVALID_PARAMETER"
        self._gold += amount
        self.changed_count += 1
        return "OK"

    def save_data(self):
        return {"wallet": {"gold": self._gold},
                "stock": dict(self._stock),
                "owned": dict(self._owned)}

    def load_data(self, sections):
        """Mirror of load() validation over parsed ConfigFile data."""
        for section, entries in sections.items():
            if section not in ("wallet", "stock", "owned"):
                return "ERR_INVALID_DATA"
            for key, value in entries.items():
                if section == "wallet" and key != "gold":
                    return "ERR_INVALID_DATA"
                if section != "wallet" and not self.is_known(key):
                    return "ERR_INVALID_DATA"
                if type(value) is not int or value < 0:
                    return "ERR_INVALID_DATA"
        if "gold" not in sections.get("wallet", {}):
            return "ERR_INVALID_DATA"
        self._gold = sections["wallet"]["gold"]
        for item_id in self.CATALOGUE:
            self._stock[item_id] = sections.get("stock", {}).get(item_id, 0)
            self._owned[item_id] = sections.get("owned", {}).get(item_id, 0)
        self.changed_count += 1
        return "OK"

    def snapshot(self):
        return (self._gold, dict(self._stock), dict(self._owned))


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
            ".gitignore", "README.md", "main.gd", "main.tscn",
            "project.godot", "shop.gd", "tests/engine_test.gd",
            "tests/test_sample_shop.py",
        ])

    def test_no_uid_bom_crlf(self):
        for rel in ("project.godot", "shop.gd", "main.gd",
                    "main.tscn", "tests/engine_test.gd"):
            with open(os.path.join(ROOT, rel), "rb") as fh:
                raw = fh.read()
            self.assertNotIn(b"uid://", raw, rel)
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), rel)
            self.assertNotIn(b"\r\n", raw, rel)

    def test_inputmap_shop_physical_b(self):
        project = read("project.godot")
        self.assertIn("shop={", project)
        self.assertIn('"physical_keycode":66', project)
        self.assertIn('"deadzone": 0.5', project)
        self.assertIn('run/main_scene="res://main.tscn"', project)
        self.assertNotIn("[autoload]", project)

    def test_shop_shape(self):
        src = read("shop.gd")
        for needle in ("extends RefCounted", "signal changed",
                       "signal bought", "signal sold",
                       "const CATALOGUE", "const DEFAULT_GOLD := 200",
                       '"buy_price": 30', '"sell_price": 12',
                       '"buy_price": 150', '"sell_price": 60',
                       "func buy(", "func sell(", "func restock(",
                       "func grant_gold(", "func can_afford(",
                       "func can_buy(", "func save(", "func load(",
                       "ERR_INVALID_PARAMETER", "ERR_UNAVAILABLE",
                       "ERR_INVALID_DATA", "ERR_FILE_NOT_FOUND"):
            self.assertIn(needle, src)

    def test_main_and_scene_shape(self):
        main = read("main.gd")
        for needle in ('preload("res://shop.gd")',
                       'is_action_pressed("shop")',
                       "KEY_1", "KEY_4", "KEY_G", "KEY_R",
                       "shop.changed.connect", "user://shop.cfg"):
            self.assertIn(needle, main)
        scene = read("main.tscn")
        for needle in ('name="Main"', 'name="Status"',
                       'name="ShopPanel"', 'name="Listing"',
                       "load_steps=2"):
            self.assertIn(needle, scene)

    def test_engine_draft_markers(self):
        engine = read("tests/engine_test.gd")
        self.assertIn("SAMPLE_SHOP_PASS", engine)
        self.assertIn("SAMPLE_SHOP_FAIL", engine)
        self.assertIn("Input.parse_input_event", engine)


class TestShopMirror(unittest.TestCase):
    def test_buy_sell_sequence(self):
        shop = ShopMirror()
        self.assertEqual(shop.gold(), 200)
        self.assertEqual(shop.buy("potion", 2), "OK")
        self.assertEqual((shop.gold(), shop.stock("potion"),
                          shop.owned("potion")), (140, 3, 2))
        self.assertEqual(shop.grant_gold(100), "OK")
        self.assertEqual(shop.buy("sword"), "OK")
        self.assertEqual((shop.gold(), shop.stock("sword")), (90, 0))
        self.assertEqual(shop.sell("potion"), "OK")
        self.assertEqual((shop.gold(), shop.owned("potion"),
                          shop.stock("potion")), (102, 1, 4))

    def test_unaffordable_and_out_of_stock_refused_unchanged(self):
        shop = ShopMirror()
        shop.buy("potion", 2)  # gold 140
        before = shop.snapshot()
        self.assertFalse(shop.can_afford("sword"))
        self.assertFalse(shop.can_buy("sword"))
        self.assertEqual(shop.buy("sword"), "ERR_UNAVAILABLE")
        self.assertEqual(shop.snapshot(), before)
        shop.grant_gold(100)
        shop.buy("sword")  # stock 0
        before = shop.snapshot()
        self.assertTrue(shop.can_afford("sword") is False)  # gold 90
        self.assertEqual(shop.buy("sword"), "ERR_UNAVAILABLE")
        self.assertEqual(shop.snapshot(), before)

    def test_invalid_and_oversell_refused_unchanged(self):
        shop = ShopMirror()
        shop.buy("potion")
        before = shop.snapshot()
        self.assertEqual(shop.buy("bogus"), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.buy("potion", 0), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.buy("potion", -2), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.sell("bogus"), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.sell("potion", 2), "ERR_UNAVAILABLE")
        self.assertEqual(shop.sell("shield"), "ERR_UNAVAILABLE")
        self.assertEqual(shop.restock("bogus"), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.grant_gold(0), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.grant_gold(-50), "ERR_INVALID_PARAMETER")
        self.assertEqual(shop.snapshot(), before)

    def test_no_arbitrage_sell_below_buy(self):
        for item_id, entry in ShopMirror.CATALOGUE.items():
            self.assertLess(entry["sell_price"], entry["buy_price"], item_id)
            self.assertGreater(entry["sell_price"], 0, item_id)
        shop = ShopMirror()
        shop.buy("potion")
        shop.sell("potion")
        self.assertEqual(shop.gold(), 200 - 30 + 12)
        self.assertEqual(shop.stock("potion"), 5)

    def test_restock_and_can_buy(self):
        shop = ShopMirror(1000)
        self.assertTrue(shop.can_buy("gem"))
        shop.buy("gem")
        self.assertFalse(shop.can_buy("gem"))  # stock 0, gold fine
        self.assertTrue(shop.can_afford("gem"))
        self.assertEqual(shop.restock("gem", 2), "OK")
        self.assertTrue(shop.can_buy("gem", 2))
        self.assertFalse(shop.can_buy("gem", 3))

    def test_unknown_queries_and_negative_start_clamp(self):
        shop = ShopMirror(-50)
        self.assertEqual(shop.gold(), 0)
        self.assertEqual(shop.stock("bogus"), -1)
        self.assertEqual(shop.owned("bogus"), -1)
        self.assertEqual(shop.buy_price("bogus"), -1)
        self.assertEqual(shop.sell_price("bogus"), -1)
        self.assertEqual(shop.total_buy_cost("potion", 0), -1)
        self.assertEqual(shop.total_sell_value("potion", 3), 36)

    def test_signals_only_on_mutation(self):
        shop = ShopMirror()
        shop.buy("potion", 2)
        shop.buy("sword")       # refused: unaffordable
        shop.grant_gold(100)
        shop.buy("sword")
        shop.buy("sword")       # refused: out of stock
        shop.sell("potion")
        shop.sell("potion", 5)  # refused: over-sell
        shop.restock("sword", 2)
        self.assertEqual(shop.bought_count, 2)
        self.assertEqual(shop.sold_count, 1)
        self.assertEqual(shop.changed_count, 5)

    def test_save_load_roundtrip(self):
        shop = ShopMirror()
        shop.buy("potion", 2)
        shop.grant_gold(100)
        shop.buy("sword")
        shop.sell("potion")
        data = shop.save_data()
        other = ShopMirror(0)
        self.assertEqual(other.load_data(copy.deepcopy(data)), "OK")
        self.assertEqual(other.snapshot(), shop.snapshot())
        self.assertEqual(other.gold(), 102)

    def test_load_validation_refused_unchanged(self):
        shop = ShopMirror()
        before = shop.snapshot()
        bad_cases = [
            {"wallet": {"gold": -5}},
            {"wallet": {"gold": "lots"}},
            {"wallet": {"gold": True}},
            {"wallet": {"gold": 10}, "stock": {"bogus": 1}},
            {"wallet": {"gold": 10}, "owned": {"potion": -1}},
            {"wallet": {"gold": 10}, "vault": {"gold": 1}},
            {"wallet": {"silver": 10}},
            {"stock": {"potion": 1}},  # missing gold
            {},
        ]
        for data in bad_cases:
            self.assertEqual(shop.load_data(copy.deepcopy(data)),
                             "ERR_INVALID_DATA", data)
            self.assertEqual(shop.snapshot(), before, data)
        # Missing stock/owned entries default to 0.
        self.assertEqual(shop.load_data({"wallet": {"gold": 42}}), "OK")
        self.assertEqual(shop.gold(), 42)
        self.assertEqual(shop.stock("potion"), 0)


if __name__ == "__main__":
    unittest.main()
