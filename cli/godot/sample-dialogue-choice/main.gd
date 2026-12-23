extends Node2D
## Dialogue-choice demo — PROTOTYPE, NOT SHIPPED.
## 1-4 pick an available choice, Space restarts
## the conversation (records kept), R resets
## everything. Persists to
## user://dialogue_choice.cfg.

const DialogueChoice := preload(
	"res://dialogue_choice.gd")
const SAVE_PATH := "user://dialogue_choice.cfg"

var _dialogue = DialogueChoice.new()
var _message := ""


func _ready() -> void:
	_dialogue.load_dialogue(SAVE_PATH)
	_refresh()


func _save() -> void:
	_dialogue.save_dialogue(SAVE_PATH)


func _refresh() -> void:
	$Message.text = _message
	$Speaker.text = _dialogue.speaker()
	$Line.text = _dialogue.text()
	var lines: Array = []
	var number := 1
	for choice in _dialogue.choices():
		if choice["available"]:
			lines.append("%d. %s" % [number,
				choice["text"]])
			number += 1
		else:
			lines.append("- %s (%s)" % [choice["text"],
				choice["lock_reason"]])
	if _dialogue.is_finished():
		lines.append("Ending: %s. Space to restart."
			% _dialogue.ending())
	$Choices.text = "\n".join(
		PackedStringArray(lines))
	$Status.text = "gold %d  reputation %d  flags %s" \
		% [_dialogue.gold(), _dialogue.reputation(),
			", ".join(PackedStringArray(
				_dialogue.flags()))
				if not _dialogue.flags().is_empty()
				else "none"] \
		+ "  completed %d  endings %s" \
		% [_dialogue.completed(),
			", ".join(PackedStringArray(
				_dialogue.endings_seen()))
				if not _dialogue.endings_seen() \
					.is_empty()
				else "none"]
	queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("restart_dialogue"):
		_dialogue.restart()
		_message = "A new conversation."
		_save()
		_refresh()
		get_viewport().set_input_as_handled()
		return
	if event is InputEventKey and event.pressed \
			and not event.echo:
		var key := (event as InputEventKey).physical_keycode
		if key == KEY_R:
			_dialogue.reset()
			_message = "Reset."
			_save()
			_refresh()
		elif key >= KEY_1 and key <= KEY_4:
			var index := int(key - KEY_1)
			if _dialogue.choose_index(index) == OK:
				_message = ""
				_save()
			else:
				_message = "That choice is unavailable."
			_refresh()


func _draw() -> void:
	draw_rect(Rect2(32, 150, 1088, 360),
		Color(0.16, 0.18, 0.22))
	draw_circle(Vector2(576, 120), 36,
		Color(0.85, 0.7, 0.4))
