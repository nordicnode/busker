extends Node2D
## Fishing demo — PROTOTYPE, NOT SHIPPED.
## Space (`cast_hook` InputMap = physical Space 32,
## deadzone 0.5): press to cast at the swinging power
## meter, press again inside the bite window to hook,
## then hold to reel and release while the fish
## struggles (red tension bar = ease off). B cycles
## bait (worm/lure/fly), R resets. Records persist
## to user://fishing.cfg.

const Fishing := preload("res://fishing.gd")
const SAVE_PATH := "user://fishing.cfg"
const POND := Rect2(32, 130, 1088, 430)
const DOCK_X := 140.0
const WATER_Y := 470.0

var rod = Fishing.new()
var message = "Press Space to cast."
var power_time = 0.0

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
	rod.load_records(SAVE_PATH)
	rod.cast_done.connect(
		func(dist: float, zone_name: String) -> void:
			message = "Cast %.0f m (%s). Wait for it..." \
				% [dist, zone_name])
	rod.bite.connect(func() -> void:
		message = "BITE! Press Space NOW!")
	rod.hooked.connect(func(quality: String) -> void:
		message = "%s hook! Hold Space to reel, " \
			% quality \
			+ "release while it struggles.")
	rod.missed.connect(func() -> void:
		message = "Too slow — it spat the hook.")
	rod.caught.connect(
		func(species: String, weight: float,
				value: int) -> void:
			message = "Caught a %s, %.2f kg (+%d)!" \
				% [species, weight, value]
			rod.save_records(SAVE_PATH))
	rod.escaped.connect(func(reason: String) -> void:
		message = "It got away (%s)." % reason)


func power() -> float:
	# Triangle wave 0..1, one swing per 1.6 s.
	return absf(fmod(power_time, 1.6) / 0.8 - 1.0)


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("cast_hook"):
		match rod.state():
			"idle":
				rod.cast(power())
			"bite":
				rod.hook()
			"waiting":
				rod.reel_in()
				message = "Reeled in empty."
	elif event is InputEventKey and event.pressed \
			and not event.echo:
		if event.physical_keycode == KEY_B \
				and rod.state() == "idle":
			message = "Bait: %s." % rod.cycle_bait()
		elif event.physical_keycode == KEY_R:
			rod.reset()
			message = "Reset. Press Space to cast."


func _process(delta: float) -> void:
	power_time += delta
	rod.advance(delta,
		Input.is_action_pressed("cast_hook"))
	message_label.text = message
	var biggest_name = rod.biggest_species()
	if biggest_name == "":
		biggest_name = "-"
	status_label.text = "state %s  bait %s" \
		% [rod.state(), rod.bait()] \
		+ "  distance %.0f m  tension %d%%" \
		% [rod.distance_m(), int(rod.tension())] \
		+ "  caught %d  biggest %s %.2f kg" \
		% [rod.caught_count(), biggest_name,
			rod.biggest_weight_kg()] \
		+ "  value %d" % rod.total_value()
	queue_redraw()


func _bobber_pos() -> Vector2:
	var x = DOCK_X + rod.distance_m() * 17.0
	return Vector2(minf(x, POND.end.x - 30.0),
		WATER_Y)


func _draw() -> void:
	# Pond, depth zones, dock.
	draw_rect(POND, Color(0.1, 0.3, 0.45), true)
	draw_rect(Rect2(DOCK_X + 20.0 * 17.0, POND.position.y,
		15.0 * 17.0, POND.size.y),
		Color(0.08, 0.24, 0.4), true)
	draw_rect(Rect2(DOCK_X + 35.0 * 17.0, POND.position.y,
		POND.end.x - DOCK_X - 35.0 * 17.0,
		POND.size.y), Color(0.05, 0.16, 0.3), true)
	draw_rect(POND, Color(0.8, 0.85, 0.9), false, 3.0)
	draw_rect(Rect2(48, WATER_Y - 14, 120, 16),
		Color(0.45, 0.32, 0.2), true)
	# Angler.
	draw_circle(Vector2(120, WATER_Y - 46), 13,
		Color(0.95, 0.8, 0.6))
	draw_line(Vector2(120, WATER_Y - 34),
		Vector2(120, WATER_Y - 14),
		Color(0.2, 0.5, 0.3), 8.0)
	var rod_tip = Vector2(196, WATER_Y - 96)
	draw_line(Vector2(120, WATER_Y - 40), rod_tip,
		Color(0.3, 0.2, 0.12), 4.0)
	if rod.state() != "idle":
		var bobber = _bobber_pos()
		var dip = 6.0 if rod.state() == "bite" else 0.0
		draw_line(rod_tip,
			bobber + Vector2(0, dip),
			Color(0.9, 0.9, 0.9, 0.8), 2.0)
		draw_circle(bobber + Vector2(0, dip), 7,
			Color(0.9, 0.2, 0.2))
		draw_circle(bobber + Vector2(0, dip + 5), 7,
			Color(0.95, 0.95, 0.95))
		if rod.state() == "reeling":
			# Fish shadow under the bobber; red flash
			# while struggling.
			var tint = Color(0.9, 0.3, 0.3, 0.7) \
				if rod.is_struggling() \
				else Color(0.1, 0.2, 0.25, 0.8)
			draw_circle(bobber + Vector2(0, 42),
				20, tint)
	# Power meter while idle, tension bar while reeling.
	if rod.state() == "idle":
		draw_rect(Rect2(32, 566, 300, 16),
			Color(0.2, 0.2, 0.25), true)
		draw_rect(Rect2(32, 566, 300.0 * power(), 16),
			Color(0.3, 0.8, 0.4), true)
	if rod.state() == "reeling":
		draw_rect(Rect2(32, 566, 300, 16),
			Color(0.2, 0.2, 0.25), true)
		var t = rod.tension() / 100.0
		draw_rect(Rect2(32, 566, 300.0 * t, 16),
			Color(0.9, 0.25, 0.2) if t > 0.75
			else Color(0.95, 0.8, 0.3), true)
