extends SceneTree
## Headless engine test: fade transition A -> B -> A through
## the Transition autoload, plus busy/bad-path guards.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_TRANSITION_PASS / SAMPLE_TRANSITION_FAIL, quits 0/1.
## Flagged risks: --script autoload handling (if the Transition
## autoload is absent under --script, this test instantiates
## transition.gd itself and reports that in stdout — the state
## machine is still the real one); change_scene_to_file under a
## SceneTree script sets current_scene, asserted below. Verbatim
## stdout/stderr is the finding; do not silently patch around it.


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	print("SAMPLE_TRANSITION_FAIL ", msg)
	quit(1)


func _wait_idle(transition: Node) -> bool:
	for i in 600:
		await process_frame
		if not transition.is_busy():
			return true
	return false


func _run() -> void:
	var transition: Node = root.get_node_or_null("Transition")
	if transition == null:
		print("autoload absent under --script; instantiating transition.gd")
		transition = load("res://transition.gd").new()
		root.add_child(transition)
		await process_frame

	# Guards: missing scene refused, state stays idle.
	if transition.change_scene("res://nope.tscn") != ERR_FILE_NOT_FOUND:
		_fail("missing scene not ERR_FILE_NOT_FOUND")
		return
	if transition.is_busy():
		_fail("busy after refused change_scene")
		return

	# A -> B, with re-entry refused while busy.
	if transition.change_scene("res://second.tscn") != OK:
		_fail("change_scene to second.tscn refused")
		return
	if transition.change_scene("res://main.tscn") != ERR_BUSY:
		_fail("re-entry while busy not ERR_BUSY")
		return
	if not await _wait_idle(transition):
		_fail("transition to second.tscn never finished")
		return
	if current_scene == null or current_scene.scene_file_path != "res://second.tscn":
		_fail("current_scene is not second.tscn: %s" % current_scene)
		return
	if transition.get_alpha() != 0.0:
		_fail("alpha not back to 0 alpha=%s" % transition.get_alpha())
		return
	if transition.last_error != OK:
		_fail("last_error not OK: %s" % transition.last_error)
		return

	# B -> A round trip.
	if transition.change_scene("res://main.tscn") != OK:
		_fail("change_scene back to main.tscn refused")
		return
	if not await _wait_idle(transition):
		_fail("transition back to main.tscn never finished")
		return
	if current_scene == null or current_scene.scene_file_path != "res://main.tscn":
		_fail("current_scene is not main.tscn: %s" % current_scene)
		return
	print("SAMPLE_TRANSITION_PASS")
	quit(0)
