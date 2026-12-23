extends SceneTree
## Headless engine test: remap logic through the real InputMap.
## NOT RUN locally (no Godot engine on this VM, E1/E2 owed).
## Run against a COPY:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Prints SAMPLE_REMAP_PASS / SAMPLE_REMAP_FAIL, quits 0/1.
## Flagged risks: --script autoload handling (this test uses
## the Remap autoload if present, else instantiates remap.gd
## itself and says so); user://remap.cfg in the copy's user
## dir is written/deleted by the test — run on a copy only.
## The test restores defaults at the end either way.


func _init() -> void:
	_run.call_deferred()


func _fail(msg: String) -> void:
	print("SAMPLE_REMAP_FAIL ", msg)
	quit(1)


func _run() -> void:
	var remap: Node = root.get_node_or_null("Remap")
	if remap == null:
		print("note: Remap autoload absent under --script; ",
				"instantiating remap.gd directly")
		remap = load("res://remap.gd").new()
		root.add_child(remap)
	for action in ["jump", "move_left", "move_right"]:
		if not InputMap.has_action(action):
			_fail("no action " + action)
			return

	# Start from known defaults regardless of any saved cfg.
	if remap.reset_defaults() != OK:
		_fail("reset_defaults failed")
		return
	if remap.bound_key("jump") != KEY_SPACE \
			or remap.bound_key("move_left") != KEY_A \
			or remap.bound_key("move_right") != KEY_D:
		_fail("defaults wrong after reset")
		return

	# Remap jump Space -> W; InputMap must carry exactly W.
	if remap.remap("jump", KEY_W) != OK:
		_fail("remap jump->W refused")
		return
	if remap.bound_key("jump") != KEY_W:
		_fail("jump not bound to W after remap")
		return
	if InputMap.action_get_events("jump").size() != 1:
		_fail("jump does not have exactly one event")
		return

	# Conflict: D is move_right's; stealing it must refuse
	# and leave both bindings unchanged.
	if remap.remap("jump", KEY_D) != ERR_ALREADY_EXISTS:
		_fail("conflicting remap not refused")
		return
	if remap.bound_key("jump") != KEY_W \
			or remap.bound_key("move_right") != KEY_D:
		_fail("conflict refusal changed bindings")
		return

	# Escape / unknown action / KEY_NONE are refused.
	if remap.remap("jump", KEY_ESCAPE) != ERR_INVALID_PARAMETER:
		_fail("Escape binding not refused")
		return
	if remap.remap("nope", KEY_Q) != ERR_INVALID_PARAMETER:
		_fail("unknown action not refused")
		return
	if remap.remap("jump", KEY_NONE) != ERR_INVALID_PARAMETER:
		_fail("KEY_NONE not refused")
		return

	# Persistence: scramble live map, reload from cfg, the
	# saved W binding must come back.
	remap._apply("jump", KEY_SPACE)
	if remap.load_bindings() != OK:
		_fail("load_bindings failed")
		return
	if remap.bound_key("jump") != KEY_W:
		_fail("saved binding not restored by load")
		return

	# Corrupt cfg (duplicate codes) -> ERR_INVALID_DATA and
	# live bindings unchanged.
	var cfg := ConfigFile.new()
	cfg.set_value("input", "jump", KEY_A)  # duplicates move_left
	cfg.save("user://remap.cfg")
	if remap.load_bindings() != ERR_INVALID_DATA:
		_fail("duplicate-code cfg not rejected")
		return
	if remap.bound_key("jump") != KEY_W:
		_fail("invalid cfg changed live bindings")
		return

	# Leave the copy clean: defaults restored and saved.
	if remap.reset_defaults() != OK:
		_fail("final reset failed")
		return
	print("SAMPLE_REMAP_PASS")
	quit(0)
