extends Node2D
## Weather rig. PROTOTYPE — NOT SHIPPED.
## Five states (clear/cloudy/rain/storm/snow) are data:
## each names target values for cloud_cover, precipitation,
## wind, fog and darkness. set_weather() blends the live
## values toward the new targets over a transition instead
## of snapping, so rain fades in and wind picks up.
## Precipitation is two pooled CPUParticles2D emitters
## (rain streaks, snow dots; textures generated in code,
## no binary assets) whose amount follows the blended
## precipitation value. Storms flash deterministic
## lightning (interval from the strike count, no RNG, so
## headless tests can step advance() exactly).
## advance(delta) is the deterministic core; _process
## just calls it. Refusals change nothing.

signal weather_changed(from_state: String, to_state: String)
signal transition_finished(state: String)
signal lightning_struck(count: int)

const STATES := ["clear", "cloudy", "rain", "storm", "snow"]
const PARAMS := ["cloud_cover", "precipitation", "wind",
	"fog", "darkness"]
## Parameter ranges, for transition speed: a full-range
## swing takes exactly the transition time.
const RANGES := {"cloud_cover": 1.0, "precipitation": 1.0,
	"wind": 2.0, "fog": 1.0, "darkness": 1.0}
const TARGETS := {
	"clear": {"cloud_cover": 0.05, "precipitation": 0.0,
		"wind": 0.1, "fog": 0.0, "darkness": 0.0},
	"cloudy": {"cloud_cover": 0.7, "precipitation": 0.0,
		"wind": 0.3, "fog": 0.05, "darkness": 0.25},
	"rain": {"cloud_cover": 0.9, "precipitation": 0.6,
		"wind": 0.45, "fog": 0.15, "darkness": 0.45},
	"storm": {"cloud_cover": 1.0, "precipitation": 1.0,
		"wind": 0.9, "fog": 0.25, "darkness": 0.65},
	"snow": {"cloud_cover": 0.85, "precipitation": 0.5,
		"wind": -0.2, "fog": 0.2, "darkness": 0.3},
}
const MAX_TRANSITION := 60.0
const LIGHTNING_MIN_PRECIP := 0.7
const FLASH_DECAY := 4.0
const CLOUD_COUNT := 6

var state := "clear"
var auto_cycle := false
var auto_interval := 20.0
var lightning_count := 0
var flash_alpha := 0.0

var _current: Dictionary = TARGETS["clear"].duplicate()
var _target: Dictionary = TARGETS["clear"].duplicate()
var _transition_seconds := 3.0
var _transitioning := false
var _auto_timer := 0.0
var _lightning_timer := _next_lightning_interval(0)
var _rain: CPUParticles2D
var _snow: CPUParticles2D
var _dark_overlay: Polygon2D
var _fog_overlay: Polygon2D
var _flash_overlay: Polygon2D
var _clouds: Array[Polygon2D] = []


static func _next_lightning_interval(count: int) -> float:
	# Deterministic 2.0-6.0 s spacing; no RNG to seed.
	return 2.0 + fmod(float(count) * 1.37, 4.0)


func _ready() -> void:
	_rain = _make_rain()
	_snow = _make_snow()
	add_child(_rain)
	add_child(_snow)
	for i in CLOUD_COUNT:
		var cloud := _make_cloud(i)
		_clouds.append(cloud)
		add_child(cloud)
	_dark_overlay = _make_overlay(30, Color(0.05, 0.07, 0.16, 0))
	_fog_overlay = _make_overlay(31, Color(0.85, 0.88, 0.92, 0))
	_flash_overlay = _make_overlay(32, Color(1, 1, 1, 0))
	add_child(_dark_overlay)
	add_child(_fog_overlay)
	add_child(_flash_overlay)
	_apply()


func _process(delta: float) -> void:
	advance(delta)


## Blend toward targets, run auto-cycle and lightning.
## Negative or non-finite delta is refused, unchanged.
func advance(delta: float) -> Error:
	if not is_finite(delta) or delta < 0.0:
		return ERR_INVALID_PARAMETER
	if delta == 0.0:
		return OK
	if _transitioning:
		var done: bool = true
		for name in PARAMS:
			var speed: float = float(RANGES[name]) \
				/ _transition_seconds
			_current[name] = move_toward(
				float(_current[name]),
				float(_target[name]), speed * delta)
			if not is_equal_approx(float(_current[name]),
					float(_target[name])):
				done = false
		if done:
			_transitioning = false
			transition_finished.emit(state)
	if auto_cycle:
		_auto_timer += delta
		while _auto_timer >= auto_interval:
			_auto_timer -= auto_interval
			cycle_weather(minf(3.0, auto_interval * 0.5))
	flash_alpha = move_toward(flash_alpha, 0.0,
		FLASH_DECAY * delta)
	if state == "storm" and param("precipitation") \
			> LIGHTNING_MIN_PRECIP:
		_lightning_timer -= delta
		while _lightning_timer <= 0.0:
			lightning_count += 1
			flash_alpha = 1.0
			lightning_struck.emit(lightning_count)
			_lightning_timer += _next_lightning_interval(
				lightning_count)
	_drift_clouds(delta)
	_apply()
	return OK


## Switch state, blending over transition_seconds (0 snaps).
## Unknown state or a transition outside 0-60 s is refused
## and changes nothing. Re-selecting the current state is
## a silent no-op, even mid-transition toward it.
func set_weather(new_state: String,
		transition_seconds: float = 3.0) -> Error:
	if not STATES.has(new_state) \
			or not is_finite(transition_seconds) \
			or transition_seconds < 0.0 \
			or transition_seconds > MAX_TRANSITION:
		return ERR_INVALID_PARAMETER
	if new_state == state:
		return OK
	var from_state: String = state
	state = new_state
	_target = TARGETS[new_state].duplicate()
	_transition_seconds = transition_seconds
	weather_changed.emit(from_state, new_state)
	if transition_seconds == 0.0:
		_current = _target.duplicate()
		_transitioning = false
		transition_finished.emit(state)
	else:
		_transitioning = true
	_apply()
	return OK


func cycle_weather(transition_seconds: float = 3.0) -> Error:
	var next: String = STATES[
		(STATES.find(state) + 1) % STATES.size()]
	return set_weather(next, transition_seconds)


## Auto-cycle walks STATES in order every interval seconds.
## Interval outside 1-3600 s is refused, unchanged.
func set_auto_cycle(enabled: bool,
		interval: float = 20.0) -> Error:
	if not is_finite(interval) or interval < 1.0 \
			or interval > 3600.0:
		return ERR_INVALID_PARAMETER
	if enabled and not auto_cycle:
		_auto_timer = 0.0
	auto_cycle = enabled
	auto_interval = interval
	return OK


func is_transitioning() -> bool:
	return _transitioning


## Live blended value, or NAN for an unknown parameter.
func param(name: String) -> float:
	if not _current.has(name):
		return NAN
	return float(_current[name])


## Precipitation kind follows the target state, so drops
## stop (or start) at the switch while the amount fades.
func precipitation_kind() -> String:
	if state == "rain" or state == "storm":
		return "rain"
	if state == "snow":
		return "snow"
	return "none"


func is_precipitating() -> bool:
	return precipitation_kind() != "none" \
		and param("precipitation") > 0.05


func status_text() -> String:
	return "%s  cloud %d%%  precip %d%%  wind %+.2f  fog %d%%" \
		% [state, int(round(param("cloud_cover") * 100.0)),
		int(round(param("precipitation") * 100.0)),
		param("wind"), int(round(param("fog") * 100.0))]


func _apply() -> void:
	if _rain == null:
		return
	var precip: float = param("precipitation")
	var wind: float = param("wind")
	var kind: String = precipitation_kind()
	_rain.emitting = kind == "rain" and precip > 0.01
	_rain.amount = maxi(1, int(round(400.0 * precip)))
	_rain.gravity = Vector2(wind * 400.0, 900.0)
	_snow.emitting = kind == "snow" and precip > 0.01
	_snow.amount = maxi(1, int(round(300.0 * precip)))
	_snow.gravity = Vector2(wind * 120.0, 60.0)
	_dark_overlay.color.a = param("darkness") * 0.45
	_fog_overlay.color.a = param("fog") * 0.55
	_flash_overlay.color.a = flash_alpha * 0.8
	for cloud in _clouds:
		cloud.modulate.a = param("cloud_cover") * 0.85


func _drift_clouds(delta: float) -> void:
	var dx: float = param("wind") * 24.0 * delta
	for cloud in _clouds:
		cloud.position.x += dx
		if cloud.position.x > 1300.0:
			cloud.position.x = -160.0
		elif cloud.position.x < -160.0:
			cloud.position.x = 1300.0


func _make_overlay(z: int, color: Color) -> Polygon2D:
	var overlay := Polygon2D.new()
	overlay.z_index = z
	overlay.color = color
	overlay.polygon = PackedVector2Array([
		Vector2(0, 0), Vector2(1152, 0),
		Vector2(1152, 648), Vector2(0, 648)])
	return overlay


func _make_cloud(index: int) -> Polygon2D:
	var cloud := Polygon2D.new()
	cloud.z_index = -15
	cloud.color = Color(0.92, 0.94, 0.97, 1)
	cloud.position = Vector2(90.0 + index * 190.0,
		56.0 + float(index % 3) * 34.0)
	var points := PackedVector2Array()
	for i in 12:
		var angle: float = TAU * float(i) / 12.0
		points.append(Vector2(cos(angle) * 86.0,
			sin(angle) * 24.0))
	cloud.polygon = points
	return cloud


func _make_rain() -> CPUParticles2D:
	var rain := CPUParticles2D.new()
	rain.name = "Rain"
	rain.z_index = 10
	rain.position = Vector2(576, -20)
	rain.amount = 400
	rain.lifetime = 0.7
	rain.emission_shape = CPUParticles2D.EMISSION_SHAPE_RECTANGLE
	rain.emission_rect_extents = Vector2(640, 8)
	rain.direction = Vector2(0, 1)
	rain.spread = 4.0
	rain.gravity = Vector2(0, 900)
	rain.initial_velocity_min = 500.0
	rain.initial_velocity_max = 700.0
	rain.scale_amount_min = 1.0
	rain.scale_amount_max = 1.6
	rain.texture = _streak_texture()
	rain.emitting = false
	return rain


func _make_snow() -> CPUParticles2D:
	var snow := CPUParticles2D.new()
	snow.name = "Snow"
	snow.z_index = 10
	snow.position = Vector2(576, -20)
	snow.amount = 300
	snow.lifetime = 4.0
	snow.emission_shape = CPUParticles2D.EMISSION_SHAPE_RECTANGLE
	snow.emission_rect_extents = Vector2(640, 8)
	snow.direction = Vector2(0, 1)
	snow.spread = 18.0
	snow.gravity = Vector2(0, 60)
	snow.initial_velocity_min = 30.0
	snow.initial_velocity_max = 70.0
	snow.scale_amount_min = 2.0
	snow.scale_amount_max = 4.0
	snow.texture = _dot_texture()
	snow.emitting = false
	return snow


func _streak_texture() -> ImageTexture:
	var image := Image.create(2, 14, false, Image.FORMAT_RGBA8)
	for y in 14:
		var alpha: float = 0.25 + 0.75 * float(y) / 13.0
		for x in 2:
			image.set_pixel(x, y,
				Color(0.75, 0.85, 1.0, alpha))
	return ImageTexture.create_from_image(image)


func _dot_texture() -> ImageTexture:
	var image := Image.create(8, 8, false, Image.FORMAT_RGBA8)
	for y in 8:
		for x in 8:
			var d: float = Vector2(x - 3.5, y - 3.5).length() / 3.5
			image.set_pixel(x, y, Color(1, 1, 1,
				clampf(1.0 - d, 0.0, 1.0)))
	return ImageTexture.create_from_image(image)
