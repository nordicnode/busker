extends Node2D
## Parallax layer rig. PROTOTYPE — NOT SHIPPED.
## Manual parallax math, spelled out so it is unit-testable:
## Godot's built-in ParallaxBackground/ParallaxLayer
## (motion_scale + motion_mirroring) does the same job and
## tiles infinitely; this version suits a bounded level and
## makes the offset formula explicit.
##
## Each registered layer has a factor: how fast its content
## scrolls across the screen relative to the camera.
##   factor 0.0  fixed to the screen (infinitely far sky)
##   factor 0.5  scrolls at half camera speed (mid hills)
##   factor 1.0  locked to the world (no parallax)
##   factor > 1  scrolls faster than the world (foreground)
## A world-locked node at x appears at x - camera.x, so to
## appear at x - factor * camera.x the layer node itself is
## offset by (camera - reference) * (1 - factor), where
## reference is the camera position the layers were authored
## against (offset is zero there).
##
## Refusals change nothing: null layer, factor outside
## 0.0..2.0 or non-finite, unknown layer on set_factor, and
## non-finite camera position all return
## ERR_INVALID_PARAMETER; registering the same layer twice
## returns ERR_ALREADY_IN_USE (use set_factor to retune).

signal factor_changed(layer: Node2D, factor: float)

const MIN_FACTOR := 0.0
const MAX_FACTOR := 2.0

## Camera position the layer art is authored against.
@export var reference_position := Vector2(576, 324)
## When false every layer offset is zero (factor 1 behaviour),
## so the depth effect can be A/B compared with one key.
@export var parallax_enabled := true

var _factors: Dictionary = {}  # Node2D -> float
var _last_camera := Vector2(576, 324)


func _ready() -> void:
	# Demo layers, far to near. Shapes are generated here so
	# the scene stays small and no binary assets are needed.
	_build_sky($Sky)
	_build_ridge($Mountains, Color(0.35, 0.42, 0.62, 1), 560.0,
		210.0, 288.0, 37)
	_build_ridge($Hills, Color(0.25, 0.5, 0.38, 1), 560.0,
		110.0, 192.0, 53)
	_build_foreground($Foreground)
	register_layer($Sky, 0.1)
	register_layer($Mountains, 0.3)
	register_layer($Hills, 0.6)
	register_layer($Foreground, 1.2)
	update_layers(reference_position)


static func layer_offset(camera_position: Vector2,
		reference: Vector2, factor: float) -> Vector2:
	return (camera_position - reference) * (1.0 - factor)


func layer_count() -> int:
	return _factors.size()


func has_layer(layer: Node2D) -> bool:
	return layer != null and _factors.has(layer)


func factor_of(layer: Node2D) -> float:
	# -1.0 means "not registered"; real factors are >= 0.
	return float(_factors.get(layer, -1.0))


func register_layer(layer: Node2D, factor: float) -> Error:
	if layer == null or not _valid_factor(factor):
		return ERR_INVALID_PARAMETER
	if _factors.has(layer):
		return ERR_ALREADY_IN_USE
	_factors[layer] = factor
	_apply(layer)
	return OK


func set_factor(layer: Node2D, factor: float) -> Error:
	if layer == null or not _factors.has(layer) \
			or not _valid_factor(factor):
		return ERR_INVALID_PARAMETER
	if is_equal_approx(float(_factors[layer]), factor):
		return OK
	_factors[layer] = factor
	_apply(layer)
	factor_changed.emit(layer, factor)
	return OK


func set_parallax_enabled(enabled: bool) -> void:
	parallax_enabled = enabled
	for layer in _factors:
		_apply(layer)


func update_layers(camera_position: Vector2) -> Error:
	if not camera_position.is_finite():
		return ERR_INVALID_PARAMETER
	_last_camera = camera_position
	for layer in _factors:
		_apply(layer)
	return OK


func _valid_factor(factor: float) -> bool:
	return is_finite(factor) and factor >= MIN_FACTOR \
		and factor <= MAX_FACTOR


func _apply(layer: Node2D) -> void:
	if parallax_enabled:
		layer.position = layer_offset(_last_camera,
			reference_position, float(_factors[layer]))
	else:
		layer.position = Vector2.ZERO


func _build_sky(sky: Node2D) -> void:
	# Oversized backdrop: at factor 0.1 the layer barely
	# moves, so covering -576..2304 covers every camera x.
	var rect := Polygon2D.new()
	rect.color = Color(0.55, 0.75, 0.95, 1)
	rect.polygon = PackedVector2Array([
		Vector2(-576, 0), Vector2(2304, 0),
		Vector2(2304, 648), Vector2(-576, 648)])
	sky.add_child(rect)
	var sun := Polygon2D.new()
	sun.color = Color(0.98, 0.85, 0.4, 1)
	var points := PackedVector2Array()
	for i in 24:
		var angle := TAU * float(i) / 24.0
		points.append(Vector2(880, 130)
			+ Vector2(cos(angle), sin(angle)) * 46.0)
	sun.polygon = points
	sky.add_child(sun)


func _build_ridge(layer: Node2D, color: Color, base_y: float,
		max_height: float, step: float, seed_step: int) -> void:
	# Deterministic sawtooth ridge from x=-576 to x=4032;
	# nearer layers travel further, so they need more span.
	var points := PackedVector2Array()
	points.append(Vector2(-576, base_y))
	var x := -576.0
	var i := 0
	while x < 4032.0:
		var height := max_height * (0.45
			+ 0.55 * float((i * seed_step) % 10) / 9.0)
		points.append(Vector2(x + step * 0.5, base_y - height))
		points.append(Vector2(x + step, base_y))
		x += step
		i += 1
	points.append(Vector2(4032, base_y))
	var ridge := Polygon2D.new()
	ridge.color = color
	ridge.polygon = points
	layer.add_child(ridge)


func _build_foreground(layer: Node2D) -> void:
	# Fence posts in front of the player (factor 1.2, so
	# they sweep past faster than the world). Span is wide
	# because the offset goes negative as the camera moves.
	var x := -1152.0
	while x < 4608.0:
		var post := Polygon2D.new()
		post.color = Color(0.16, 0.12, 0.1, 0.85)
		post.polygon = PackedVector2Array([
			Vector2(x, 470), Vector2(x + 18, 470),
			Vector2(x + 18, 648), Vector2(x, 648)])
		layer.add_child(post)
		x += 288.0
