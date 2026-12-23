extends Node2D
## Day/night cycle. PROTOTYPE — NOT SHIPPED.
## One drop-in node: a CanvasModulate ambient tint, sky,
## sun/moon arcs and stars, all driven by time_hours
## (0.0-24.0, wraps). Colour is piecewise-linear between
## keyframe stops, so dawn/dusk are just stops, not special
## cases. The sky/sun/stars sit in the same canvas as the
## world, so the ambient tint multiplies them too; their
## stop colours are chosen bright to compensate (a night
## sky stop of 0.35,0.40,0.70 under a 0.16,0.18,0.32 tint
## lands near 0.06,0.07,0.22). The HUD lives on its own
## CanvasLayer in main.tscn and is not tinted.
## advance() is the deterministic core (called from
## _process); set_time() scrubs without counting days.

signal phase_changed(from_phase: String, to_phase: String)
signal day_passed(days_elapsed: int)

const HOURS_PER_DAY := 24.0
const ARC_CENTER := Vector2(576, 560)
const ARC_RADIUS := Vector2(480, 440)

# [hour, Color] stops, ascending, first 0.0 last 24.0 with
# equal colours so the wrap is seamless.
const AMBIENT_STOPS := [
	[0.0, Color(0.16, 0.18, 0.32)],
	[5.0, Color(0.16, 0.18, 0.32)],
	[6.5, Color(0.85, 0.62, 0.52)],
	[8.0, Color(1, 1, 1)],
	[16.0, Color(1, 1, 1)],
	[17.5, Color(0.9, 0.6, 0.5)],
	[19.0, Color(0.16, 0.18, 0.32)],
	[24.0, Color(0.16, 0.18, 0.32)],
]
const SKY_STOPS := [
	[0.0, Color(0.35, 0.4, 0.7)],
	[5.0, Color(0.35, 0.4, 0.7)],
	[6.5, Color(1.0, 0.62, 0.42)],
	[8.0, Color(0.45, 0.75, 0.95)],
	[16.0, Color(0.45, 0.75, 0.95)],
	[17.5, Color(0.98, 0.55, 0.38)],
	[19.0, Color(0.35, 0.4, 0.7)],
	[24.0, Color(0.35, 0.4, 0.7)],
]

var time_hours := 10.0
var day_length_seconds := 120.0
var speed := 1.0
var paused := false
var days_elapsed := 0
var _phase := "day"


static func wrap_hours(hours: float) -> float:
	return fposmod(hours, HOURS_PER_DAY)


static func phase_for(hours: float) -> String:
	var h := wrap_hours(hours)
	if h < 5.0:
		return "night"
	if h < 7.0:
		return "dawn"
	if h < 17.0:
		return "day"
	if h < 19.0:
		return "dusk"
	return "night"


static func daylight_for(hours: float) -> float:
	var h := wrap_hours(hours)
	if h < 5.0:
		return 0.0
	if h < 7.0:
		return (h - 5.0) / 2.0
	if h < 17.0:
		return 1.0
	if h < 19.0:
		return 1.0 - (h - 17.0) / 2.0
	return 0.0


static func _stops_color(stops: Array, hours: float) -> Color:
	var h := wrap_hours(hours)
	for i in stops.size() - 1:
		var a: Array = stops[i]
		var b: Array = stops[i + 1]
		if h >= a[0] and h <= b[0]:
			var t: float = (h - float(a[0])) / (float(b[0]) - float(a[0]))
			var ca: Color = a[1]
			var cb: Color = b[1]
			return ca.lerp(cb, t)
	var last_color: Color = stops[stops.size() - 1][1]
	return last_color


static func ambient_for(hours: float) -> Color:
	return _stops_color(AMBIENT_STOPS, hours)


static func sky_for(hours: float) -> Color:
	return _stops_color(SKY_STOPS, hours)


static func _arc_position(progress: float) -> Vector2:
	var angle: float = PI * progress
	return ARC_CENTER + Vector2(
		-cos(angle) * ARC_RADIUS.x,
		-sin(angle) * ARC_RADIUS.y)


static func sun_position_for(hours: float) -> Vector2:
	# Sunrise 06:00 at the left horizon, noon overhead,
	# sunset 18:00 at the right horizon; below the horizon
	# (and hidden) outside that window.
	return _arc_position((wrap_hours(hours) - 6.0) / 12.0)


static func moon_position_for(hours: float) -> Vector2:
	# Same arc shifted twelve hours: rises 18:00, overhead
	# at midnight, sets 06:00.
	return _arc_position(fposmod(hours - 18.0, 24.0) / 12.0)


func _ready() -> void:
	_make_stars()
	_phase = phase_for(time_hours)
	_apply()


func _process(delta: float) -> void:
	advance(delta)


func _make_stars() -> void:
	# Deterministic scatter (no RNG state to seed): a cheap
	# hash of the index spreads 90 stars over the sky.
	var stars: Node2D = $Stars
	for i in 90:
		var x := fposmod(i * 173.31, 1152.0)
		var y := fposmod(i * 97.77, 420.0)
		var s := 1.5 + fposmod(i * 0.618, 1.0) * 2.0
		var star := Polygon2D.new()
		star.color = Color(1, 1, 1, 0.9)
		star.polygon = PackedVector2Array([
			Vector2(x - s, y - s), Vector2(x + s, y - s),
			Vector2(x + s, y + s), Vector2(x - s, y + s)])
		stars.add_child(star)


func phase() -> String:
	return phase_for(time_hours)


func daylight() -> float:
	return daylight_for(time_hours)


func clock_text() -> String:
	var total_minutes: int = int(time_hours * 60.0) % 1440
	return "%02d:%02d" % [total_minutes / 60, total_minutes % 60]


func set_time(hours: float) -> int:
	if not is_finite(hours):
		return ERR_INVALID_PARAMETER
	time_hours = wrap_hours(hours)
	_apply()
	_check_phase()
	return OK


func advance(delta: float) -> int:
	if not is_finite(delta) or delta < 0.0:
		return ERR_INVALID_PARAMETER
	if paused or delta == 0.0 or speed == 0.0:
		return OK
	var total := time_hours \
		+ delta * speed * HOURS_PER_DAY / day_length_seconds
	var whole_days: int = int(floor(total / HOURS_PER_DAY))
	time_hours = fposmod(total, HOURS_PER_DAY)
	_apply()
	_check_phase()
	if whole_days > 0:
		days_elapsed += whole_days
		day_passed.emit(days_elapsed)
	return OK


func set_day_length(seconds: float) -> int:
	if not is_finite(seconds) \
			or seconds < 1.0 or seconds > 86400.0:
		return ERR_INVALID_PARAMETER
	day_length_seconds = seconds
	return OK


func set_speed(multiplier: float) -> int:
	if not is_finite(multiplier) \
			or multiplier < 0.0 or multiplier > 100.0:
		return ERR_INVALID_PARAMETER
	speed = multiplier
	return OK


func set_paused(value: bool) -> void:
	paused = value


func _check_phase() -> void:
	var now: String = phase_for(time_hours)
	if now != _phase:
		var from: String = _phase
		_phase = now
		phase_changed.emit(from, now)


func _apply() -> void:
	if not is_inside_tree():
		return
	$Ambient.color = ambient_for(time_hours)
	$Sky.color = sky_for(time_hours)
	var sun: Polygon2D = $Sun
	sun.position = sun_position_for(time_hours)
	sun.visible = time_hours >= 6.0 and time_hours <= 18.0
	var moon: Polygon2D = $Moon
	moon.position = moon_position_for(time_hours)
	moon.visible = time_hours >= 18.0 or time_hours < 6.0
	$Stars.modulate.a = 1.0 - daylight()
