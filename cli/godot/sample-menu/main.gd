extends Node2D
## Owns the committed settings store: loads + applies on start,
## binds it to the menu. O (open_settings) or the button opens the
## menu; the status line mirrors committed values only, so staged
## edits are invisible here until Apply.
## PROTOTYPE — NOT SHIPPED.

const SettingsStore := preload("res://settings.gd")

var settings = null

@onready var menu = $SettingsMenu
@onready var status: Label = $Status


func _ready() -> void:
	settings = SettingsStore.new()
	add_child(settings)
	if settings.load_settings() == OK:
		settings.apply_settings()
	menu.bind(settings)
	menu.settings_applied.connect(_refresh_status)
	$OpenButton.pressed.connect(_on_open_pressed)
	_refresh_status()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("open_settings") and not menu.visible:
		menu.open_menu()
		get_viewport().set_input_as_handled()


func _on_open_pressed() -> void:
	menu.open_menu()


func _refresh_status() -> void:
	status.text = "Committed: volume %.0f dB, muted %s, fullscreen %s (O opens settings)" % [
		settings.volume_db, settings.muted, settings.fullscreen,
	]
