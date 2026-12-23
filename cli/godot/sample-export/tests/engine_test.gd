extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on this VM).
## Run against a copy: godot --headless --path /tmp/sample-export \
##   --script res://tests/engine_test.gd
## Expect SAMPLE_EXPORT_PASS, exit 0. Parses/validates presets only;
## no export is run and no templates are downloaded.
## PROTOTYPE — NOT SHIPPED.

const ExportPresets := preload("res://export_presets.gd")


func _init() -> void:
	var failures: Array[String] = []
	var result := ExportPresets.load_presets()
	if result["error"] != OK:
		failures.append("presets file should load OK")
	if result["presets"].size() != 3:
		failures.append("expected 3 presets")
	if not result["problems"].is_empty():
		failures.append("shipped presets should validate clean: "
			+ str(result["problems"]))
	var names: Array = []
	for preset in result["presets"]:
		names.append(preset["name"])
	if names != ["Linux", "Windows Desktop", "Web"]:
		failures.append("preset names/order wrong: " + str(names))

	var bad := [
		{"name": "Linux", "platform": "Linux", "runnable": true,
			"export_path": "build/linux/game.exe"},
		{"name": "Linux", "platform": "Plan9", "runnable": "yes",
			"export_path": "../escape.x86_64"},
	]
	var problems := ExportPresets.validate_presets(bad)
	if problems.size() < 5:
		failures.append("bad presets should report >=5 problems, got "
			+ str(problems))
	if ExportPresets.validate_presets([]).is_empty():
		failures.append("empty preset list should be a problem")

	if failures.is_empty():
		print("SAMPLE_EXPORT_PASS")
		quit(0)
	else:
		for f in failures:
			printerr("FAIL: ", f)
		print("SAMPLE_EXPORT_FAIL")
		quit(1)
