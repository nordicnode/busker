extends Node2D
## Demo scene: walk into the enemy's patrol or its sight range.
## Contact costs HP (with knockback); death respawns at start.
## PROTOTYPE — NOT SHIPPED.

const PLAYER_SPEED := 260.0
const JUMP_VELOCITY := -420.0
const KNOCKBACK := 320.0
const MAX_HEALTH := 100

var health := MAX_HEALTH
var deaths := 0
var _knock_left := 0.0
var start_position := Vector2(100, 536)

@onready var player: CharacterBody2D = $Player
@onready var enemy: CharacterBody2D = $Enemy
@onready var status: Label = $Status


func _ready() -> void:
	enemy.set_target(player)
	enemy.player_hit.connect(_on_player_hit)
	enemy.state_changed.connect(func(_s: String) -> void:
		_refresh_status())
	_refresh_status()


func _physics_process(delta: float) -> void:
	if not player.is_on_floor():
		player.velocity.y += player.get_gravity().y * delta
	if _knock_left > 0.0:
		_knock_left = maxf(0.0, _knock_left - delta)
	else:
		var axis := Input.get_axis("ui_left", "ui_right")
		player.velocity.x = axis * PLAYER_SPEED
	if Input.is_action_just_pressed("jump") and player.is_on_floor():
		player.velocity.y = JUMP_VELOCITY
	player.move_and_slide()


## Damage entry point (enemy contact routes here). Returns the
## damage actually applied; lethal damage respawns at start.
func take_damage(amount: int, from_x: float) -> int:
	if amount <= 0:
		return 0
	var applied := mini(amount, health)
	health -= applied
	if health <= 0:
		deaths += 1
		health = MAX_HEALTH
		player.global_position = start_position
		player.velocity = Vector2.ZERO
		_knock_left = 0.0
	else:
		var away := 1.0 if player.global_position.x >= from_x else -1.0
		player.velocity = Vector2(away * KNOCKBACK, -180.0)
		_knock_left = 0.25
	_refresh_status()
	return applied


func _on_player_hit(damage: int) -> void:
	take_damage(damage, enemy.global_position.x)


func _refresh_status() -> void:
	status.text = "HP %d/%d   Deaths %d   Enemy: %s   " \
		% [health, MAX_HEALTH, deaths, enemy.state] \
		+ "Arrows move, Space jumps — it chases on sight"
