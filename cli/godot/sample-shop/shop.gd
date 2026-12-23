extends RefCounted
## Minimal shop: catalogue, finite stock, wallet, owned counts.
## PROTOTYPE — NOT SHIPPED.
## buy/sell are atomic: every check runs before any mutation, so a
## refused transaction changes no gold, stock, or owned count.
## Sell price is always below buy price (no buy/sell arbitrage loop);
## selling returns the item to shop stock, so stock can grow past
## its starting level. Prices are fixed — no haggling or discounts.

signal changed
signal bought(item_id: String, quantity: int, total: int)
signal sold(item_id: String, quantity: int, total: int)

const CATALOGUE := {
	"potion": {"name": "Potion", "buy_price": 30, "sell_price": 12, "stock": 5},
	"sword": {"name": "Sword", "buy_price": 150, "sell_price": 60, "stock": 1},
	"shield": {"name": "Shield", "buy_price": 90, "sell_price": 36, "stock": 2},
	"gem": {"name": "Gem", "buy_price": 200, "sell_price": 80, "stock": 1},
}
const DEFAULT_GOLD := 200

var _gold: int
var _stock: Dictionary = {}
var _owned: Dictionary = {}


func _init(starting_gold: int = DEFAULT_GOLD) -> void:
	# A negative starting wallet is clamped, never a debt.
	_gold = maxi(0, starting_gold)
	for item_id in CATALOGUE:
		_stock[item_id] = CATALOGUE[item_id]["stock"]
		_owned[item_id] = 0


func is_known(item_id: String) -> bool:
	return CATALOGUE.has(item_id)


func item_ids() -> Array[String]:
	var ids: Array[String] = []
	for item_id in CATALOGUE:
		ids.append(item_id)
	return ids


func gold() -> int:
	return _gold


func stock(item_id: String) -> int:
	return _stock.get(item_id, -1)


func owned(item_id: String) -> int:
	return _owned.get(item_id, -1)


func buy_price(item_id: String) -> int:
	if not is_known(item_id):
		return -1
	return CATALOGUE[item_id]["buy_price"]


func sell_price(item_id: String) -> int:
	if not is_known(item_id):
		return -1
	return CATALOGUE[item_id]["sell_price"]


func total_buy_cost(item_id: String, quantity: int = 1) -> int:
	if not is_known(item_id) or quantity <= 0:
		return -1
	return buy_price(item_id) * quantity


func total_sell_value(item_id: String, quantity: int = 1) -> int:
	if not is_known(item_id) or quantity <= 0:
		return -1
	return sell_price(item_id) * quantity


## Gold only; stock is checked separately by buy().
func can_afford(item_id: String, quantity: int = 1) -> bool:
	var total := total_buy_cost(item_id, quantity)
	return total >= 0 and _gold >= total


func can_buy(item_id: String, quantity: int = 1) -> bool:
	return can_afford(item_id, quantity) and stock(item_id) >= quantity


func buy(item_id: String, quantity: int = 1) -> Error:
	if not is_known(item_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	if stock(item_id) < quantity:
		return ERR_UNAVAILABLE
	var total := total_buy_cost(item_id, quantity)
	if _gold < total:
		return ERR_UNAVAILABLE
	_gold -= total
	_stock[item_id] -= quantity
	_owned[item_id] += quantity
	bought.emit(item_id, quantity, total)
	changed.emit()
	return OK


func sell(item_id: String, quantity: int = 1) -> Error:
	if not is_known(item_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	if owned(item_id) < quantity:
		return ERR_UNAVAILABLE
	var total := total_sell_value(item_id, quantity)
	_gold += total
	_owned[item_id] -= quantity
	_stock[item_id] += quantity
	sold.emit(item_id, quantity, total)
	changed.emit()
	return OK


func restock(item_id: String, quantity: int = 1) -> Error:
	if not is_known(item_id) or quantity <= 0:
		return ERR_INVALID_PARAMETER
	_stock[item_id] += quantity
	changed.emit()
	return OK


func grant_gold(amount: int) -> Error:
	if amount <= 0:
		return ERR_INVALID_PARAMETER
	_gold += amount
	changed.emit()
	return OK


func save(path: String = "user://shop.cfg") -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("wallet", "gold", _gold)
	for item_id in CATALOGUE:
		cfg.set_value("stock", item_id, _stock[item_id])
		cfg.set_value("owned", item_id, _owned[item_id])
	return cfg.save(path)


## Whole-file validation first: unknown sections/items, wrong types,
## or negative amounts return ERR_INVALID_DATA and change nothing.
## Missing stock/owned entries default to 0; missing gold is invalid.
func load(path: String = "user://shop.cfg") -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	for section in cfg.get_sections():
		if section not in ["wallet", "stock", "owned"]:
			return ERR_INVALID_DATA
		for key in cfg.get_section_keys(section):
			if section == "wallet" and key != "gold":
				return ERR_INVALID_DATA
			if section != "wallet" and not is_known(key):
				return ERR_INVALID_DATA
			var value: Variant = cfg.get_value(section, key)
			if typeof(value) != TYPE_INT or value < 0:
				return ERR_INVALID_DATA
	if not cfg.has_section_key("wallet", "gold"):
		return ERR_INVALID_DATA
	_gold = cfg.get_value("wallet", "gold")
	for item_id in CATALOGUE:
		_stock[item_id] = cfg.get_value("stock", item_id, 0)
		_owned[item_id] = cfg.get_value("owned", item_id, 0)
	changed.emit()
	return OK
