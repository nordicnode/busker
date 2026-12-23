extends Node
## Save-system autoload. Schema aligned with the Busker package
## save-system task: {"version": 1, "score": int,
## "player_position": [x, y]} at user://save.json.
## PROTOTYPE — NOT SHIPPED.

const SAVE_PATH := "user://save.json"
const SAVE_VERSION := 1

var score := 0
var player_position := Vector2.ZERO


func save_game() -> Error:
	var data := {
		"version": SAVE_VERSION,
		"score": score,
		"player_position": [player_position.x, player_position.y],
	}
	var file := FileAccess.open(SAVE_PATH, FileAccess.WRITE)
	if file == null:
		return FileAccess.get_open_error()
	if not file.store_string(JSON.stringify(data)):
		return ERR_FILE_CANT_WRITE
	return OK


func load_game() -> Error:
	if not FileAccess.file_exists(SAVE_PATH):
		return ERR_FILE_NOT_FOUND
	var file := FileAccess.open(SAVE_PATH, FileAccess.READ)
	if file == null:
		return FileAccess.get_open_error()
	var parsed: Variant = JSON.parse_string(file.get_as_text())
	if typeof(parsed) != TYPE_DICTIONARY:
		return ERR_INVALID_DATA
	var data: Dictionary = parsed
	var version_value: Variant = data.get("version", 0)
	if not _is_finite_number(version_value):
		return ERR_INVALID_DATA
	if int(version_value) != SAVE_VERSION:
		return ERR_INVALID_DATA
	var score_value: Variant = data.get("score", 0)
	if not _is_finite_number(score_value):
		return ERR_INVALID_DATA
	var pos_value: Variant = data.get("player_position", [0.0, 0.0])
	if typeof(pos_value) != TYPE_ARRAY:
		return ERR_INVALID_DATA
	var pos: Array = pos_value
	if pos.size() != 2:
		return ERR_INVALID_DATA
	if not _is_finite_number(pos[0]) or not _is_finite_number(pos[1]):
		return ERR_INVALID_DATA
	score = int(score_value)
	player_position = Vector2(float(pos[0]), float(pos[1]))
	return OK


func delete_save() -> Error:
	if not FileAccess.file_exists(SAVE_PATH):
		return OK
	return DirAccess.remove_absolute(SAVE_PATH)


func _is_finite_number(value: Variant) -> bool:
	# TYPE_BOOL is distinct from TYPE_INT/TYPE_FLOAT in GDScript,
	# so booleans are rejected here. NaN/Infinity parse as floats
	# in JSON, hence the explicit finite check (the package mock
	# diff omits it; this sample is stricter, schema unchanged).
	if typeof(value) == TYPE_INT:
		return true
	if typeof(value) == TYPE_FLOAT:
		return is_finite(value)
	return false
