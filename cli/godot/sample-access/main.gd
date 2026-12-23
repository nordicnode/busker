extends Node2D
## Accessibility demo — PROTOTYPE, NOT SHIPPED.
## +/- text scale, C high contrast, B colour-vision mode,
## M reduced motion, S shake amount, T subtitles, R reset.
## Settings persist to user://access.cfg.

const Access := preload("res://access.gd")
const SAVE_PATH := "user://access.cfg"

var access := Access.new()

@onready var background: ColorRect = $Background
@onready var title: Label = $Title
@onready var body: Label = $Body
@onready var danger: Label = $Danger
@onready var success: Label = $Success
@onready var subtitle: Label = $Subtitle
@onready var status: Label = $Status


func _ready() -> void:
	access.load_from(SAVE_PATH)
	access.changed.connect(func(_setting: String) -> void:
		access.save_to(SAVE_PATH)
		_apply())
	_apply()


func _apply() -> void:
	background.color = access.color("background")
	title.add_theme_color_override(
		"font_color", access.color("accent"))
	title.add_theme_font_size_override(
		"font_size", access.scaled_font_size(40))
	body.add_theme_color_override(
		"font_color", access.color("text"))
	body.add_theme_font_size_override(
		"font_size", access.scaled_font_size(20))
	danger.add_theme_color_override(
		"font_color", access.color("danger"))
	danger.add_theme_font_size_override(
		"font_size", access.scaled_font_size(20))
	success.add_theme_color_override(
		"font_color", access.color("success"))
	success.add_theme_font_size_override(
		"font_size", access.scaled_font_size(20))
	subtitle.visible = access.subtitles()
	subtitle.add_theme_color_override(
		"font_color", access.color("text"))
	subtitle.add_theme_font_size_override(
		"font_size", access.scaled_font_size(18))
	status.add_theme_color_override(
		"font_color", access.color("text"))
	status.text = access.summary() \
		+ "\n+/- text  C contrast  B colour  M motion" \
		+ "  S shake  T subtitles  R reset"


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("cycle_colorblind"):
		access.cycle_colorblind()
		return
	if not (event is InputEventKey and event.pressed
			and not event.echo):
		return
	match event.physical_keycode:
		KEY_EQUAL, KEY_KP_ADD:
			access.adjust_text_scale(1)
		KEY_MINUS, KEY_KP_SUBTRACT:
			access.adjust_text_scale(-1)
		KEY_C:
			access.set_high_contrast(not access.high_contrast())
		KEY_M:
			access.set_reduce_motion(not access.reduce_motion())
		KEY_S:
			access.set_shake_percent(
				(access.shake_percent() + 50) % 150)
		KEY_T:
			access.set_subtitles(not access.subtitles())
		KEY_R:
			access.reset_defaults()
