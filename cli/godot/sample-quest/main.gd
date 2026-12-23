extends Node2D
## Quest demo. PROTOTYPE — NOT SHIPPED.
## Arrows/Space move, collect coins, E talks to Ada, H hits the
## dummy, reach the flag; R resets. Progress persists in
## user://quests.cfg. The game reports events; quests.gd owns
## quest state and this scene only renders the tracker.

const SAVE_PATH := "user://quests.cfg"
const SPEED := 300.0
const JUMP_VELOCITY := -560.0
const REACH := 80.0

const Quests := preload("res://quests.gd")

var _log: RefCounted
var _coins: Array[Node2D] = []
var _coin_taken: Array[bool] = []

@onready var _player: CharacterBody2D = $Player
@onready var _ada: Node2D = $Ada
@onready var _dummy: Node2D = $Dummy
@onready var _flag: Node2D = $Flag
@onready var _tracker: Label = $UI/Tracker
@onready var _status: Label = $UI/Status


func _ready() -> void:
	_log = Quests.new()
	_log.define_quest("errands", "Errands", [
		{"id": "coins", "text": "Collect coins", "target": 3},
		{"id": "talk", "text": "Talk to Ada", "target": 1},
	])
	_log.define_quest("training", "Training", [
		{"id": "hits", "text": "Hit the dummy", "target": 2},
		{"id": "flag", "text": "Reach the flag", "target": 1},
	], ["errands"])
	var err: Error = _log.load(SAVE_PATH)
	if err != OK and err != ERR_FILE_NOT_FOUND:
		_status.text = "Save invalid (%s); starting fresh." % err
	_coins = [$Coin1, $Coin2, $Coin3]
	_coin_taken = [false, false, false]
	_sync_coins()
	_log.quest_completed.connect(_on_quest_completed)
	_log.objective_progressed.connect(
			func(_q: String, _o: String, _c: int, _t: int) -> void:
				_save_and_refresh())
	_ensure_started()
	_refresh()


func _physics_process(delta: float) -> void:
	var direction := Input.get_axis("ui_left", "ui_right")
	_player.velocity.x = direction * SPEED
	if not _player.is_on_floor():
		_player.velocity += _player.get_gravity() * delta
	elif Input.is_action_just_pressed("jump"):
		_player.velocity.y = JUMP_VELOCITY
	_player.move_and_slide()
	_check_coins()
	if _near(_flag) and _log.progress("training", "flag") > 0:
		_status.text = "Flag reached."


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("interact"):
		if _near(_ada) and _log.progress("errands", "talk") > 0:
			_status.text = "Ada: Thanks for the help!"
		elif _near(_ada):
			_status.text = "Ada: Nothing more to say."
		else:
			_status.text = "Nobody to talk to here."
	elif event.is_action_pressed("hit"):
		if _near(_dummy) and _log.progress("training", "hits") > 0:
			_status.text = "Whack!"
		elif _near(_dummy):
			_status.text = "The dummy has had enough."
		else:
			_status.text = "Nothing to hit here."
	elif event.is_action_pressed("reset"):
		_log.reset_quest("training")
		_log.reset_quest("errands")
		DirAccess.remove_absolute(SAVE_PATH)
		_coin_taken = [false, false, false]
		_sync_coins()
		_ensure_started()
		_save_and_refresh()
		_status.text = "Quests reset."


func _near(target: Node2D) -> bool:
	return absf(_player.position.x - target.position.x) <= REACH


func _check_coins() -> void:
	for i in _coins.size():
		if _coin_taken[i]:
			continue
		if _player.position.distance_to(_coins[i].position) <= 48.0:
			if _log.progress("errands", "coins") > 0:
				_coin_taken[i] = true
				_coins[i].visible = false
				_status.text = "Coin collected."


func _sync_coins() -> void:
	# Coins already counted in a loaded save stay collected.
	var counted: int = maxi(0, _log.objective_progress("errands", "coins"))
	for i in _coins.size():
		_coin_taken[i] = i < counted
		_coins[i].visible = not _coin_taken[i]


func _ensure_started() -> void:
	if _log.state("errands") == "not_started":
		_log.start_quest("errands")
	if _log.state("errands") == "complete" \
			and _log.state("training") == "not_started":
		_log.start_quest("training")


func _on_quest_completed(quest_id: String) -> void:
	_status.text = "Quest complete: %s" % _log.title(quest_id)
	_ensure_started()
	_save_and_refresh()


func _save_and_refresh() -> void:
	_log.save(SAVE_PATH)
	_refresh()


func _refresh() -> void:
	var lines: Array[String] = []
	for quest_id in _log.quest_ids():
		var quest_state: String = _log.state(quest_id)
		lines.append("%s [%s]" % [_log.title(quest_id), quest_state])
		if quest_state == "not_started":
			lines.append("  (locked)" if not _log.prerequisites_met(quest_id)
					else "  (not started)")
			continue
		for obj in _log.objectives(quest_id):
			lines.append("  [%s] %s %d/%d" % [
				"x" if obj["done"] else " ",
				obj["text"], obj["current"], obj["target"],
			])
	_tracker.text = "\n".join(lines)
	if _status.text.is_empty():
		_status.text = "Arrows/Space move, E talk, H hit, R reset."
