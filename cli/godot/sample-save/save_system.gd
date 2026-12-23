class_name SaveSystem
extends RefCounted
## Minimal JSON save/load (Godot pack template, B-035).
## One real task end to end: "add a save system" + headless test.

const SAVE_PATH := "user://busker_save.json"

static func save_game(state: Dictionary, path: String = SAVE_PATH) -> Error:
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		return FileAccess.get_open_error()
	file.store_string(JSON.stringify(state))
	return OK

static func load_game(path: String = SAVE_PATH) -> Dictionary:
	if not FileAccess.file_exists(path):
		return {}
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		return {}
	var parsed: Variant = JSON.parse_string(file.get_as_text())
	return parsed if parsed is Dictionary else {}
