extends Node2D
## Shared script for both demo scenes: Enter (built-in
## ui_accept) asks the Transition autoload to fade to
## next_scene. Each .tscn sets its own next_scene, so the
## two scenes point at each other.
## PROTOTYPE — NOT SHIPPED.

@export var next_scene := ""


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("ui_accept") and next_scene != "":
		Transition.change_scene(next_scene)
