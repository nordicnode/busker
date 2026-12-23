extends Node2D
## Cutscene demo. PROTOTYPE — NOT SHIPPED.
## C plays the scripted scene (Hero walks to Ada, they talk, a
## fade dips), Space skips the current step, Escape skips all.
## Player input is locked while the cutscene plays: arrows only
## move the Hero when idle, which is the game's side of the deal.

const Cutscene := preload("res://cutscene.gd")

var _cutscene: Node
var _status: Label
var _hero: Node2D
var _npc: Node2D


func _ready() -> void:
	_hero = $Hero
	_npc = $Npc
	_status = $UI/Status
	_cutscene = Cutscene.new()
	add_child(_cutscene)
	_cutscene.setup({"Hero": _hero, "Npc": _npc},
			$UI/Fade, $UI/Caption)
	_cutscene.cutscene_finished.connect(_on_finished)
	var err: Error = _cutscene.set_steps([
		{"type": "say", "speaker": "Ada",
			"text": "You came. Walk with me."},
		{"type": "move", "actor": "Hero",
			"to": Vector2(520, 536), "seconds": 1.6},
		{"type": "wait", "seconds": 0.4},
		{"type": "say", "speaker": "Hero",
			"text": "Lead the way."},
		{"type": "move", "actor": "Npc",
			"to": Vector2(760, 536), "seconds": 1.2},
		{"type": "fade", "to_alpha": 0.65, "seconds": 0.7},
		{"type": "wait", "seconds": 0.3},
		{"type": "fade", "to_alpha": 0.0, "seconds": 0.7},
		{"type": "say", "speaker": "Ada",
			"text": "We are here.", "seconds": 1.5},
	])
	assert(err == OK)
	_update_status("C: play cutscene. Arrows move Hero when idle.")


func _update_status(extra: String) -> void:
	_status.text = "state=%s step=%d/%d  %s" % [
		_cutscene.state(), _cutscene.current_index() + 1,
		_cutscene.step_count(), extra]


func _on_finished(skipped: bool) -> void:
	_update_status("finished (skipped=%s). C: replay." % skipped)


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("play_cutscene"):
		if _cutscene.play() == OK:
			_update_status("playing; Space skip step, Esc skip all.")
	elif event.is_action_pressed("skip_step"):
		_cutscene.skip_step()
		_update_status("skipped step.")
	elif event.is_action_pressed("skip_all"):
		_cutscene.skip_all()


func _process(delta: float) -> void:
	if _cutscene.is_playing():
		return  # input locked during the cutscene
	var dir := Input.get_axis("ui_left", "ui_right")
	_hero.position.x = clampf(
			_hero.position.x + dir * 260.0 * delta, 40.0, 1112.0)
