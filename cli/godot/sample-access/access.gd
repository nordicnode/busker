extends RefCounted
## Accessibility settings core — PROTOTYPE, NOT SHIPPED.
## Text scale, high contrast, colour-vision palettes, reduced
## motion, screen-shake amount and subtitles. Every setter
## validates first: a refused change alters nothing and emits
## nothing. `changed` fires only on a real change.

signal changed(setting: String)

const MODES: Array[String] = ["none", "protan", "deutan", "tritan"]
const MIN_SCALE_TENTHS := 8
const MAX_SCALE_TENTHS := 20
const SAVE_SECTION := "access"

# Palettes as data. Danger/success must stay distinguishable in
# every mode, so colour-vision modes move them off red/green
# onto blue/orange axes instead of only re-tinting.
const PALETTES := {
	"none": {
		"background": "1a1d29", "text": "e8eaf2",
		"accent": "5aa9e6", "danger": "e4572e",
		"success": "3fae6a",
	},
	"protan": {
		"background": "1a1d29", "text": "e8eaf2",
		"accent": "5aa9e6", "danger": "f2b705",
		"success": "3e7cb1",
	},
	"deutan": {
		"background": "1a1d29", "text": "e8eaf2",
		"accent": "7b6fd6", "danger": "f2b705",
		"success": "2a9d8f",
	},
	"tritan": {
		"background": "1a1d29", "text": "e8eaf2",
		"accent": "e4572e", "danger": "d64570",
		"success": "2a9d8f",
	},
}
const HIGH_CONTRAST := {
	"background": "000000", "text": "ffffff",
	"accent": "ffff00", "danger": "ff8000",
	"success": "00ffff",
}

var _scale_tenths := 10
var _high_contrast := false
var _colorblind := "none"
var _reduce_motion := false
var _shake_percent := 100
var _subtitles := true


func text_scale() -> float:
	return _scale_tenths / 10.0


func high_contrast() -> bool:
	return _high_contrast


func colorblind_mode() -> String:
	return _colorblind


func reduce_motion() -> bool:
	return _reduce_motion


func shake_percent() -> int:
	return _shake_percent


func subtitles() -> bool:
	return _subtitles


func set_text_scale(value: float) -> Error:
	if not is_finite(value):
		return ERR_INVALID_PARAMETER
	var tenths := int(round(value * 10.0))
	if tenths < MIN_SCALE_TENTHS or tenths > MAX_SCALE_TENTHS:
		return ERR_INVALID_PARAMETER
	if not is_equal_approx(value, tenths / 10.0):
		return ERR_INVALID_PARAMETER
	if tenths == _scale_tenths:
		return OK
	_scale_tenths = tenths
	changed.emit("text_scale")
	return OK


func adjust_text_scale(steps: int) -> Error:
	var tenths := clampi(_scale_tenths + steps,
		MIN_SCALE_TENTHS, MAX_SCALE_TENTHS)
	if tenths == _scale_tenths:
		return OK
	_scale_tenths = tenths
	changed.emit("text_scale")
	return OK


func set_high_contrast(value: bool) -> Error:
	if value == _high_contrast:
		return OK
	_high_contrast = value
	changed.emit("high_contrast")
	return OK


func set_colorblind_mode(mode: String) -> Error:
	if mode not in MODES:
		return ERR_INVALID_PARAMETER
	if mode == _colorblind:
		return OK
	_colorblind = mode
	changed.emit("colorblind")
	return OK


func cycle_colorblind() -> String:
	var i := MODES.find(_colorblind)
	set_colorblind_mode(MODES[(i + 1) % MODES.size()])
	return _colorblind


func set_reduce_motion(value: bool) -> Error:
	if value == _reduce_motion:
		return OK
	_reduce_motion = value
	changed.emit("reduce_motion")
	return OK


func set_shake_percent(value: int) -> Error:
	if value < 0 or value > 100 or value % 10 != 0:
		return ERR_INVALID_PARAMETER
	if value == _shake_percent:
		return OK
	_shake_percent = value
	changed.emit("shake")
	return OK


func set_subtitles(value: bool) -> Error:
	if value == _subtitles:
		return OK
	_subtitles = value
	changed.emit("subtitles")
	return OK


func reset_defaults() -> void:
	_scale_tenths = 10
	_high_contrast = false
	_colorblind = "none"
	_reduce_motion = false
	_shake_percent = 100
	_subtitles = true
	changed.emit("reset")


## Colour for a palette role. Unknown role returns magenta so
## the mistake is visible, never silently black.
func color(role: String) -> Color:
	var table: Dictionary = HIGH_CONTRAST if _high_contrast \
		else PALETTES[_colorblind]
	if role not in table:
		return Color.MAGENTA
	return Color.html(table[role])


func palette_roles() -> Array:
	return ["background", "text", "accent", "danger", "success"]


## Font size for a base size at the current text scale,
## rounded and never below 8.
func scaled_font_size(base: int) -> int:
	if base <= 0:
		return 8
	return maxi(8, int(round(base * text_scale())))


## Effective screen-shake amplitude: reduced motion zeroes it
## outright; otherwise the percent scales it.
func shake_amplitude(base: float) -> float:
	if _reduce_motion or base <= 0.0 or not is_finite(base):
		return 0.0
	return base * _shake_percent / 100.0


## Whether flashing effects may run at all.
func flash_allowed() -> bool:
	return not _reduce_motion


func summary() -> String:
	return "text %.1fx  contrast %s  colour %s  motion %s  shake %d%%  subtitles %s" % [
		text_scale(),
		"high" if _high_contrast else "normal",
		_colorblind,
		"reduced" if _reduce_motion else "full",
		_shake_percent,
		"on" if _subtitles else "off",
	]


func save_to(path: String) -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value(SAVE_SECTION, "scale_tenths", _scale_tenths)
	cfg.set_value(SAVE_SECTION, "high_contrast", _high_contrast)
	cfg.set_value(SAVE_SECTION, "colorblind", _colorblind)
	cfg.set_value(SAVE_SECTION, "reduce_motion", _reduce_motion)
	cfg.set_value(SAVE_SECTION, "shake_percent", _shake_percent)
	cfg.set_value(SAVE_SECTION, "subtitles", _subtitles)
	return cfg.save(path)


## Whole-file validated: any unknown section/key, wrong type
## or out-of-range value refuses the load untouched.
func load_from(path: String) -> Error:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err != OK:
		return err
	var known := ["scale_tenths", "high_contrast", "colorblind",
		"reduce_motion", "shake_percent", "subtitles"]
	for section in cfg.get_sections():
		if section != SAVE_SECTION:
			return ERR_INVALID_DATA
		for key in cfg.get_section_keys(section):
			if key not in known:
				return ERR_INVALID_DATA
	var tenths: Variant = cfg.get_value(
		SAVE_SECTION, "scale_tenths", 10)
	var contrast: Variant = cfg.get_value(
		SAVE_SECTION, "high_contrast", false)
	var mode: Variant = cfg.get_value(
		SAVE_SECTION, "colorblind", "none")
	var motion: Variant = cfg.get_value(
		SAVE_SECTION, "reduce_motion", false)
	var shake: Variant = cfg.get_value(
		SAVE_SECTION, "shake_percent", 100)
	var subs: Variant = cfg.get_value(
		SAVE_SECTION, "subtitles", true)
	if typeof(tenths) != TYPE_INT \
			or tenths < MIN_SCALE_TENTHS \
			or tenths > MAX_SCALE_TENTHS:
		return ERR_INVALID_DATA
	if typeof(contrast) != TYPE_BOOL \
			or typeof(motion) != TYPE_BOOL \
			or typeof(subs) != TYPE_BOOL:
		return ERR_INVALID_DATA
	if typeof(mode) != TYPE_STRING or mode not in MODES:
		return ERR_INVALID_DATA
	if typeof(shake) != TYPE_INT or shake < 0 or shake > 100 \
			or shake % 10 != 0:
		return ERR_INVALID_DATA
	_scale_tenths = tenths
	_high_contrast = contrast
	_colorblind = mode
	_reduce_motion = motion
	_shake_percent = shake
	_subtitles = subs
	changed.emit("load")
	return OK
