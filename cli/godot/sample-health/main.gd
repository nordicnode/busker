extends Node2D
## Demo: H hurt 25, J heal 25, R revive, I toggle invulnerable.
## PROTOTYPE — NOT SHIPPED.

const Health := preload("res://health.gd")

var health = Health.new(100)

@onready var status: Label = $Status
@onready var bar: ColorRect = $Bar


func _ready() -> void:
	health.health_changed.connect(_on_health_changed)
	health.died.connect(func() -> void: _refresh("DIED"))
	health.revived.connect(func() -> void: _refresh("revived"))
	_refresh("ready")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("hurt"):
		_refresh("hurt %d" % health.take_damage(25))
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_J:
				_refresh("healed %d" % health.heal(25))
			KEY_R:
				_refresh("revive %s" % health.revive(50))
			KEY_I:
				health.invulnerable = not health.invulnerable
				_refresh("invulnerable %s" % health.invulnerable)


func _on_health_changed(_current: int, _max_health: int) -> void:
	_refresh("changed")


func _refresh(note: String) -> void:
	status.text = "HP %d/%d  dead=%s invuln=%s  (%s)  H hurt J heal R revive I invuln" % [
		health.current, health.max_health, health.is_dead(),
		health.invulnerable, note]
	bar.size.x = 400.0 * health.fraction()
	bar.color = Color(0.2, 0.8, 0.3) if not health.is_dead() else Color(0.8, 0.2, 0.2)
