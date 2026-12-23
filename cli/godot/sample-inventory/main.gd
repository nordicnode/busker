extends Node2D
## Demo: 1 add potion, 2 add key, 3 add 10 coins, U use potion,
## I toggles the inventory panel. PROTOTYPE — NOT SHIPPED.

const Inventory := preload("res://inventory.gd")

var inventory := Inventory.new()

@onready var panel: PanelContainer = $InventoryPanel
@onready var listing: Label = $InventoryPanel/Listing
@onready var status: Label = $Status


func _ready() -> void:
	inventory.changed.connect(_refresh)
	inventory.add_item("potion", 3)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("inventory"):
		panel.visible = not panel.visible
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_1:
				_report("potion", inventory.add_item("potion"), 1)
			KEY_2:
				_report("key", inventory.add_item("key"), 1)
			KEY_3:
				_report("coin", inventory.add_item("coin", 10), 10)
			KEY_U:
				status.text = "used potion" if inventory.remove_item("potion") \
						else "no potion to use"


func _report(item_id: String, added: int, wanted: int) -> void:
	status.text = "added %d/%d %s" % [added, wanted, item_id]


func _refresh() -> void:
	var lines: Array[String] = ["Inventory (I toggles)"]
	var current := inventory.slots()
	if current.is_empty():
		lines.append("(empty)")
	for slot in current:
		lines.append("%s x%d" % [slot["id"], slot["count"]])
	listing.text = "\n".join(lines)
