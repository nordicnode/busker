extends Node2D
## Game stub the menu starts into. Escape returns to the menu.
## PROTOTYPE — NOT SHIPPED.

const MENU_SCENE := "res://main_menu.tscn"


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("ui_cancel"):
		get_tree().change_scene_to_file(MENU_SCENE)
