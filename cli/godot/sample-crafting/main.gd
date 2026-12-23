extends Node2D
## Demo: 1-6 craft plank/campfire/iron_ingot/sword/shield/potion,
## Q/W/E/T/Y gather wood/stone/iron_ore/herb/water, U use a
## potion, R reset, C toggles the crafting panel.
## State persists to user://crafting.cfg after each change.
## PROTOTYPE — NOT SHIPPED.

const Crafting := preload("res://crafting.gd")
const SAVE_PATH := "user://crafting.cfg"
const CRAFT_KEYS := {KEY_1: "plank", KEY_2: "campfire",
	KEY_3: "iron_ingot", KEY_4: "sword", KEY_5: "shield",
	KEY_6: "potion"}
const GATHER_KEYS := {KEY_Q: "wood", KEY_W: "stone",
	KEY_E: "iron_ore", KEY_T: "herb", KEY_Y: "water"}

var crafting := Crafting.new()

@onready var panel: PanelContainer = $CraftingPanel
@onready var listing: Label = $CraftingPanel/Listing
@onready var status: Label = $Status


func _ready() -> void:
	crafting.changed.connect(_refresh)
	# Missing save = starting counts; a corrupt save is left
	# untouched on disk and starting counts stand until the
	# next change saves over it.
	crafting.load(SAVE_PATH)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("crafting"):
		panel.visible = not panel.visible
	elif event is InputEventKey and event.pressed and not event.echo:
		if CRAFT_KEYS.has(event.physical_keycode):
			_craft(CRAFT_KEYS[event.physical_keycode])
		elif GATHER_KEYS.has(event.physical_keycode):
			_gather(GATHER_KEYS[event.physical_keycode])
		elif event.physical_keycode == KEY_U:
			_use_potion()
		elif event.physical_keycode == KEY_R:
			_reset()


func _craft(recipe_id: String) -> void:
	var err := crafting.craft(recipe_id)
	if err == OK:
		crafting.save(SAVE_PATH)
		status.text = "crafted %s" % recipe_id
	else:
		var missing := crafting.missing_ingredients(recipe_id)
		var parts: Array[String] = []
		for item_id in missing:
			parts.append("%d more %s" % [missing[item_id], item_id])
		status.text = "cannot craft %s: need %s" % \
			[recipe_id, ", ".join(parts)]


func _gather(item_id: String) -> void:
	crafting.add_item(item_id, 2)
	crafting.save(SAVE_PATH)
	status.text = "gathered 2 %s" % item_id


func _use_potion() -> void:
	if crafting.consume_item("potion") == OK:
		crafting.save(SAVE_PATH)
		status.text = "used a potion"
	else:
		status.text = "no potion to use"


func _reset() -> void:
	crafting = Crafting.new()
	crafting.changed.connect(_refresh)
	if FileAccess.file_exists(SAVE_PATH):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(SAVE_PATH))
	status.text = "crafting reset"
	_refresh()


func _refresh() -> void:
	var lines: Array[String] = ["Crafting (C toggles)"]
	for item_id in crafting.item_ids():
		lines.append("%s: %d" % [item_id, crafting.count(item_id)])
	for recipe_id in crafting.recipe_ids():
		var needs: Array[String] = []
		var recipe_ingredients := crafting.ingredients(recipe_id)
		for item_id in recipe_ingredients:
			needs.append("%d %s" % [recipe_ingredients[item_id], item_id])
		lines.append("%s: %s -> %d %s (max %d)" % [recipe_id,
			" + ".join(needs), crafting.yield_amount(recipe_id),
			crafting.output_id(recipe_id),
			crafting.max_craftable(recipe_id)])
	listing.text = "\n".join(lines)
