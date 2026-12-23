extends Node2D
## Demo: X gain 40 XP, K gain 75 (kill), 1/2/3 spend a point on
## attack/defense/vitality, R reset. Persists to user://levelup.cfg
## after each change; R deletes the save. PROTOTYPE — NOT SHIPPED.

const Levelup := preload("res://levelup.gd")
const SAVE_PATH := "user://levelup.cfg"

var progress = Levelup.new()
var last_level_up := 0

@onready var status: Label = $Status
@onready var bar: ColorRect = $Bar


func _ready() -> void:
	progress.level_up.connect(func(new_level: int) -> void:
		last_level_up = new_level)
	var err: Error = progress.load_from(SAVE_PATH)
	_refresh("loaded" if err == OK else "fresh start")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("gain_xp"):
		_gain(40)
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.physical_keycode:
			KEY_K:
				_gain(75)
			KEY_1:
				_spend("attack")
			KEY_2:
				_spend("defense")
			KEY_3:
				_spend("vitality")
			KEY_R:
				progress.reset()
				if FileAccess.file_exists(SAVE_PATH):
					DirAccess.remove_absolute(SAVE_PATH)
				last_level_up = 0
				_refresh("reset")


func _gain(amount: int) -> void:
	last_level_up = 0
	var applied: int = progress.gain_xp(amount)
	if applied > 0:
		progress.save(SAVE_PATH)
	var note := "gained %d XP" % applied
	if last_level_up > 0:
		note += " — LEVEL UP to %d!" % last_level_up
	if progress.is_max_level():
		note += " (max level)"
	_refresh(note)


func _spend(stat: String) -> void:
	var err: Error = progress.spend_point(stat)
	if err == OK:
		progress.save(SAVE_PATH)
		_refresh("spent on %s" % stat)
	elif err == ERR_UNAVAILABLE:
		_refresh("no points to spend")
	else:
		_refresh("cannot spend on %s" % stat)


func _refresh(note: String) -> void:
	status.text = "Lv %d  XP %d (%d/%d to next)  points %d  HP %d ATK %d DEF %d  (%s)\nX +40XP  K +75XP  1/2/3 spend atk/def/vit  R reset" % [
		progress.level(), progress.total_xp, progress.xp_into_level(),
		progress.xp_into_level() + progress.xp_to_next(),
		progress.unspent_points(), progress.max_health(),
		progress.attack(), progress.defense(), note]
	bar.size.x = 400.0 * progress.fraction()
	bar.color = Color(0.9, 0.75, 0.2) if not progress.is_max_level() \
		else Color(0.6, 0.4, 0.95)
