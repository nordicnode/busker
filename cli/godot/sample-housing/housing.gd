extends RefCounted
## Housing-decoration logic — PROTOTYPE, NOT SHIPPED.
## Pure logic, no rendering, no autoload, no RNG:
## eight furniture pieces as data placed on a
## 10x7 room grid. Buying adds to inventory;
## placing consumes one owned piece, rotation
## swaps its footprint, pieces may not overlap,
## leave the room, or cover the two door tiles.
## Removing returns a piece to inventory; moving
## is atomic. Comfort is placed comfort plus a
## variety bonus per distinct category present.
## Refused actions change and emit nothing. The
## whole house persists via ConfigFile,
## whole-file validated.

signal bought(item: String, count: int)
signal placed(item: String, x: int, y: int,
		rotated: bool)
signal removed(item: String, x: int, y: int)
signal moved(item: String, x: int, y: int,
		rotated: bool)
signal sold(item: String, count: int, gained: int)
signal state_changed

const ROOM_W := 10
const ROOM_H := 7
const DOOR_TILES := [[4, 6], [5, 6]]
const START_GOLD := 300
const VARIETY_BONUS := 5
const MAX_BUY := 99
# item: [width, height, price, comfort, category]
const ITEMS := {
	"rug": [3, 2, 30, 5, "decor"],
	"chair": [1, 1, 20, 4, "seating"],
	"table": [2, 1, 40, 6, "table"],
	"sofa": [3, 1, 120, 15, "seating"],
	"bed": [2, 3, 150, 18, "sleep"],
	"lamp": [1, 1, 35, 8, "light"],
	"plant": [1, 1, 25, 7, "decor"],
	"bookshelf": [2, 1, 80, 10, "storage"],
}
const ITEM_ORDER := ["rug", "chair", "table",
	"sofa", "bed", "lamp", "plant", "bookshelf"]
const START_INVENTORY := {"rug": 1, "chair": 2,
	"table": 1, "sofa": 0, "bed": 0, "lamp": 1,
	"plant": 1, "bookshelf": 0}

var _gold = START_GOLD
var _inventory = {}
# each: {"item": String, "x": int, "y": int,
#        "rotated": bool}
var _placements: Array = []
var _bought_total = 0
var _sold_total = 0
var _spent_total = 0
var _earned_total = 0


func _init() -> void:
	reset()


func reset() -> void:
	_gold = START_GOLD
	_inventory = START_INVENTORY.duplicate()
	_placements = []
	_bought_total = 0
	_sold_total = 0
	_spent_total = 0
	_earned_total = 0


func gold() -> int:
	return _gold


func owned(item: String) -> int:
	return int(_inventory.get(item, 0))


func placements() -> Array:
	var out: Array = []
	for p in _placements:
		out.append(p.duplicate())
	return out


func placed_count(item: String = "") -> int:
	var n = 0
	for p in _placements:
		if item == "" or p["item"] == item:
			n += 1
	return n


func bought_total() -> int:
	return _bought_total


func sold_total() -> int:
	return _sold_total


func spent_total() -> int:
	return _spent_total


func earned_total() -> int:
	return _earned_total


static func footprint(item: String,
		rotated: bool) -> Array:
	if not ITEMS.has(item):
		return []
	var data: Array = ITEMS[item]
	if rotated:
		return [data[1], data[0]]
	return [data[0], data[1]]


static func price(item: String) -> int:
	if not ITEMS.has(item):
		return -1
	return int(ITEMS[item][2])


static func sell_price(item: String) -> int:
	if not ITEMS.has(item):
		return -1
	return int(ITEMS[item][2]) / 2


func _cells(item: String, x: int, y: int,
		rotated: bool) -> Array:
	var fp = footprint(item, rotated)
	var cells: Array = []
	for dy in int(fp[1]):
		for dx in int(fp[0]):
			cells.append([x + dx, y + dy])
	return cells


func _fits(item: String, x: int, y: int,
		rotated: bool, ignore: int = -1) -> bool:
	if not ITEMS.has(item):
		return false
	for cell in _cells(item, x, y, rotated):
		if cell[0] < 0 or cell[1] < 0 \
				or cell[0] >= ROOM_W \
				or cell[1] >= ROOM_H:
			return false
		if DOOR_TILES.has(cell):
			return false
		for i in _placements.size():
			if i == ignore:
				continue
			var p: Dictionary = _placements[i]
			if _cells(p["item"], p["x"], p["y"],
					p["rotated"]).has(cell):
				return false
	return true


func can_place(item: String, x: int, y: int,
		rotated: bool = false) -> bool:
	return owned(item) > 0 \
		and _fits(item, x, y, rotated)


func buy(item: String, count: int = 1) -> int:
	if not ITEMS.has(item) or count < 1 \
			or count > MAX_BUY:
		return ERR_INVALID_PARAMETER
	var cost = price(item) * count
	if cost > _gold:
		return ERR_UNAVAILABLE
	_gold -= cost
	_inventory[item] = owned(item) + count
	_bought_total += count
	_spent_total += cost
	bought.emit(item, count)
	state_changed.emit()
	return OK


func place(item: String, x: int, y: int,
		rotated: bool = false) -> int:
	if not ITEMS.has(item):
		return ERR_INVALID_PARAMETER
	if owned(item) < 1 \
			or not _fits(item, x, y, rotated):
		return ERR_UNAVAILABLE
	_inventory[item] = owned(item) - 1
	_placements.append({"item": item, "x": x,
		"y": y, "rotated": rotated})
	placed.emit(item, x, y, rotated)
	state_changed.emit()
	return OK


func placement_at(x: int, y: int) -> Dictionary:
	for p in _placements:
		if _cells(p["item"], p["x"], p["y"],
				p["rotated"]).has([x, y]):
			return p.duplicate()
	return {}


func _index_at(x: int, y: int) -> int:
	for i in _placements.size():
		var p: Dictionary = _placements[i]
		if _cells(p["item"], p["x"], p["y"],
				p["rotated"]).has([x, y]):
			return i
	return -1


func remove_at(x: int, y: int) -> String:
	var i = _index_at(x, y)
	if i < 0:
		return ""
	var p: Dictionary = _placements[i]
	_placements.remove_at(i)
	_inventory[p["item"]] = owned(p["item"]) + 1
	removed.emit(p["item"], p["x"], p["y"])
	state_changed.emit()
	return p["item"]


func move_at(x: int, y: int, new_x: int,
		new_y: int, rotated: bool) -> int:
	var i = _index_at(x, y)
	if i < 0:
		return ERR_UNAVAILABLE
	var p: Dictionary = _placements[i]
	if not _fits(p["item"], new_x, new_y,
			rotated, i):
		return ERR_UNAVAILABLE
	p["x"] = new_x
	p["y"] = new_y
	p["rotated"] = rotated
	moved.emit(p["item"], new_x, new_y, rotated)
	state_changed.emit()
	return OK


func sell(item: String, count: int = 1) -> int:
	if not ITEMS.has(item) or count < 1 \
			or count > MAX_BUY:
		return ERR_INVALID_PARAMETER
	if owned(item) < count:
		return ERR_UNAVAILABLE
	var gained = sell_price(item) * count
	_inventory[item] = owned(item) - count
	_gold += gained
	_sold_total += count
	_earned_total += gained
	sold.emit(item, count, gained)
	state_changed.emit()
	return OK


func comfort() -> int:
	var total = 0
	var categories = {}
	for p in _placements:
		var data: Array = ITEMS[p["item"]]
		total += int(data[3])
		categories[data[4]] = true
	return total + VARIETY_BONUS * categories.size()


func rating() -> String:
	var score = comfort()
	if score <= 0:
		return "bare"
	if score < 20:
		return "sparse"
	if score < 45:
		return "cozy"
	if score < 75:
		return "comfy"
	return "luxurious"


func free_tiles() -> int:
	var used = {}
	for p in _placements:
		for cell in _cells(p["item"], p["x"],
				p["y"], p["rotated"]):
			used[cell] = true
	return ROOM_W * ROOM_H \
		- DOOR_TILES.size() - used.size()


func save_house(path: String) -> int:
	var cfg = ConfigFile.new()
	cfg.set_value("house", "gold", _gold)
	cfg.set_value("house", "inventory",
		_inventory.duplicate())
	cfg.set_value("house", "placements",
		placements())
	cfg.set_value("house", "bought_total",
		_bought_total)
	cfg.set_value("house", "sold_total",
		_sold_total)
	cfg.set_value("house", "spent_total",
		_spent_total)
	cfg.set_value("house", "earned_total",
		_earned_total)
	return cfg.save(path)


func load_house(path: String) -> int:
	var cfg = ConfigFile.new()
	var err = cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	var gold_v = cfg.get_value("house", "gold", null)
	var inv_v = cfg.get_value("house",
		"inventory", null)
	var place_v = cfg.get_value("house",
		"placements", null)
	var totals = {}
	for key in ["bought_total", "sold_total",
			"spent_total", "earned_total"]:
		totals[key] = cfg.get_value("house", key,
			null)
	if typeof(gold_v) != TYPE_INT or gold_v < 0:
		return ERR_INVALID_DATA
	if typeof(inv_v) != TYPE_DICTIONARY \
			or inv_v.size() != ITEM_ORDER.size():
		return ERR_INVALID_DATA
	for item in ITEM_ORDER:
		if not inv_v.has(item) \
				or typeof(inv_v[item]) != TYPE_INT \
				or inv_v[item] < 0:
			return ERR_INVALID_DATA
	for key in totals:
		if typeof(totals[key]) != TYPE_INT \
				or totals[key] < 0:
			return ERR_INVALID_DATA
	if typeof(place_v) != TYPE_ARRAY:
		return ERR_INVALID_DATA
	var fresh = get_script().new()
	fresh._gold = gold_v
	fresh._inventory = inv_v.duplicate()
	for entry in place_v:
		if typeof(entry) != TYPE_DICTIONARY \
				or entry.size() != 4 \
				or not entry.has("item") \
				or not entry.has("x") \
				or not entry.has("y") \
				or not entry.has("rotated"):
			return ERR_INVALID_DATA
		if typeof(entry["item"]) != TYPE_STRING \
				or not ITEMS.has(entry["item"]) \
				or typeof(entry["x"]) != TYPE_INT \
				or typeof(entry["y"]) != TYPE_INT \
				or typeof(entry["rotated"]) \
					!= TYPE_BOOL:
			return ERR_INVALID_DATA
		if not fresh._fits(entry["item"],
				entry["x"], entry["y"],
				entry["rotated"]):
			return ERR_INVALID_DATA
		fresh._placements.append({
			"item": entry["item"], "x": entry["x"],
			"y": entry["y"],
			"rotated": entry["rotated"]})
	_gold = gold_v
	_inventory = inv_v.duplicate()
	_placements = fresh._placements
	_bought_total = totals["bought_total"]
	_sold_total = totals["sold_total"]
	_spent_total = totals["spent_total"]
	_earned_total = totals["earned_total"]
	state_changed.emit()
	return OK
