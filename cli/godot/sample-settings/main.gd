extends Node2D
## Loads + applies settings on start; M toggles mute, F toggles
## fullscreen, Up/Down adjust volume by 3 dB. Each change saves,
## so persistence is visible across restarts.
## PROTOTYPE — NOT SHIPPED.


func _ready() -> void:
	if Settings.load_settings() == OK:
		Settings.apply_settings()


func _unhandled_input(event: InputEvent) -> void:
	if not (event is InputEventKey and event.pressed and not event.echo):
		return
	var key := (event as InputEventKey).physical_keycode
	match key:
		KEY_M:
			Settings.muted = not Settings.muted
		KEY_F:
			Settings.fullscreen = not Settings.fullscreen
		KEY_UP:
			Settings.volume_db = clampf(Settings.volume_db + 3.0, Settings.MIN_VOLUME_DB, Settings.MAX_VOLUME_DB)
		KEY_DOWN:
			Settings.volume_db = clampf(Settings.volume_db - 3.0, Settings.MIN_VOLUME_DB, Settings.MAX_VOLUME_DB)
		_:
			return
	Settings.apply_settings()
	Settings.save_settings()
