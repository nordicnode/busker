extends Node2D
## Demo: H hurt 15, J heal 15, K max +20, R reset.
## PROTOTYPE — NOT SHIPPED. Health lives here; the HUD only
## displays what set_health is told.

var current: int = 100
var max_health: int = 100

@onready var hud: CanvasLayer = $Hud
@onready var status: Label = $Status


func _ready() -> void:
	hud.set_health(current, max_health)
	_refresh("ready")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("hurt"):
		current = maxi(0, current - 15)
		hud.set_health(current, max_health)
		_refresh("hurt")
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_J:
				current = mini(max_health, current + 15)
				hud.set_health(current, max_health)
				_refresh("healed")
			KEY_K:
				max_health += 20
				current += 20
				hud.set_health(current, max_health)
				_refresh("max up")
			KEY_R:
				current = max_health
				hud.set_health(current, max_health)
				_refresh("reset")


func _refresh(note: String) -> void:
	status.text = "HP %d/%d (%s)  H hurt J heal K max+20 R reset" % [
		current, max_health, note]
