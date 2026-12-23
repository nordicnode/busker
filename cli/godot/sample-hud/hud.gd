extends CanvasLayer
## Health-bar HUD. PROTOTYPE — NOT SHIPPED.
## Drop-in: add as a node, call set_health(current, max_health)
## whenever health changes. Builds its own controls in _ready,
## so no scene wiring is needed. Display only — owns no health
## state of record; the game stays authoritative.
## Fill animates toward the target; a pale "ghost" bar lags
## behind on damage (never on heal) to show recent loss.
## Colour: green > 50%, amber > 25%, red <= 25%, pulsing
## while alive at low health.

signal health_display_changed(current: int, max_health: int)

const BAR_WIDTH := 400.0
const BAR_HEIGHT := 24.0
const FILL_RATE := 1.5 # fraction per second toward target
const GHOST_RATE := 0.35 # fraction per second, damage only
const LOW_FRACTION := 0.25
const MID_FRACTION := 0.5

var current: int = 100
var max_health: int = 100
var displayed_fraction: float = 1.0
var ghost_fraction: float = 1.0

var _elapsed: float = 0.0
var _ghost: ColorRect
var _fill: ColorRect
var _label: Label


func _ready() -> void:
	var background := ColorRect.new()
	background.position = Vector2(16, 16)
	background.size = Vector2(BAR_WIDTH, BAR_HEIGHT)
	background.color = Color(0.12, 0.12, 0.14, 0.9)
	add_child(background)
	_ghost = ColorRect.new()
	_ghost.position = background.position
	_ghost.size = background.size
	_ghost.color = Color(0.95, 0.85, 0.6, 0.85)
	add_child(_ghost)
	_fill = ColorRect.new()
	_fill.position = background.position
	_fill.size = background.size
	add_child(_fill)
	_label = Label.new()
	_label.position = Vector2(16, 44)
	add_child(_label)
	_refresh()


## Clamp and store. Returns true only on a real change.
## Healing snaps the ghost up; damage leaves it to drain.
func set_health(p_current: int, p_max_health: int) -> bool:
	var new_max := maxi(1, p_max_health)
	var new_current := clampi(p_current, 0, new_max)
	if new_current == current and new_max == max_health:
		return false
	var healed := float(new_current) / float(new_max) > fraction()
	current = new_current
	max_health = new_max
	if healed:
		ghost_fraction = fraction()
	health_display_changed.emit(current, max_health)
	_refresh()
	return true


func fraction() -> float:
	return float(current) / float(max_health)


func bar_color(f: float) -> Color:
	if f > MID_FRACTION:
		return Color(0.2, 0.8, 0.3)
	if f > LOW_FRACTION:
		return Color(0.9, 0.7, 0.2)
	return Color(0.85, 0.2, 0.2)


## Alpha for the low-health pulse; 1.0 when not low or dead.
func pulse_alpha() -> float:
	if current == 0 or fraction() > LOW_FRACTION:
		return 1.0
	return 0.65 + 0.35 * sin(_elapsed * 6.0)


func _process(delta: float) -> void:
	_elapsed += delta
	var target := fraction()
	displayed_fraction = move_toward(
		displayed_fraction, target, FILL_RATE * delta)
	ghost_fraction = move_toward(
		ghost_fraction, target, GHOST_RATE * delta)
	if ghost_fraction < displayed_fraction:
		ghost_fraction = displayed_fraction
	_refresh()


func _refresh() -> void:
	if _fill == null:
		return
	_fill.size.x = BAR_WIDTH * displayed_fraction
	_ghost.size.x = BAR_WIDTH * ghost_fraction
	var color := bar_color(fraction())
	color.a = pulse_alpha()
	_fill.color = color
	_label.text = "HP %d/%d" % [current, max_health]
