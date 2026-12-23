extends Node2D
## Game stub that dies: Space scores, H hurts, death shows the
## game-over overlay. PROTOTYPE — NOT SHIPPED.
##
## Health/score rules are deliberately tiny (the reusable health
## component is sample-health, the HUD is sample-hud); this
## template is about the death -> overlay -> retry loop. Death
## fires once: damage after death is refused, so the overlay's
## final score cannot be rewritten by late hits.

const MAX_HEALTH := 100
const HURT_AMOUNT := 34
const SCORE_AMOUNT := 10

var health: int = MAX_HEALTH
var score: int = 0
var dead: bool = false

@onready var _status: Label = $Status
@onready var _game_over: CanvasLayer = $GameOver


func _ready() -> void:
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if dead:
		return
	if event.is_action_pressed("hurt"):
		take_damage(HURT_AMOUNT)
	elif event.is_action_pressed("ui_accept"):
		add_score(SCORE_AMOUNT)


## Returns actual damage dealt (clamped at 0 health). Non-positive
## amounts and hits after death deal 0 and change nothing.
func take_damage(amount: int) -> int:
	if amount <= 0 or dead:
		return 0
	var dealt := mini(amount, health)
	health -= dealt
	if health == 0:
		dead = true
		_game_over.show_game_over(score)
	_refresh()
	return dealt


## Returns actual points added. Scoring after death adds 0: the
## final score is already on the overlay.
func add_score(points: int) -> int:
	if points <= 0 or dead:
		return 0
	score += points
	_refresh()
	return points


func _refresh() -> void:
	_status.text = "HP %d/%d   Score %d   Space: +10 score, H: hurt" \
			% [health, MAX_HEALTH, score]
