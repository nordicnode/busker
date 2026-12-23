extends Node2D
## Demo scene: press interact to talk; dialogue branches on choice.
## PROTOTYPE — NOT SHIPPED.

const LINES := [
	{"speaker": "Ada", "text": "Oh! You can see the dialogue box."},
	{"speaker": "Ada", "text": "Press E to complete a line, then again to advance. Ready?",
		"choices": [
			{"text": "Ready", "next": 3},
			{"text": "Not yet", "next": 2},
		]},
	{"speaker": "Ada", "text": "No rush. That choice jumped here instead."},
	{"speaker": "Ada", "text": "Either way, we end on this line. Bye!"},
]

var _finished_frame := -1

@onready var _status: Label = $Status
@onready var _dialogue: CanvasLayer = $Dialogue


func _ready() -> void:
	_dialogue.finished.connect(_on_dialogue_finished)


func _unhandled_input(event: InputEvent) -> void:
	if _dialogue.active:
		return
	# The press that finished the dialogue must not restart it.
	if Engine.get_process_frames() == _finished_frame:
		return
	if event.is_action_pressed("interact"):
		_status.text = "Talking to Ada..."
		_dialogue.start(LINES)
		get_viewport().set_input_as_handled()


func _on_dialogue_finished() -> void:
	_finished_frame = Engine.get_process_frames()
	_status.text = "Done. Press E / Space to talk again."
