extends Node2D
## Quest-log UI demo. PROTOTYPE — NOT SHIPPED.
## Main owns the demo quest data; the panel only displays it.
## L opens/closes the log, 1/2/3 switch filter, Up/Down
## select, T tracks the selected quest, Space advances the
## first unfinished objective of the selected active quest
## (completing it untracks it and unlocks the next quest).

const QuestLogPanelScene := preload("res://quest_log.gd")

var _quests: Array = []
var _panel: CanvasLayer
var _status: Label


func _ready() -> void:
	_quests = [
		{"id": "errands", "title": "Errands", "state": "active",
			"description": "Help Ada around the village.",
			"objectives": [
				{"text": "Collect coins", "current": 1, "target": 3},
				{"text": "Talk to Ada", "current": 0, "target": 1},
			]},
		{"id": "training", "title": "Training",
			"state": "not_started",
			"description": "Unlocks after Errands.",
			"objectives": [
				{"text": "Hit the dummy", "current": 0, "target": 2},
				{"text": "Reach the flag", "current": 0, "target": 1},
			]},
		{"id": "old_debt", "title": "An Old Debt",
			"state": "complete",
			"description": "Settled last spring.",
			"objectives": [
				{"text": "Repay Bram", "current": 50, "target": 50},
			]},
		{"id": "lost_cat", "title": "Lost Cat", "state": "failed",
			"description": "The cat came home on its own.",
			"objectives": [
				{"text": "Find Miso", "current": 0, "target": 1},
			]},
	]
	_panel = QuestLogPanelScene.new()
	add_child(_panel)
	_status = $UI/Status
	_panel.set_quests(_quests)
	_panel.toggle_track("errands")
	_set_status("L quest log - Space advance selected quest")


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("quest_log"):
		_panel.toggle()
		_set_status("Quest log " +
				("open" if _panel.is_open() else "closed"))
	elif event.is_action_pressed("track_quest"):
		var selected: String = _panel.selected_id()
		if selected == "":
			_set_status("Nothing selected to track")
		else:
			var err: Error = _panel.toggle_track(selected)
			_set_status("Track " + selected + ": " +
					("OK" if err == OK else "refused"))
	elif event.is_action_pressed("advance_quest"):
		advance_selected()
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		match event.physical_keycode:
			KEY_1:
				_panel.set_filter("active")
			KEY_2:
				_panel.set_filter("complete")
			KEY_3:
				_panel.set_filter("all")


func advance_selected() -> bool:
	## Advances the first unfinished objective of the selected
	## active quest by one. Returns false (changing nothing)
	## when the selection is empty, not active, or finished.
	var selected: String = _panel.selected_id()
	for entry in _quests:
		if entry["id"] != selected or entry["state"] != "active":
			continue
		for obj in entry["objectives"]:
			if obj["current"] < obj["target"]:
				obj["current"] += 1
				if _all_done(entry):
					entry["state"] = "complete"
					_unlock_next(entry["id"])
					_set_status(entry["title"] + " complete!")
				else:
					_set_status(entry["title"] + ": " +
							obj["text"] + " " +
							str(obj["current"]) + "/" +
							str(obj["target"]))
				_panel.set_quests(_quests)
				return true
		return false
	_set_status("Selected quest cannot advance")
	return false


func _all_done(entry: Dictionary) -> bool:
	for obj in entry["objectives"]:
		if obj["current"] < obj["target"]:
			return false
	return true


func _unlock_next(completed_id: String) -> void:
	if completed_id != "errands":
		return
	for entry in _quests:
		if entry["id"] == "training" \
				and entry["state"] == "not_started":
			entry["state"] = "active"


func _set_status(text: String) -> void:
	if _status != null:
		_status.text = text
