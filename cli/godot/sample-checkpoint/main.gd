extends Node2D
## Checkpoint/respawn loop. PROTOTYPE — NOT SHIPPED.
## Main owns the current checkpoint: touching a flag (or calling
## activate_checkpoint) moves the respawn point there, lights only
## that flag, and persists its id so a restart resumes there.
## Death (lethal H damage or falling past KILL_Y) respawns the
## player at the current checkpoint with full health; R respawns
## manually without counting a death. Refusals change nothing:
## unknown id ERR_INVALID_PARAMETER; re-activating the current
## checkpoint is a no-op OK (no signal, no re-save).

signal checkpoint_activated(checkpoint_id)
signal respawned(deaths)

const SAVE_PATH := "user://checkpoint.cfg"
const MAX_HEALTH := 100
const HURT_DAMAGE := 34
const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const KILL_Y := 800.0

var health: int = MAX_HEALTH
var deaths: int = 0
var current_id: String = ""  # "" = level start, no checkpoint yet
var start_position: Vector2

var _checkpoints: Dictionary = {}  # id -> checkpoint node


func _ready() -> void:
	start_position = $Player.global_position
	for node in $Checkpoints.get_children():
		_checkpoints[node.checkpoint_id] = node
		node.touched.connect(_on_checkpoint_touched)
	var saved := load_checkpoint_id()
	if saved != "" and _checkpoints.has(saved):
		_apply(saved, false)
		$Player.global_position = respawn_position()
	_update_status()


func respawn_position() -> Vector2:
	if current_id == "":
		return start_position
	return _checkpoints[current_id].spawn_position()


func activate_checkpoint(checkpoint_id: String) -> int:
	if not _checkpoints.has(checkpoint_id):
		return ERR_INVALID_PARAMETER
	if checkpoint_id == current_id:
		return OK
	_apply(checkpoint_id, true)
	_update_status()
	return OK


func take_damage(amount: int) -> int:
	if amount <= 0:
		return 0
	var dealt := mini(amount, health)
	health -= dealt
	if health == 0:
		_die()
	else:
		_update_status()
	return dealt


func respawn(_manual: bool) -> void:
	$Player.global_position = respawn_position()
	$Player.velocity = Vector2.ZERO
	health = MAX_HEALTH
	respawned.emit(deaths)
	_update_status()


func load_checkpoint_id() -> String:
	# Missing file = fresh start. Wrong type or unknown id is
	# ERR_INVALID_DATA territory: fall back to start, file untouched.
	var cfg := ConfigFile.new()
	if cfg.load(SAVE_PATH) != OK:
		return ""
	var value: Variant = cfg.get_value("checkpoint", "id", "")
	if typeof(value) != TYPE_STRING or not _checkpoints.has(value):
		return ""
	return value


func _apply(checkpoint_id: String, announce: bool) -> void:
	current_id = checkpoint_id
	for id in _checkpoints:
		_checkpoints[id].set_active(id == current_id)
	if announce:
		var cfg := ConfigFile.new()
		cfg.set_value("checkpoint", "id", current_id)
		cfg.save(SAVE_PATH)
		checkpoint_activated.emit(current_id)


func _die() -> void:
	deaths += 1
	respawn(false)


func _on_checkpoint_touched(checkpoint: Node) -> void:
	activate_checkpoint(checkpoint.checkpoint_id)


func _physics_process(delta: float) -> void:
	var player: CharacterBody2D = $Player
	if not player.is_on_floor():
		player.velocity.y += ProjectSettings.get_setting(
			"physics/2d/default_gravity") * delta
	var dir := Input.get_axis("ui_left", "ui_right")
	player.velocity.x = dir * SPEED
	if Input.is_action_just_pressed("jump") and player.is_on_floor():
		player.velocity.y = JUMP_VELOCITY
	player.move_and_slide()
	if player.global_position.y > KILL_Y:
		_die()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("hurt"):
		take_damage(HURT_DAMAGE)
	elif event.is_action_pressed("respawn"):
		respawn(true)


func _update_status() -> void:
	var where := current_id if current_id != "" else "start"
	$Status.text = "HP %d/%d   Deaths %d   Checkpoint: %s   " \
		% [health, MAX_HEALTH, deaths, where] \
		+ "Arrows move, Space jump, H hurt, R respawn"
