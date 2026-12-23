extends Area2D
## One collectible. PROTOTYPE — NOT SHIPPED.
## Touching it (body in group "player") asks Main to collect
## it; Main owns score/health/collected state and may refuse
## (e.g. a heart at full health stays in the world). This node
## only reports the touch, bobs, and hides once collected.

signal touched(pickup)

@export var pickup_id: String = ""
@export var kind: String = "coin"  # coin | gem | heart
@export var amount: int = 10

var is_collected: bool = false

const KIND_COLORS := {
    "coin": Color(0.95, 0.8, 0.2),
    "gem": Color(0.3, 0.85, 0.9),
    "heart": Color(0.9, 0.3, 0.35),
}
const BOB_PIXELS := 4.0
const BOB_SPEED := 3.0

var _bob_phase: float = 0.0


func _ready() -> void:
    body_entered.connect(_on_body_entered)
    _bob_phase = global_position.x * 0.01  # desync neighbours
    _refresh()


func _process(delta: float) -> void:
    if is_collected:
        return
    _bob_phase += delta * BOB_SPEED
    $Visual.position.y = sin(_bob_phase) * BOB_PIXELS


func set_collected(collected: bool) -> void:
    is_collected = collected
    visible = not collected
    set_deferred("monitoring", not collected)
    if not collected:
        _refresh()


func _refresh() -> void:
    $Visual.color = KIND_COLORS.get(kind, Color(1, 1, 1))


func _on_body_entered(body: Node2D) -> void:
    if body.is_in_group("player") and not is_collected:
        touched.emit(self)
