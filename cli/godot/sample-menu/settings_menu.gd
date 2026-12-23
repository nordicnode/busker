extends CanvasLayer
## Settings menu with staged edits: controls hold pending values,
## Apply commits + saves + applies, Cancel (or Escape) discards,
## Reset only stages defaults (still needs Apply). Nothing touches
## the committed store or the audio/window state before Apply.
## PROTOTYPE — NOT SHIPPED.

signal settings_applied
signal menu_closed(applied: bool)

var settings = null

@onready var volume_slider: HSlider = $Panel/VBox/VolumeSlider
@onready var volume_label: Label = $Panel/VBox/VolumeLabel
@onready var mute_check: CheckBox = $Panel/VBox/MuteCheck
@onready var fullscreen_check: CheckBox = $Panel/VBox/FullscreenCheck
@onready var status_label: Label = $Panel/VBox/Status
@onready var apply_button: Button = $Panel/VBox/Buttons/Apply


func _ready() -> void:
	visible = false
	volume_slider.value_changed.connect(_on_staged_changed)
	mute_check.toggled.connect(_on_staged_changed)
	fullscreen_check.toggled.connect(_on_staged_changed)
	apply_button.pressed.connect(_on_apply)
	$Panel/VBox/Buttons/Cancel.pressed.connect(cancel_changes)
	$Panel/VBox/Buttons/Reset.pressed.connect(stage_defaults)


func bind(store) -> void:
	settings = store


func open_menu() -> Error:
	if settings == null:
		return ERR_UNAVAILABLE
	_sync_controls_from_settings()
	visible = true
	_refresh_status()
	volume_slider.grab_focus()
	return OK


func staged_volume_db() -> float:
	return clampf(volume_slider.value, settings.MIN_VOLUME_DB, settings.MAX_VOLUME_DB)


func is_dirty() -> bool:
	if settings == null:
		return false
	return (
		staged_volume_db() != settings.volume_db
		or mute_check.button_pressed != settings.muted
		or fullscreen_check.button_pressed != settings.fullscreen
	)


func apply_changes() -> Error:
	if settings == null or not visible:
		return ERR_UNAVAILABLE
	settings.volume_db = staged_volume_db()
	settings.muted = mute_check.button_pressed
	settings.fullscreen = fullscreen_check.button_pressed
	var err: Error = settings.save_settings()
	if err != OK:
		status_label.text = "Save failed (error %d) — menu stays open" % err
		return err
	settings.apply_settings()
	visible = false
	settings_applied.emit()
	menu_closed.emit(true)
	return OK


func cancel_changes() -> void:
	if not visible:
		return
	_sync_controls_from_settings()
	visible = false
	menu_closed.emit(false)


func stage_defaults() -> void:
	volume_slider.value = settings.DEFAULT_VOLUME_DB
	mute_check.button_pressed = settings.DEFAULT_MUTED
	fullscreen_check.button_pressed = settings.DEFAULT_FULLSCREEN
	_refresh_status()


func _input(event: InputEvent) -> void:
	if visible and _is_cancel_event(event):
		cancel_changes()
		get_viewport().set_input_as_handled()


func _is_cancel_event(event: InputEvent) -> bool:
	# Built-in ui_cancel binds Escape by keycode, so a synthetic
	# physical-only Escape press (Input.parse_input_event in tests,
	# some remappers) never matches the action. Accept Escape by
	# keycode or physical keycode too; real keyboards set both.
	if event.is_action_pressed("ui_cancel"):
		return true
	if event is InputEventKey:
		var key := event as InputEventKey
		return (
			key.pressed
			and not key.echo
			and (key.keycode == KEY_ESCAPE or key.physical_keycode == KEY_ESCAPE)
		)
	return false


func _sync_controls_from_settings() -> void:
	# set_value_no_signal / set_pressed_no_signal: syncing must not
	# mark the menu dirty or fire staged-change handlers.
	volume_slider.set_value_no_signal(settings.volume_db)
	mute_check.set_pressed_no_signal(settings.muted)
	fullscreen_check.set_pressed_no_signal(settings.fullscreen)


func _on_staged_changed(_value: Variant = null) -> void:
	_refresh_status()


func _on_apply() -> void:
	apply_changes()


func _refresh_status() -> void:
	volume_label.text = "Volume %.0f dB" % volume_slider.value
	apply_button.disabled = not is_dirty()
	status_label.text = "Unsaved changes" if is_dirty() else "No changes"
