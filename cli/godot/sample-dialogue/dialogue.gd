extends CanvasLayer
## Minimal dialogue box: typewriter text, advance/skip, choices.
## PROTOTYPE — NOT SHIPPED. Lines are Dictionaries:
##   {"speaker": "Ada", "text": "..."}
##   {"speaker": "Ada", "text": "...", "choices": [
##       {"text": "Yes", "next": 3}, {"text": "No", "next": 4}]}
## A line with choices waits for a button; "next" is a line index.
## Pressing interact while typing completes the line; pressing it
## on a completed line advances. Finishing hides and emits.

signal finished

const CHARS_PER_SECOND := 40.0

var active := false
var lines: Array = []
var index := 0
var _chars_shown := 0.0
var _started_frame := -1

@onready var _speaker: Label = $Panel/VBox/Speaker
@onready var _text: Label = $Panel/VBox/Text
@onready var _hint: Label = $Panel/VBox/Hint
@onready var _choices: HBoxContainer = $Panel/VBox/Choices


func _ready() -> void:
	visible = false


func start(new_lines: Array) -> void:
	if new_lines.is_empty():
		return
	lines = new_lines
	active = true
	visible = true
	_started_frame = Engine.get_process_frames()
	_show_line(0)


func _process(delta: float) -> void:
	if not active or _is_complete():
		return
	_chars_shown += CHARS_PER_SECOND * delta
	_text.visible_characters = int(_chars_shown)
	if _is_complete():
		_on_line_complete()


func _unhandled_input(event: InputEvent) -> void:
	if not active:
		return
	# The press that started the dialogue must not also advance it.
	if Engine.get_process_frames() == _started_frame:
		return
	if event.is_action_pressed("interact"):
		advance()
		get_viewport().set_input_as_handled()


func advance() -> void:
	if not active:
		return
	if not _is_complete():
		_chars_shown = float(_text.text.length())
		_text.visible_characters = -1
		_on_line_complete()
		return
	if _has_choices():
		return  # must pick a choice button
	if index + 1 < lines.size():
		_show_line(index + 1)
	else:
		_finish()


func _show_line(i: int) -> void:
	index = i
	var line: Dictionary = lines[i]
	_speaker.text = line.get("speaker", "")
	_text.text = line.get("text", "")
	_chars_shown = 0.0
	_text.visible_characters = 0
	_hint.text = "E / Space: continue"
	for child in _choices.get_children():
		child.queue_free()
	_choices.visible = false


func _is_complete() -> bool:
	return _chars_shown >= float(_text.text.length())


func _has_choices() -> bool:
	return lines[index].has("choices")


func _on_line_complete() -> void:
	if not _has_choices():
		return
	_hint.text = "Choose:"
	for choice in lines[index]["choices"]:
		var button := Button.new()
		button.text = choice["text"]
		button.pressed.connect(_on_choice.bind(int(choice["next"])))
		_choices.add_child(button)
	_choices.visible = true


func _on_choice(next: int) -> void:
	if next >= 0 and next < lines.size():
		_show_line(next)
	else:
		_finish()


func _finish() -> void:
	active = false
	visible = false
	finished.emit()
