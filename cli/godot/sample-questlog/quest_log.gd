class_name QuestLogPanel
extends CanvasLayer
## Quest-log UI panel. PROTOTYPE — NOT SHIPPED.
## Display only: the game owns quest state and pushes entries
## in with set_quests(); this panel filters, selects, shows
## detail, and pins one active quest to an on-screen tracker.
## Entries are data, validated whole before anything changes:
## {id, title, state, description?, objectives:[{text,
## current, target}]} with state in STATES.

signal opened
signal closed
signal filter_changed(filter: String)
signal selection_changed(quest_id: String)
signal tracked_changed(quest_id: String)

const STATES := ["not_started", "active", "complete", "failed"]
const FILTERS := ["active", "complete", "all"]

var _entries: Array = []  # normalized entry Dictionaries
var _filter: String = "active"
var _selected_id: String = ""
var _tracked_id: String = ""
var _is_open: bool = false

var _panel: PanelContainer
var _list: ItemList
var _detail: Label
var _tracker: Label
var _filter_buttons: Dictionary = {}


func _ready() -> void:
	_build_ui()
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if not _is_open:
		return
	if event.is_action_pressed("ui_cancel"):
		close()
		get_viewport().set_input_as_handled()
	elif event.is_action_pressed("ui_down"):
		move_selection(1)
		get_viewport().set_input_as_handled()
	elif event.is_action_pressed("ui_up"):
		move_selection(-1)
		get_viewport().set_input_as_handled()


func set_quests(entries: Array) -> Error:
	## Validates the whole list first; on ERR_INVALID_DATA the
	## previous entries, selection and tracking are untouched.
	var normalized: Array = []
	var seen: Dictionary = {}
	for entry in entries:
		if typeof(entry) != TYPE_DICTIONARY:
			return ERR_INVALID_DATA
		var qid: Variant = entry.get("id", "")
		var title: Variant = entry.get("title", "")
		var state: Variant = entry.get("state", "")
		var description: Variant = entry.get("description", "")
		var objectives: Variant = entry.get("objectives", null)
		if typeof(qid) != TYPE_STRING or qid.is_empty() \
				or seen.has(qid):
			return ERR_INVALID_DATA
		if typeof(title) != TYPE_STRING or title.is_empty():
			return ERR_INVALID_DATA
		if typeof(state) != TYPE_STRING or not STATES.has(state):
			return ERR_INVALID_DATA
		if typeof(description) != TYPE_STRING:
			return ERR_INVALID_DATA
		if typeof(objectives) != TYPE_ARRAY or objectives.is_empty():
			return ERR_INVALID_DATA
		var objs: Array = []
		for obj in objectives:
			if typeof(obj) != TYPE_DICTIONARY:
				return ERR_INVALID_DATA
			var text: Variant = obj.get("text", "")
			var current: Variant = obj.get("current", -1)
			var target: Variant = obj.get("target", 0)
			if typeof(text) != TYPE_STRING or text.is_empty():
				return ERR_INVALID_DATA
			if typeof(target) != TYPE_INT or target <= 0:
				return ERR_INVALID_DATA
			if typeof(current) != TYPE_INT or current < 0 \
					or current > target:
				return ERR_INVALID_DATA
			objs.append({"text": text, "current": current,
					"target": target})
		seen[qid] = true
		normalized.append({"id": qid, "title": title,
				"state": state, "description": description,
				"objectives": objs})
	_entries = normalized
	# A tracked quest that left "active" (or vanished) untracks.
	if _tracked_id != "":
		var tracked := _find(_tracked_id)
		if tracked.is_empty() or tracked["state"] != "active":
			_tracked_id = ""
			tracked_changed.emit("")
	# Keep the selection if still visible, else first visible.
	if not visible_ids().has(_selected_id):
		var ids := visible_ids()
		_set_selected(ids[0] if not ids.is_empty() else "")
	_refresh()
	return OK


func entries() -> Array:
	return _entries.duplicate(true)


func visible_ids() -> Array[String]:
	var ids: Array[String] = []
	for entry in _entries:
		if _filter == "all" or entry["state"] == _filter:
			ids.append(entry["id"])
	return ids


func filter() -> String:
	return _filter


func set_filter(new_filter: String) -> Error:
	if not FILTERS.has(new_filter):
		return ERR_INVALID_PARAMETER
	if new_filter == _filter:
		_refresh()  # resync toggle buttons after a re-click
		return OK
	_filter = new_filter
	filter_changed.emit(_filter)
	if not visible_ids().has(_selected_id):
		var ids := visible_ids()
		_set_selected(ids[0] if not ids.is_empty() else "")
	_refresh()
	return OK


func selected_id() -> String:
	return _selected_id


func select(quest_id: String) -> Error:
	## Only a quest visible under the current filter can be
	## selected; anything else is refused, selection unchanged.
	if _find(quest_id).is_empty():
		return ERR_INVALID_PARAMETER
	if not visible_ids().has(quest_id):
		return ERR_UNAVAILABLE
	_set_selected(quest_id)
	_refresh()
	return OK


func move_selection(delta: int) -> String:
	## Steps within the visible list, wrapping at both ends.
	## Returns the new selected id ("" when nothing is visible).
	var ids := visible_ids()
	if ids.is_empty() or delta == 0:
		return _selected_id
	var index := ids.find(_selected_id)
	if index < 0:
		index = 0 if delta > 0 else ids.size() - 1
	else:
		index = posmod(index + delta, ids.size())
	_set_selected(ids[index])
	_refresh()
	return _selected_id


func tracked_id() -> String:
	return _tracked_id


func toggle_track(quest_id: String) -> Error:
	## Only an active quest can be tracked; toggling the
	## tracked quest untracks it. Refusals change nothing.
	var entry := _find(quest_id)
	if entry.is_empty():
		return ERR_INVALID_PARAMETER
	if _tracked_id == quest_id:
		_tracked_id = ""
		tracked_changed.emit("")
		_refresh()
		return OK
	if entry["state"] != "active":
		return ERR_UNAVAILABLE
	_tracked_id = quest_id
	tracked_changed.emit(quest_id)
	_refresh()
	return OK


func is_open() -> bool:
	return _is_open


func open() -> void:
	if _is_open:
		return
	_is_open = true
	_refresh()
	opened.emit()


func close() -> void:
	if not _is_open:
		return
	_is_open = false
	_refresh()
	closed.emit()


func toggle() -> void:
	if _is_open:
		close()
	else:
		open()


func detail_text() -> String:
	var entry := _find(_selected_id)
	if entry.is_empty():
		return "No quests here."
	var lines: Array[String] = []
	lines.append(entry["title"] + "  [" + entry["state"] + "]")
	if entry["description"] != "":
		lines.append(entry["description"])
	for obj in entry["objectives"]:
		var mark := "[x]" if obj["current"] >= obj["target"] else "[ ]"
		lines.append("%s %s  %d/%d" % [mark, obj["text"],
				obj["current"], obj["target"]])
	if _tracked_id == entry["id"]:
		lines.append("(tracked)")
	return "\n".join(lines)


func tracker_text() -> String:
	var entry := _find(_tracked_id)
	if entry.is_empty():
		return ""
	var lines: Array[String] = [entry["title"]]
	for obj in entry["objectives"]:
		if obj["current"] < obj["target"]:
			lines.append("- %s  %d/%d" % [obj["text"],
					obj["current"], obj["target"]])
	return "\n".join(lines)


func _find(quest_id: String) -> Dictionary:
	for entry in _entries:
		if entry["id"] == quest_id:
			return entry
	return {}


func _set_selected(quest_id: String) -> void:
	if quest_id == _selected_id:
		return
	_selected_id = quest_id
	selection_changed.emit(quest_id)


func _build_ui() -> void:
	_tracker = Label.new()
	_tracker.position = Vector2(16, 12)
	add_child(_tracker)

	_panel = PanelContainer.new()
	_panel.position = Vector2(276, 74)
	_panel.custom_minimum_size = Vector2(600, 500)
	add_child(_panel)
	var vbox := VBoxContainer.new()
	_panel.add_child(vbox)

	var heading := Label.new()
	heading.text = "Quest Log"
	vbox.add_child(heading)

	var filters := HBoxContainer.new()
	vbox.add_child(filters)
	for f in FILTERS:
		var button := Button.new()
		button.text = f.capitalize()
		button.toggle_mode = true
		button.pressed.connect(set_filter.bind(f))
		filters.add_child(button)
		_filter_buttons[f] = button

	_list = ItemList.new()
	_list.custom_minimum_size = Vector2(560, 180)
	_list.item_selected.connect(_on_item_selected)
	vbox.add_child(_list)

	_detail = Label.new()
	_detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	vbox.add_child(_detail)

	var hint := Label.new()
	hint.text = "Up/Down select - T track - Esc close"
	vbox.add_child(hint)


func _on_item_selected(index: int) -> void:
	var ids := visible_ids()
	if index >= 0 and index < ids.size():
		select(ids[index])


func _refresh() -> void:
	if _panel == null:
		return
	_panel.visible = _is_open
	_tracker.text = tracker_text()
	_tracker.visible = _tracked_id != ""
	for f in FILTERS:
		_filter_buttons[f].button_pressed = f == _filter
	_list.clear()
	var ids := visible_ids()
	for qid in ids:
		var entry := _find(qid)
		var label: String = entry["title"]
		if qid == _tracked_id:
			label += "  (tracked)"
		_list.add_item(label)
	var index := ids.find(_selected_id)
	if index >= 0:
		_list.select(index)
	_detail.text = detail_text()
