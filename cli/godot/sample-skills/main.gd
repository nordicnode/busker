extends Node2D
## Demo: 1-8 unlock in tree order, Shift+1-8 refund one rank,
## G grant a point (grant_point InputMap), R respec.
## Persists to user://skills.cfg after each change.
## PROTOTYPE — NOT SHIPPED. Local draft only; no publish/PR.

const SAVE_PATH := "user://skills.cfg"
const Skills := preload("res://skills.gd")

var tree = Skills.new()
var note := ""

@onready var status: Label = $Status


func _ready() -> void:
	if FileAccess.file_exists(SAVE_PATH):
		tree.load_from(SAVE_PATH)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("grant_point"):
		tree.grant_points(1)
		note = "Granted 1 point."
		_persist()
		return
	if event is InputEventKey and event.pressed and not event.echo:
		var key := (event as InputEventKey).keycode
		if key >= KEY_1 and key <= KEY_8:
			var id: String = Skills.ORDER[key - KEY_1]
			if event.shift_pressed:
				var err: Error = tree.refund_skill(id)
				note = "Refunded %s." % id if err == OK \
					else "Cannot refund %s (locked or needed)." % id
			else:
				var blocker: String = tree.unlock_blocker(id)
				if blocker == "":
					tree.unlock(id)
					note = "Unlocked %s rank %d." % [id, tree.rank(id)]
				else:
					note = "Cannot unlock %s: %s." % [id, blocker]
			_persist()
		elif key == KEY_R:
			var refunded: int = tree.respec()
			note = "Respec refunded %d points." % refunded
			_persist()


func _persist() -> void:
	tree.save(SAVE_PATH)
	_refresh()


func _refresh() -> void:
	var lines: Array[String] = []
	lines.append("Skill points: %d available / %d total  " % [
		tree.available_points(), tree.total_points]
		+ "DMG +%d  MAG +%d  SPD +%d" % [
		tree.damage_bonus(), tree.magic_bonus(), tree.speed_bonus()])
	var branch := ""
	for i in Skills.ORDER.size():
		var id: String = Skills.ORDER[i]
		var def: Dictionary = Skills.SKILLS[id]
		if def["branch"] != branch:
			branch = def["branch"]
			lines.append("[%s]" % branch)
		var blocker: String = tree.unlock_blocker(id)
		var state := "ready" if blocker == "" else blocker
		lines.append("  %d %s rank %d/%d cost %d (%s)" % [
			i + 1, def["name"], tree.rank(id), def["max_rank"],
			def["cost"], state])
	lines.append("1-8 unlock, Shift+1-8 refund, G grant point, R respec")
	if note != "":
		lines.append(note)
	status.text = "\n".join(lines)
