extends Control
## Minimap. PROTOTYPE — NOT SHIPPED.
## A Control that draws itself in _draw(): background,
## screen grid lines, registered markers, the camera
## viewport rectangle, and the player dot. No SubViewport
## and no second camera — for a bounded level the mapping
## is just a scale, and spelling it out makes it testable.
## (For a huge/streamed world a SubViewport minimap that
## renders the real scene is the usual alternative; it
## costs a second render pass and shows only what the
## scene draws, where markers here show what you register.)
##
## Two modes:
##   FULL    the whole world_bounds fits the map.
##   FOLLOW  a window follow_range world px wide, centred
##           on the player and clamped inside world_bounds,
##           so the window never shows outside the world.
## Markers outside the visible window are pinned to the
## nearest map edge (clamped), so an off-screen goal still
## points the way instead of vanishing.
##
## Refusals change nothing: empty marker id, non-finite
## positions, non-positive/non-finite follow range, and
## an invalid mode return ERR_INVALID_PARAMETER; adding
## an existing id returns ERR_ALREADY_IN_USE; moving or
## removing an unknown id returns ERR_DOES_NOT_EXIST.

signal marker_added(id: String)
signal marker_removed(id: String)
signal mode_changed(mode: int)

enum Mode { FULL, FOLLOW }

const MIN_FOLLOW_RANGE := 144.0
const FALLBACK_SIZE := Vector2(288, 54)

## World rectangle the FULL mode fits into the map.
@export var world_bounds := Rect2(0, 0, 3456, 648)
## World width shown in FOLLOW mode (one screen default).
@export var follow_range := 1152.0
@export var mode: Mode = Mode.FULL

var _markers: Dictionary = {}  # id -> {position, color}
var _player_position := Vector2.ZERO
var _has_player := false
var _viewport_rect := Rect2()
var _has_viewport := false


static func _finite(v: Vector2) -> bool:
	return is_finite(v.x) and is_finite(v.y)


## World -> map px, clamped so off-window points pin to
## the nearest edge. Degenerate bounds/size map to ZERO.
static func world_to_map(world_pos: Vector2, bounds: Rect2,
		map_size: Vector2) -> Vector2:
	if bounds.size.x <= 0.0 or bounds.size.y <= 0.0 \
			or map_size.x <= 0.0 or map_size.y <= 0.0:
		return Vector2.ZERO
	var fraction: Vector2 = (world_pos - bounds.position) / bounds.size
	fraction = fraction.clamp(Vector2.ZERO, Vector2.ONE)
	return fraction * map_size


## Map px -> world, clamped to the bounds. Inverse of
## world_to_map for points inside the window.
static func map_to_world(map_pos: Vector2, bounds: Rect2,
		map_size: Vector2) -> Vector2:
	if bounds.size.x <= 0.0 or bounds.size.y <= 0.0 \
			or map_size.x <= 0.0 or map_size.y <= 0.0:
		return bounds.position
	var fraction: Vector2 = (map_pos / map_size).clamp(
		Vector2.ZERO, Vector2.ONE)
	return bounds.position + fraction * bounds.size


## FOLLOW window: range wide, map aspect, centred on the
## player, clamped inside the world. A range covering the
## world (at map aspect) degenerates to the full bounds.
static func follow_bounds(center: Vector2, range_width: float,
		map_size: Vector2, bounds: Rect2) -> Rect2:
	if map_size.x <= 0.0 or map_size.y <= 0.0:
		return bounds
	var width: float = minf(range_width, bounds.size.x)
	var height: float = width * map_size.y / map_size.x
	if height > bounds.size.y:
		height = bounds.size.y
		width = height * map_size.x / map_size.y
	var window: Vector2 = Vector2(width, height)
	var origin: Vector2 = center - window * 0.5
	origin.x = clampf(origin.x, bounds.position.x,
		bounds.position.x + bounds.size.x - width)
	origin.y = clampf(origin.y, bounds.position.y,
		bounds.position.y + bounds.size.y - height)
	return Rect2(origin, window)


func _map_size() -> Vector2:
	return size if size.x > 0.0 and size.y > 0.0 \
		else FALLBACK_SIZE


## The world rectangle currently shown.
func effective_bounds() -> Rect2:
	if mode == Mode.FOLLOW and _has_player:
		return follow_bounds(_player_position, follow_range,
			_map_size(), world_bounds)
	return world_bounds


func to_map(world_pos: Vector2) -> Vector2:
	return world_to_map(world_pos, effective_bounds(),
		_map_size())


func add_marker(id: String, world_pos: Vector2,
		color: Color = Color.WHITE) -> Error:
	if id.is_empty() or not _finite(world_pos):
		return ERR_INVALID_PARAMETER
	if _markers.has(id):
		return ERR_ALREADY_IN_USE
	_markers[id] = {"position": world_pos, "color": color}
	marker_added.emit(id)
	queue_redraw()
	return OK


func move_marker(id: String, world_pos: Vector2) -> Error:
	if not _finite(world_pos):
		return ERR_INVALID_PARAMETER
	if not _markers.has(id):
		return ERR_DOES_NOT_EXIST
	_markers[id]["position"] = world_pos
	queue_redraw()
	return OK


func remove_marker(id: String) -> Error:
	if not _markers.has(id):
		return ERR_DOES_NOT_EXIST
	_markers.erase(id)
	marker_removed.emit(id)
	queue_redraw()
	return OK


func has_marker(id: String) -> bool:
	return _markers.has(id)


func marker_count() -> int:
	return _markers.size()


func marker_position(id: String) -> Vector2:
	if not _markers.has(id):
		return Vector2.ZERO
	var pos: Vector2 = _markers[id]["position"]
	return pos


func set_player_position(world_pos: Vector2) -> Error:
	if not _finite(world_pos):
		return ERR_INVALID_PARAMETER
	_player_position = world_pos
	_has_player = true
	queue_redraw()
	return OK


func player_position() -> Vector2:
	return _player_position


## Camera view rectangle in world px, drawn as an outline
## (clipped to the map by the same clamping).
func set_viewport_rect(rect: Rect2) -> Error:
	if not _finite(rect.position) or not _finite(rect.size) \
			or rect.size.x <= 0.0 or rect.size.y <= 0.0:
		return ERR_INVALID_PARAMETER
	_viewport_rect = rect
	_has_viewport = true
	queue_redraw()
	return OK


func set_mode(new_mode: int) -> Error:
	if new_mode != Mode.FULL and new_mode != Mode.FOLLOW:
		return ERR_INVALID_PARAMETER
	if mode == new_mode:
		return OK  # no-op, no signal
	mode = new_mode
	mode_changed.emit(mode)
	queue_redraw()
	return OK


func set_follow_range(range_width: float) -> Error:
	if not is_finite(range_width) or range_width <= 0.0:
		return ERR_INVALID_PARAMETER
	follow_range = maxf(range_width, MIN_FOLLOW_RANGE)
	queue_redraw()
	return OK


func _draw() -> void:
	var map_size: Vector2 = _map_size()
	draw_rect(Rect2(Vector2.ZERO, map_size),
		Color(0.08, 0.1, 0.14, 0.85))
	# One grid line per screen width of world (1152 px).
	var bounds: Rect2 = effective_bounds()
	var first: int = ceili(bounds.position.x / 1152.0)
	var last: int = floori(bounds.end.x / 1152.0)
	for i in range(first, last + 1):
		var x: float = to_map(Vector2(i * 1152.0, bounds.position.y)).x
		draw_line(Vector2(x, 0), Vector2(x, map_size.y),
			Color(1, 1, 1, 0.15), 1.0)
	if _has_viewport:
		var top_left: Vector2 = to_map(_viewport_rect.position)
		var bottom_right: Vector2 = to_map(_viewport_rect.end)
		draw_rect(Rect2(top_left, bottom_right - top_left),
			Color(1, 1, 1, 0.5), false, 1.0)
	for id in _markers:
		draw_circle(to_map(_markers[id]["position"]), 4.0,
			_markers[id]["color"])
	if _has_player:
		var at: Vector2 = to_map(_player_position)
		draw_circle(at, 5.0, Color.WHITE)
		draw_arc(at, 7.0, 0.0, TAU, 24,
			Color(0.3, 0.6, 0.95, 1), 2.0)
	draw_rect(Rect2(Vector2.ZERO, map_size),
		Color(1, 1, 1, 0.6), false, 1.0)
