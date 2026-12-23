extends Node2D
## Demo: 1/2/3 buy potion/sword/shield, 4/5/6 sell them back,
## G earn 50 gold, R reset, B toggles the shop panel.
## State persists to user://shop.cfg after each change.
## PROTOTYPE — NOT SHIPPED.

const Shop := preload("res://shop.gd")
const SAVE_PATH := "user://shop.cfg"
const BUY_KEYS := {KEY_1: "potion", KEY_2: "sword", KEY_3: "shield"}
const SELL_KEYS := {KEY_4: "potion", KEY_5: "sword", KEY_6: "shield"}

var shop := Shop.new()

@onready var panel: PanelContainer = $ShopPanel
@onready var listing: Label = $ShopPanel/Listing
@onready var status: Label = $Status


func _ready() -> void:
	shop.changed.connect(_refresh)
	# Missing save = fresh wallet; a corrupt save is left untouched
	# on disk and the fresh state stands until the next change saves.
	shop.load(SAVE_PATH)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("shop"):
		panel.visible = not panel.visible
	elif event is InputEventKey and event.pressed and not event.echo:
		if BUY_KEYS.has(event.physical_keycode):
			_buy(BUY_KEYS[event.physical_keycode])
		elif SELL_KEYS.has(event.physical_keycode):
			_sell(SELL_KEYS[event.physical_keycode])
		elif event.physical_keycode == KEY_G:
			shop.grant_gold(50)
			shop.save(SAVE_PATH)
			status.text = "earned 50 gold"
		elif event.physical_keycode == KEY_R:
			_reset()


func _buy(item_id: String) -> void:
	var err := shop.buy(item_id)
	if err == OK:
		shop.save(SAVE_PATH)
		status.text = "bought %s for %d gold" % [item_id, shop.buy_price(item_id)]
	elif shop.stock(item_id) < 1:
		status.text = "%s is out of stock" % item_id
	else:
		status.text = "not enough gold for %s (%d)" % [item_id, shop.buy_price(item_id)]


func _sell(item_id: String) -> void:
	var err := shop.sell(item_id)
	if err == OK:
		shop.save(SAVE_PATH)
		status.text = "sold %s for %d gold" % [item_id, shop.sell_price(item_id)]
	else:
		status.text = "no %s to sell" % item_id


func _reset() -> void:
	shop = Shop.new()
	shop.changed.connect(_refresh)
	if FileAccess.file_exists(SAVE_PATH):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(SAVE_PATH))
	status.text = "shop reset"
	_refresh()


func _refresh() -> void:
	var lines: Array[String] = ["Shop (B toggles)", "Gold: %d" % shop.gold()]
	for item_id in shop.item_ids():
		lines.append("%s buy %d sell %d stock %d owned %d" % [
			item_id, shop.buy_price(item_id), shop.sell_price(item_id),
			shop.stock(item_id), shop.owned(item_id)])
	listing.text = "\n".join(lines)
