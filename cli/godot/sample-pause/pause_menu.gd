extends CanvasLayer
## Pause menu. Scene sets process_mode = PROCESS_MODE_ALWAYS (3)
## so this layer keeps receiving input while the tree is paused;
## gameplay nodes stay pausable and freeze.
## PROTOTYPE — NOT SHIPPED.


func _ready() -> void:
	visible = false
	$Panel/VBox/Resume.pressed.connect(_on_resume)
	$Panel/VBox/Restart.pressed.connect(_on_restart)
	$Panel/VBox/Quit.pressed.connect(_on_quit)


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("pause"):
		set_paused(not get_tree().paused)
		get_viewport().set_input_as_handled()


func set_paused(value: bool) -> void:
	get_tree().paused = value
	visible = value
	if value:
		$Panel/VBox/Resume.grab_focus()


func _on_resume() -> void:
	set_paused(false)


func _on_restart() -> void:
	# Unpause first: a reloaded scene inherits tree pause state.
	get_tree().paused = false
	get_tree().reload_current_scene()


func _on_quit() -> void:
	get_tree().quit()
