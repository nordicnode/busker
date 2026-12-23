extends Area2D
## One checkpoint flag. PROTOTYPE — NOT SHIPPED.
## Touching it (body in group "player") asks Main to make this
## the respawn point; Main owns which checkpoint is current, so
## exactly one flag is lit at a time. This node only reports the
## touch and shows its own active/inactive colour.

signal touched(checkpoint)

@export var checkpoint_id: String = ""

var is_active: bool = false

const COLOR_IDLE := Color(0.45, 0.45, 0.5)
const COLOR_ACTIVE := Color(0.2, 0.85, 0.35)


func _ready() -> void:
	body_entered.connect(_on_body_entered)
	_refresh()


func spawn_position() -> Vector2:
	return $Spawn.global_position


func set_active(active: bool) -> void:
	if is_active == active:
		return
	is_active = active
	_refresh()


func _refresh() -> void:
	$Flag.color = COLOR_ACTIVE if is_active else COLOR_IDLE


func _on_body_entered(body: Node2D) -> void:
	if body.is_in_group("player"):
		touched.emit(self)
