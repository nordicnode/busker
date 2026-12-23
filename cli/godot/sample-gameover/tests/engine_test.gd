extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_GAMEOVER_PASS, exit 0. Report verbatim stdout/stderr.
## Writes then deletes user://best_score.cfg in the copy's user dir.
## Never presses Retry (valid path) or Quit for real: scene change
## and quit would end the test, so retry is asserted by the
## missing-scene refusal and scene existence only. Restores
## paused=false before exiting so a failure cannot wedge the run.
## Flagged risk: parse_input_event timing vs _unhandled_input, and
## focus assertions under the headless display driver.
## PROTOTYPE — NOT SHIPPED.

var failures: Array[String] = []


func check(cond: bool, label: String) -> void:
	if not cond:
		failures.append(label)
		print("FAIL: ", label)


func _init() -> void:
	_run.call_deferred()


func _press_h() -> void:
	var press := InputEventKey.new()
	press.physical_keycode = KEY_H
	press.pressed = true
	Input.parse_input_event(press)
	var release := InputEventKey.new()
	release.physical_keycode = KEY_H
	release.pressed = false
	Input.parse_input_event(release)


func _run() -> void:
	if FileAccess.file_exists("user://best_score.cfg"):
		DirAccess.remove_absolute("user://best_score.cfg")
	check(ResourceLoader.exists("res://game.tscn"), "game scene exists")
	var hurt_events := InputMap.action_get_events("hurt")
	check(hurt_events.size() == 1
			and hurt_events[0] is InputEventKey
			and (hurt_events[0] as InputEventKey).physical_keycode == KEY_H,
			"hurt bound to physical H")

	var game: Node2D = load("res://game.tscn").instantiate()
	root.add_child(game)
	for i in 5:
		await process_frame
	var over: CanvasLayer = game.get_node("GameOver")
	check(not over.visible and not over.shown, "overlay hidden at start")
	check(not paused, "tree not paused at start")
	check(over.best_score == 0, "fresh best is 0")
	check(over.retry() == ERR_UNAVAILABLE, "retry before death refused")
	check(over.show_game_over(-1) == ERR_INVALID_PARAMETER
			and not over.shown, "negative score refused, still hidden")

	# Score, then real H presses: 100 -> 66 -> 32 -> dead at 0.
	check(game.add_score(30) == 30, "score accumulates")
	_press_h()
	for i in 5:
		await process_frame
	check(game.health == 66, "H press hurts for 34")
	check(game.take_damage(32) == 32 and not game.dead,
			"non-lethal damage, still alive")
	check(game.take_damage(999) == 34 and game.dead and game.health == 0,
			"lethal damage clamped, dead")
	for i in 3:
		await process_frame
	check(over.visible and over.shown, "overlay shown on death")
	check(paused, "tree paused behind overlay")
	check(over.final_score == 30, "final score is score at death")
	check(over.is_new_best and over.best_score == 30, "new best recorded")
	check(str(over.get_node("Panel/VBox/Score").text) == "Score: 30",
			"score label shows final score")
	check(str(over.get_node("Panel/VBox/Best").text) == "New best!",
			"best label flags new best")

	# Death is final: late hits/score and a second show change nothing.
	check(game.take_damage(10) == 0 and game.add_score(10) == 0,
			"no damage or score after death")
	check(over.show_game_over(999) == ERR_ALREADY_IN_USE
			and over.final_score == 30 and over.best_score == 30,
			"second show refused, first score stands")

	# Best persisted: a fresh overlay instance loads it back.
	var probe: CanvasLayer = load("res://game_over.tscn").instantiate()
	root.add_child(probe)
	for i in 3:
		await process_frame
	check(probe.best_score == 30, "best score round-trips via cfg")
	probe.queue_free()

	# Retry with a missing scene refuses; overlay and pause stay.
	over.retry_scene_path = "res://no_such_scene.tscn"
	check(over.retry() == ERR_FILE_NOT_FOUND, "missing retry scene refused")
	check(over.visible and paused, "overlay up and paused after refusal")
	over.retry_scene_path = over.GAME_SCENE

	# Corrupt best: wrong type is ERR_INVALID_DATA, best falls to 0.
	var f := FileAccess.open("user://best_score.cfg", FileAccess.WRITE)
	f.store_string("[scores]\n\nbest=\"lots\"\n")
	f.close()
	check(over.load_best() == ERR_INVALID_DATA and over.best_score == 0,
			"corrupt best refused, falls back to 0")

	paused = false
	DirAccess.remove_absolute("user://best_score.cfg")
	if failures.is_empty():
		print("SAMPLE_GAMEOVER_PASS")
		quit(0)
	else:
		print("SAMPLE_GAMEOVER_FAIL ", failures)
		quit(1)
