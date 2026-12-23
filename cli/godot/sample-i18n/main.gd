extends Node2D
## Demo: L cycles locale, 1-5 pick one, +/- change the item
## count so plural forms switch. Locale persists to
## user://i18n.cfg. PROTOTYPE — NOT SHIPPED.

const I18n := preload("res://i18n.gd")
const SAVE_PATH := "user://i18n.cfg"

var i18n = I18n.new()
var items: int = 1

@onready var status: Label = $Status


func _ready() -> void:
	i18n.load_locale(SAVE_PATH)  # missing file keeps source locale
	i18n.locale_changed.connect(func(_code: String) -> void:
		i18n.save_locale(SAVE_PATH)
		_render())
	_render()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("cycle_locale"):
		i18n.cycle_locale()
	elif event is InputEventKey and event.pressed and not event.echo:
		match event.keycode:
			KEY_1, KEY_2, KEY_3, KEY_4, KEY_5:
				i18n.set_locale(i18n.locales()[event.keycode - KEY_1])
			KEY_EQUAL, KEY_KP_ADD:
				items += 1
				_render()
			KEY_MINUS, KEY_KP_SUBTRACT:
				items = maxi(items - 1, 0)
				_render()


func _render() -> void:
	var lines: Array[String] = []
	lines.append("%s  [%s]" % [
		i18n.translate("menu_title"), i18n.current_locale()])
	lines.append(i18n.translate("dialog_greeting", {"name": "Ada"}))
	lines.append("> %s   %s   %s" % [
		i18n.translate("menu_start"),
		i18n.translate("menu_settings"),
		i18n.translate("menu_quit")])
	lines.append(i18n.translate("hud_score", {"score": 1250}))
	lines.append(i18n.translate("hud_health", {"health": 80}))
	lines.append(i18n.translate_plural("items_collected", items))
	lines.append(i18n.translate("quest_complete"))
	lines.append("%s / %s" % [
		i18n.translate("pause_resume"),
		i18n.translate("settings_volume")])
	lines.append(i18n.translate("game_over"))
	lines.append("")
	for locale in i18n.locales():
		lines.append("%s completeness %.0f%%  missing: %s" % [
			locale, i18n.completeness(locale) * 100.0,
			", ".join(i18n.missing_in(locale))])
	if not i18n.fallback_keys().is_empty():
		lines.append("fell back to en: %s"
			% ", ".join(i18n.fallback_keys()))
	lines.append("L cycle locale, 1-5 pick, +/- items")
	status.text = "\n".join(lines)
