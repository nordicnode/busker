extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on this VM).
## Run against a copy: godot --headless --path /tmp/sample-settings \
##   --script res://tests/engine_test.gd
## Expect SAMPLE_SETTINGS_PASS, exit 0. Note: apply_settings() is
## deliberately not exercised headless (window mode); save/load only.
## PROTOTYPE — NOT SHIPPED.


func _init() -> void:
	var settings: Node = load("res://settings.gd").new()
	root.add_child(settings)
	var failures: Array[String] = []

	settings.delete_settings()
	if settings.load_settings() != OK:
		failures.append("missing file should load defaults OK")
	if settings.volume_db != 0.0 or settings.muted or settings.fullscreen:
		failures.append("defaults wrong")

	settings.volume_db = -12.5
	settings.muted = true
	settings.fullscreen = true
	if settings.save_settings() != OK:
		failures.append("save failed")
	settings.volume_db = 0.0
	settings.muted = false
	settings.fullscreen = false
	if settings.load_settings() != OK:
		failures.append("reload failed")
	if settings.volume_db != -12.5 or not settings.muted or not settings.fullscreen:
		failures.append("round-trip mismatch")

	var cfg := ConfigFile.new()
	cfg.set_value("audio", "volume_db", "loud")
	cfg.save(settings.SETTINGS_PATH)
	if settings.load_settings() != ERR_INVALID_DATA:
		failures.append("wrong-type volume should be ERR_INVALID_DATA")
	if settings.volume_db != -12.5:
		failures.append("state must be unchanged after invalid load")

	settings.delete_settings()
	if failures.is_empty():
		print("SAMPLE_SETTINGS_PASS")
		quit(0)
	else:
		for f in failures:
			printerr("FAIL: ", f)
		print("SAMPLE_SETTINGS_FAIL")
		quit(1)
