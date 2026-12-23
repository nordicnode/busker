extends Node2D
## Pickup/collectible loop. PROTOTYPE — NOT SHIPPED.
## Main owns score, health and the collected set: coin/gem add
## their amount to score, heart heals (clamped) and is refused
## at full health so it stays in the world for later. The
## collected ids persist to user://pickups.cfg; score is
## re-derived from them on restart, health is not persisted.
## R resets pickups/score/health and deletes the save.
## Refusals change nothing: unknown id ERR_INVALID_PARAMETER,
## already collected ERR_ALREADY_IN_USE, heart at full health
## ERR_UNAVAILABLE, bad kind/amount ERR_INVALID_DATA.

signal pickup_collected(pickup_id, kind, amount)
signal all_collected

const SAVE_PATH := "user://pickups.cfg"
const MAX_HEALTH := 100
const HURT_DAMAGE := 34
const SPEED := 300.0
const JUMP_VELOCITY := -420.0
const KINDS := ["coin", "gem", "heart"]

var score: int = 0
var health: int = MAX_HEALTH
var deaths: int = 0
var start_position: Vector2

var _pickups: Dictionary = {}  # id -> pickup node
var _collected: Array[String] = []


func _ready() -> void:
    start_position = $Player.global_position
    for node in $Pickups.get_children():
        _pickups[node.pickup_id] = node
        node.touched.connect(_on_pickup_touched)
    for id in load_collected():
        _apply_collected(id, false)
    _update_status()


func total_count() -> int:
    return _pickups.size()


func collected_count() -> int:
    return _collected.size()


func remaining_count() -> int:
    return total_count() - collected_count()


func is_collected(pickup_id: String) -> bool:
    return pickup_id in _collected


func collect_pickup(pickup_id: String) -> int:
    if not _pickups.has(pickup_id):
        return ERR_INVALID_PARAMETER
    if is_collected(pickup_id):
        return ERR_ALREADY_IN_USE
    var node = _pickups[pickup_id]
    if node.kind not in KINDS or node.amount <= 0:
        return ERR_INVALID_DATA
    if node.kind == "heart" and health >= MAX_HEALTH:
        return ERR_UNAVAILABLE  # leave it for when it is needed
    _apply_collected(pickup_id, true)
    _update_status()
    return OK


func take_damage(amount: int) -> int:
    if amount <= 0:
        return 0
    var dealt := mini(amount, health)
    health -= dealt
    if health == 0:
        deaths += 1
        health = MAX_HEALTH
        $Player.global_position = start_position
        $Player.velocity = Vector2.ZERO
    _update_status()
    return dealt


func reset_pickups() -> void:
    _collected.clear()
    score = 0
    health = MAX_HEALTH
    for id in _pickups:
        _pickups[id].set_collected(false)
    DirAccess.remove_absolute(
        ProjectSettings.globalize_path(SAVE_PATH))
    _update_status()


func load_collected() -> Array:
    # Missing file = nothing collected. Wrong type, unknown id
    # or a duplicate is ERR_INVALID_DATA territory: fall back
    # to nothing collected, file left untouched.
    var cfg := ConfigFile.new()
    if cfg.load(SAVE_PATH) != OK:
        return []
    var value: Variant = cfg.get_value("pickups", "collected", [])
    if typeof(value) != TYPE_ARRAY:
        return []
    var ids: Array = []
    for entry in value:
        if typeof(entry) != TYPE_STRING \
                or not _pickups.has(entry) or entry in ids:
            return []
        ids.append(entry)
    return ids


func _apply_collected(pickup_id: String, announce: bool) -> void:
    var node = _pickups[pickup_id]
    _collected.append(pickup_id)
    node.set_collected(true)
    if node.kind == "heart":
        if announce:  # a saved heart does not heal on restart
            health = mini(MAX_HEALTH, health + node.amount)
    else:
        score += node.amount
    if announce:
        _save_collected()
        pickup_collected.emit(pickup_id, node.kind, node.amount)
        if remaining_count() == 0:
            all_collected.emit()


func _save_collected() -> void:
    var cfg := ConfigFile.new()
    cfg.set_value("pickups", "collected", _collected)
    cfg.save(SAVE_PATH)


func _on_pickup_touched(pickup: Node) -> void:
    collect_pickup(pickup.pickup_id)


func _physics_process(delta: float) -> void:
    var player: CharacterBody2D = $Player
    if not player.is_on_floor():
        player.velocity.y += ProjectSettings.get_setting(
            "physics/2d/default_gravity") * delta
    var dir := Input.get_axis("ui_left", "ui_right")
    player.velocity.x = dir * SPEED
    if Input.is_action_just_pressed("jump") and player.is_on_floor():
        player.velocity.y = JUMP_VELOCITY
    player.move_and_slide()
    # Retry overlaps every frame: a heart refused at full
    # health is picked up as soon as damage makes room,
    # without leaving and re-entering its area.
    for id in _pickups:
        var node = _pickups[id]
        if not node.is_collected and node.overlaps_body(player):
            collect_pickup(id)


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("hurt"):
        take_damage(HURT_DAMAGE)
    elif event.is_action_pressed("reset"):
        reset_pickups()


func _update_status() -> void:
    var tail := "All collected! R reset" if remaining_count() == 0 \
        else "Arrows move, Space jump, H hurt, R reset"
    $Status.text = "HP %d/%d   Score %d   Pickups %d/%d   %s" \
        % [health, MAX_HEALTH, score, collected_count(),
            total_count(), tail]
