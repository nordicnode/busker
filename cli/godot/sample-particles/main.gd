extends Node2D
## Particle-hit demo. PROTOTYPE — NOT SHIPPED.
## H hits the dummy (burst + flash + HP loss), click bursts
## anywhere, R resets the dummy. Bursts come from the pooled
## HitEffects node; this script owns only the dummy's HP.

const DUMMY_MAX_HP := 100
const HIT_DAMAGE := 25
const FLASH_TIME := 0.12
const HIT_COLOR := Color(1.0, 0.45, 0.3, 1.0)
const CLICK_COLOR := Color(0.5, 0.85, 1.0, 1.0)
const DUMMY_COLOR := Color(0.85, 0.35, 0.35, 1.0)
const DEAD_COLOR := Color(0.35, 0.35, 0.38, 1.0)

var dummy_hp := DUMMY_MAX_HP
var hits := 0

var _flash_left := 0.0

@onready var effects: Node2D = $HitEffects
@onready var dummy_body: Polygon2D = $Dummy/Body
@onready var status: Label = $Status


func _ready() -> void:
	_refresh_status()


func _process(delta: float) -> void:
	if _flash_left > 0.0:
		_flash_left -= delta
		if _flash_left <= 0.0:
			_refresh_dummy_color()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("hit"):
		hit_dummy()
	elif event is InputEventMouseButton and event.pressed \
			and event.button_index == MOUSE_BUTTON_LEFT:
		effects.spawn_burst(get_global_mouse_position(), CLICK_COLOR, 18)
		_refresh_status()
	elif event is InputEventKey and event.pressed \
			and not event.echo \
			and event.physical_keycode == KEY_R:
		reset_dummy()


## One hit on the dummy: burst at its centre, flash, HP
## loss. A dead dummy refuses further hits (returns 0, no
## burst) until reset_dummy().
func hit_dummy() -> int:
	if dummy_hp <= 0:
		return 0
	var dealt := mini(HIT_DAMAGE, dummy_hp)
	dummy_hp -= dealt
	hits += 1
	effects.spawn_burst($Dummy.global_position, HIT_COLOR, 32)
	_flash_left = FLASH_TIME
	dummy_body.color = Color.WHITE
	_refresh_status()
	return dealt


func reset_dummy() -> void:
	dummy_hp = DUMMY_MAX_HP
	hits = 0
	_flash_left = 0.0
	_refresh_dummy_color()
	_refresh_status()


func _refresh_dummy_color() -> void:
	dummy_body.color = DUMMY_COLOR if dummy_hp > 0 else DEAD_COLOR


func _refresh_status() -> void:
	status.text = "Dummy HP %d/%d   Hits %d   Bursts %d (active %d)   " \
		% [dummy_hp, DUMMY_MAX_HP, hits, effects.bursts_spawned,
			effects.active_count()] \
		+ "H = hit dummy, click = burst, R = reset"
