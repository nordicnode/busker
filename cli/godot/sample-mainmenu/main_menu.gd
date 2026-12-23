extends Control
## Main menu: Start / Continue / Settings / Quit with quit
## confirmation. PROTOTYPE — NOT SHIPPED.
##
## Continue is enabled only while SAVE_PATH exists (the schema in
## sample-save writes user://save.json; this template only checks
## existence, it never reads or writes the save). Settings is a
## small immediate-apply panel (Master volume + mute); the staged
## Apply/Cancel form pattern lives in sample-menu. Escape closes
## the open panel first, and only opens quit confirmation when no
## panel is open. Exactly one panel can be open at a time.

signal start_requested
signal continue_requested
signal quit_requested

const GAME_SCENE := "res://game.tscn"
const SAVE_PATH := "user://save.json"

enum MenuPanel { NONE, SETTINGS, QUIT_CONFIRM }

var panel: MenuPanel = MenuPanel.NONE
## Overridable so tests can point at a missing scene without
## editing the shipped constant.
var game_scene_path: String = GAME_SCENE

@onready var _start_button: Button = $VBox/Start
@onready var _continue_button: Button = $VBox/Continue
@onready var _settings_button: Button = $VBox/Settings
@onready var _quit_button: Button = $VBox/Quit
@onready var _settings_panel: PanelContainer = $SettingsPanel
@onready var _quit_panel: PanelContainer = $QuitPanel
@onready var _volume_slider: HSlider = $SettingsPanel/VBox/VolumeSlider
@onready var _mute_check: CheckBox = $SettingsPanel/VBox/MuteCheck
@onready var _status: Label = $Status


func _ready() -> void:
	$Version.text = "v" + str(ProjectSettings.get_setting(
			"application/config/version", "0.0.0"))
	_start_button.pressed.connect(start_game)
	_continue_button.pressed.connect(continue_game)
	_settings_button.pressed.connect(open_settings)
	_quit_button.pressed.connect(open_quit_confirm)
	$SettingsPanel/VBox/Close.pressed.connect(close_panel)
	$QuitPanel/VBox/Buttons/Yes.pressed.connect(confirm_quit)
	$QuitPanel/VBox/Buttons/No.pressed.connect(close_panel)
	_volume_slider.value_changed.connect(_on_volume_changed)
	_mute_check.toggled.connect(_on_mute_toggled)
	_volume_slider.set_value_no_signal(
			AudioServer.get_bus_volume_db(0))
	_mute_check.set_pressed_no_signal(AudioServer.is_bus_mute(0))
	refresh_continue()
	_start_button.grab_focus()


func _input(event: InputEvent) -> void:
	# Built-in ui_cancel is keycode-mapped; also accept a raw Escape
	# key (keycode or physical) so remapped/synthetic events work.
	var key := event as InputEventKey
	var escape_key: bool = key != null and key.pressed and not key.echo \
			and (key.keycode == KEY_ESCAPE \
			or key.physical_keycode == KEY_ESCAPE)
	if event.is_action_pressed("ui_cancel") or escape_key:
		if panel != MenuPanel.NONE:
			close_panel()
		else:
			open_quit_confirm()
		get_viewport().set_input_as_handled()


## Continue mirrors save existence; call after anything that may
## create or delete the save while the menu is alive.
func refresh_continue() -> bool:
	var has_save: bool = FileAccess.file_exists(SAVE_PATH)
	_continue_button.disabled = not has_save
	return has_save


func start_game() -> Error:
	if not ResourceLoader.exists(game_scene_path):
		_status.text = "Game scene missing: " + game_scene_path
		return ERR_FILE_NOT_FOUND
	start_requested.emit()
	return get_tree().change_scene_to_file(game_scene_path)


func continue_game() -> Error:
	if not refresh_continue():
		_status.text = "No save to continue."
		return ERR_UNAVAILABLE
	continue_requested.emit()
	return start_game()


func open_settings() -> void:
	_show_panel(MenuPanel.SETTINGS)
	_volume_slider.grab_focus()


func open_quit_confirm() -> void:
	_show_panel(MenuPanel.QUIT_CONFIRM)
	# Default focus is No: Enter on a fresh confirm must not quit.
	$QuitPanel/VBox/Buttons/No.grab_focus()


func close_panel() -> void:
	_show_panel(MenuPanel.NONE)
	_start_button.grab_focus()


func confirm_quit() -> void:
	quit_requested.emit()
	get_tree().quit()


func _show_panel(next: MenuPanel) -> void:
	panel = next
	_settings_panel.visible = next == MenuPanel.SETTINGS
	_quit_panel.visible = next == MenuPanel.QUIT_CONFIRM
	var menu_enabled: bool = next == MenuPanel.NONE
	_start_button.disabled = not menu_enabled
	_settings_button.disabled = not menu_enabled
	_quit_button.disabled = not menu_enabled
	if menu_enabled:
		refresh_continue()
	else:
		_continue_button.disabled = true


func _on_volume_changed(value: float) -> void:
	AudioServer.set_bus_volume_db(0, clampf(value, -60.0, 0.0))


func _on_mute_toggled(on: bool) -> void:
	AudioServer.set_bus_mute(0, on)
