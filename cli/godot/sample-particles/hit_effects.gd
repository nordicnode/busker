extends Node2D
## Pooled one-shot particle bursts for hits. PROTOTYPE — NOT SHIPPED.
##
## A fixed pool of CPUParticles2D emitters (CPU particles, so
## they also advance under --headless) is created in _ready;
## spawn_burst() reuses a free emitter, or steals the oldest
## busy one when the pool is exhausted, so a burst is never
## allocated mid-game and never silently dropped. No binary
## texture asset: each emitter gets a generated soft-dot
## ImageTexture, tinted per burst via the emitter colour.

signal burst_spawned(world_position: Vector2, amount: int)
signal burst_finished(world_position: Vector2)

const POOL_SIZE := 8
const MIN_AMOUNT := 1
const MAX_AMOUNT := 128
const DEFAULT_AMOUNT := 24
const DEFAULT_COLOR := Color(1.0, 0.75, 0.3, 1.0)
const LIFETIME := 0.6

var bursts_spawned := 0

var _pool: Array[CPUParticles2D] = []
var _busy_order: Array[CPUParticles2D] = []  # oldest first


func _ready() -> void:
	var dot := _make_dot_texture()
	for i in POOL_SIZE:
		var emitter := CPUParticles2D.new()
		emitter.name = "Burst%d" % i
		emitter.amount = DEFAULT_AMOUNT
		emitter.lifetime = LIFETIME
		emitter.one_shot = true
		emitter.explosiveness = 1.0
		emitter.local_coords = false
		emitter.direction = Vector2(0, -1)
		emitter.spread = 180.0
		emitter.gravity = Vector2(0, 900)
		emitter.initial_velocity_min = 120.0
		emitter.initial_velocity_max = 280.0
		emitter.damping_min = 100.0
		emitter.damping_max = 220.0
		emitter.scale_amount_min = 2.0
		emitter.scale_amount_max = 4.0
		emitter.color = DEFAULT_COLOR
		emitter.texture = dot
		emitter.emitting = false
		emitter.finished.connect(_on_emitter_finished.bind(emitter))
		add_child(emitter)
		_pool.append(emitter)


func pool_size() -> int:
	return _pool.size()


func active_count() -> int:
	return _busy_order.size()


## Fire a burst at a world position. Non-finite position or
## an amount outside 1..128 returns ERR_INVALID_PARAMETER
## and changes nothing (no emitter touched, count unchanged).
func spawn_burst(world_position: Vector2,
		color: Color = DEFAULT_COLOR,
		amount: int = DEFAULT_AMOUNT) -> Error:
	if not world_position.is_finite():
		return ERR_INVALID_PARAMETER
	if amount < MIN_AMOUNT or amount > MAX_AMOUNT:
		return ERR_INVALID_PARAMETER
	var emitter := _take_emitter()
	emitter.global_position = world_position
	emitter.amount = amount
	emitter.color = color
	_busy_order.append(emitter)
	bursts_spawned += 1
	emitter.restart()
	burst_spawned.emit(world_position, amount)
	return OK


func _take_emitter() -> CPUParticles2D:
	for emitter in _pool:
		if emitter not in _busy_order:
			return emitter
	# Pool exhausted: steal the oldest busy emitter. Its
	# in-flight particles vanish; the new burst still fires.
	var oldest: CPUParticles2D = _busy_order.pop_front()
	oldest.emitting = false
	return oldest


func _on_emitter_finished(emitter: CPUParticles2D) -> void:
	if emitter in _busy_order:
		_busy_order.erase(emitter)
		burst_finished.emit(emitter.global_position)


func _make_dot_texture() -> ImageTexture:
	var size := 16
	var image := Image.create(size, size, false, Image.FORMAT_RGBA8)
	var centre := Vector2(size, size) * 0.5
	for y in size:
		for x in size:
			var dist := Vector2(x, y).distance_to(centre) / (size * 0.5)
			var alpha := clampf(1.0 - dist, 0.0, 1.0)
			image.set_pixel(x, y, Color(1, 1, 1, alpha * alpha))
	return ImageTexture.create_from_image(image)
