extends Node2D
## Demo: 1 might, 2 regen, 3 poison, 4 shield, 5 weaken,
## 6 haste, D dispel debuffs, R reset. M = might via the
## apply_might InputMap action. Tick HP moves the demo pool.
## PROTOTYPE — NOT SHIPPED.

const Buffs := preload("res://buffs.gd")
const KEYS: Dictionary = {KEY_1: "might", KEY_2: "regen",
	KEY_3: "poison", KEY_4: "shield", KEY_5: "weaken",
	KEY_6: "haste"}

var effects = Buffs.new()
var hp := 100
var last_note := "ready"

@onready var status: Label = $Status


func _ready() -> void:
	effects.ticked.connect(func(_id: String, amount: int) -> void:
		hp = clampi(hp + amount, 0, 999))
	effects.expired.connect(func(id: String) -> void:
		last_note = "%s expired" % id)
	_refresh()


func _process(delta: float) -> void:
	if effects.advance(delta) != 0 or not effects.active_ids().is_empty():
		_refresh()


func apply_demo(id: String) -> Error:
	var err: Error = effects.apply(id)
	last_note = "%s applied" % id if err == OK \
		else "%s refused" % id
	_refresh()
	return err


func dispel_demo() -> int:
	var removed: int = effects.dispel_tag("debuff")
	last_note = "dispelled %d debuff(s)" % removed
	_refresh()
	return removed


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("apply_might"):
		apply_demo("might")
	elif event is InputEventKey and event.pressed and not event.echo:
		if KEYS.has(event.physical_keycode):
			apply_demo(str(KEYS[event.physical_keycode]))
		elif event.physical_keycode == KEY_D:
			dispel_demo()
		elif event.physical_keycode == KEY_R:
			effects.clear()
			hp = 100
			last_note = "reset"
			_refresh()


func _refresh() -> void:
	var parts: Array[String] = []
	for id in effects.active_ids():
		parts.append("%s x%d %.1fs" % [id, effects.stacks(id),
			effects.remaining(id)])
	status.text = "HP %d  ATK %+d  DEF %+d  SPD %+d  (%s)\n%s\n1 might 2 regen 3 poison 4 shield 5 weaken 6 haste  D dispel  R reset" % [
		hp, effects.modifier("attack"), effects.modifier("defense"),
		effects.modifier("speed"), last_note,
		", ".join(parts) if not parts.is_empty() else "no effects"]
