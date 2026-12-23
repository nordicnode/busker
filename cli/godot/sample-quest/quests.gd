class_name QuestLog
extends RefCounted
## Quest/objective tracker. PROTOTYPE — NOT SHIPPED.
## Definitions are data, validated whole; prerequisites must
## already be defined, so cycles cannot be constructed.
## Objectives progress in parallel; a quest completes once
## when every objective reaches its target.

signal quest_started(quest_id: String)
signal objective_progressed(quest_id: String, objective_id: String,
		current: int, target: int)
signal objective_completed(quest_id: String, objective_id: String)
signal quest_completed(quest_id: String)
signal quest_failed(quest_id: String)
signal quest_abandoned(quest_id: String)
signal quest_reset(quest_id: String)

const STATES := ["not_started", "active", "complete", "failed"]

var _quests: Dictionary = {}  # id -> quest Dictionary
var _order: Array[String] = []


func define_quest(quest_id: String, title: String,
		objectives: Array, prerequisites: Array = []) -> Error:
	if quest_id.is_empty() or title.is_empty():
		return ERR_INVALID_DATA
	if _quests.has(quest_id):
		return ERR_ALREADY_EXISTS
	if objectives.is_empty():
		return ERR_INVALID_DATA
	var seen: Dictionary = {}
	var normalized: Array = []
	for entry in objectives:
		if typeof(entry) != TYPE_DICTIONARY:
			return ERR_INVALID_DATA
		var oid: Variant = entry.get("id", "")
		var text: Variant = entry.get("text", "")
		var target: Variant = entry.get("target", 0)
		if typeof(oid) != TYPE_STRING or oid.is_empty() or seen.has(oid):
			return ERR_INVALID_DATA
		if typeof(text) != TYPE_STRING or text.is_empty():
			return ERR_INVALID_DATA
		if typeof(target) != TYPE_INT or target <= 0:
			return ERR_INVALID_DATA
		seen[oid] = true
		normalized.append({"id": oid, "text": text, "target": target})
	var prereqs: Array[String] = []
	for pre in prerequisites:
		if typeof(pre) != TYPE_STRING or not _quests.has(pre) \
				or prereqs.has(pre):
			return ERR_INVALID_DATA
		prereqs.append(pre)
	var progress: Dictionary = {}
	for obj in normalized:
		progress[obj["id"]] = 0
	_quests[quest_id] = {
		"title": title,
		"objectives": normalized,
		"prerequisites": prereqs,
		"state": "not_started",
		"progress": progress,
	}
	_order.append(quest_id)
	return OK


func quest_ids() -> Array[String]:
	return _order.duplicate()


func has_quest(quest_id: String) -> bool:
	return _quests.has(quest_id)


func title(quest_id: String) -> String:
	if not _quests.has(quest_id):
		return ""
	return _quests[quest_id]["title"]


func state(quest_id: String) -> String:
	if not _quests.has(quest_id):
		return ""
	return _quests[quest_id]["state"]


func objectives(quest_id: String) -> Array:
	## Normalized objectives with live progress, for a tracker UI.
	if not _quests.has(quest_id):
		return []
	var quest: Dictionary = _quests[quest_id]
	var out: Array = []
	for obj in quest["objectives"]:
		var current: int = quest["progress"][obj["id"]]
		out.append({
			"id": obj["id"], "text": obj["text"],
			"current": current, "target": obj["target"],
			"done": current >= obj["target"],
		})
	return out


func objective_progress(quest_id: String, objective_id: String) -> int:
	if not _quests.has(quest_id):
		return -1
	var progress: Dictionary = _quests[quest_id]["progress"]
	if not progress.has(objective_id):
		return -1
	return progress[objective_id]


func prerequisites_met(quest_id: String) -> bool:
	if not _quests.has(quest_id):
		return false
	for pre in _quests[quest_id]["prerequisites"]:
		if _quests[pre]["state"] != "complete":
			return false
	return true


func start_quest(quest_id: String) -> Error:
	if not _quests.has(quest_id):
		return ERR_INVALID_PARAMETER
	var quest: Dictionary = _quests[quest_id]
	if quest["state"] == "active":
		return ERR_ALREADY_IN_USE
	if quest["state"] == "complete":
		return ERR_UNAVAILABLE
	if not prerequisites_met(quest_id):
		return ERR_UNAVAILABLE
	_zero_progress(quest)
	quest["state"] = "active"
	quest_started.emit(quest_id)
	return OK


func progress(quest_id: String, objective_id: String,
		amount: int = 1) -> int:
	## Returns the amount actually applied (clamped at target);
	## 0 means refused or no-op and nothing changed.
	if amount <= 0 or not _quests.has(quest_id):
		return 0
	var quest: Dictionary = _quests[quest_id]
	if quest["state"] != "active":
		return 0
	var target := -1
	for obj in quest["objectives"]:
		if obj["id"] == objective_id:
			target = obj["target"]
	if target < 0:
		return 0
	var current: int = quest["progress"][objective_id]
	var applied: int = mini(amount, target - current)
	if applied <= 0:
		return 0
	current += applied
	quest["progress"][objective_id] = current
	objective_progressed.emit(quest_id, objective_id, current, target)
	if current >= target:
		objective_completed.emit(quest_id, objective_id)
		if _all_done(quest):
			quest["state"] = "complete"
			quest_completed.emit(quest_id)
	return applied


func fail_quest(quest_id: String) -> Error:
	if not _quests.has(quest_id):
		return ERR_INVALID_PARAMETER
	var quest: Dictionary = _quests[quest_id]
	if quest["state"] != "active":
		return ERR_UNAVAILABLE
	quest["state"] = "failed"
	quest_failed.emit(quest_id)
	return OK


func abandon_quest(quest_id: String) -> Error:
	if not _quests.has(quest_id):
		return ERR_INVALID_PARAMETER
	var quest: Dictionary = _quests[quest_id]
	if quest["state"] != "active":
		return ERR_UNAVAILABLE
	_zero_progress(quest)
	quest["state"] = "not_started"
	quest_abandoned.emit(quest_id)
	return OK


func reset_quest(quest_id: String) -> Error:
	if not _quests.has(quest_id):
		return ERR_INVALID_PARAMETER
	var quest: Dictionary = _quests[quest_id]
	_zero_progress(quest)
	quest["state"] = "not_started"
	quest_reset.emit(quest_id)
	return OK


func save(path: String) -> Error:
	var cfg := ConfigFile.new()
	for quest_id in _order:
		var quest: Dictionary = _quests[quest_id]
		cfg.set_value(quest_id, "state", quest["state"])
		var values: Array = []
		for obj in quest["objectives"]:
			values.append(quest["progress"][obj["id"]])
		cfg.set_value(quest_id, "progress", values)
	return cfg.save(path)


func load(path: String) -> Error:
	## Validates the whole file before applying anything; on
	## ERR_INVALID_DATA the live state is untouched. Sections
	## for undefined quests are invalid; a defined quest with
	## no section loads as not_started with zero progress.
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	for section in cfg.get_sections():
		if not _quests.has(section):
			return ERR_INVALID_DATA
	var staged: Dictionary = {}
	for quest_id in _order:
		var quest: Dictionary = _quests[quest_id]
		if not cfg.has_section(quest_id):
			staged[quest_id] = {"state": "not_started",
					"progress": _zero_map(quest)}
			continue
		if not cfg.has_section_key(quest_id, "state") \
				or not cfg.has_section_key(quest_id, "progress"):
			return ERR_INVALID_DATA
		var saved_state: Variant = cfg.get_value(quest_id, "state")
		var saved_progress: Variant = cfg.get_value(quest_id, "progress")
		if typeof(saved_state) != TYPE_STRING \
				or not STATES.has(saved_state):
			return ERR_INVALID_DATA
		if typeof(saved_progress) != TYPE_ARRAY \
				or saved_progress.size() != quest["objectives"].size():
			return ERR_INVALID_DATA
		var progress_map: Dictionary = {}
		var all_full := true
		var all_zero := true
		for i in quest["objectives"].size():
			var obj: Dictionary = quest["objectives"][i]
			var value: Variant = saved_progress[i]
			if typeof(value) != TYPE_INT or value < 0 \
					or value > obj["target"]:
				return ERR_INVALID_DATA
			progress_map[obj["id"]] = value
			if value < obj["target"]:
				all_full = false
			if value > 0:
				all_zero = false
		if saved_state == "complete" and not all_full:
			return ERR_INVALID_DATA
		if saved_state != "complete" and all_full:
			return ERR_INVALID_DATA
		if saved_state == "not_started" and not all_zero:
			return ERR_INVALID_DATA
		staged[quest_id] = {"state": saved_state, "progress": progress_map}
	# A quest that was ever started needs its prerequisites
	# complete in the same file.
	for quest_id in _order:
		if staged[quest_id]["state"] == "not_started":
			continue
		for pre in _quests[quest_id]["prerequisites"]:
			if staged[pre]["state"] != "complete":
				return ERR_INVALID_DATA
	for quest_id in _order:
		_quests[quest_id]["state"] = staged[quest_id]["state"]
		_quests[quest_id]["progress"] = staged[quest_id]["progress"]
	return OK


func _zero_map(quest: Dictionary) -> Dictionary:
	var progress: Dictionary = {}
	for obj in quest["objectives"]:
		progress[obj["id"]] = 0
	return progress


func _zero_progress(quest: Dictionary) -> void:
	quest["progress"] = _zero_map(quest)


func _all_done(quest: Dictionary) -> bool:
	for obj in quest["objectives"]:
		if quest["progress"][obj["id"]] < obj["target"]:
			return false
	return true
