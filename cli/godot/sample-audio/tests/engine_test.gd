extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on this VM).
## Run against a copy: godot --headless --path /tmp/sample-audio \
##   --script res://tests/engine_test.gd
## Expect SAMPLE_AUDIO_PASS, exit 0. AudioServer bus layout works
## under the dummy headless driver; actual audibility is not tested.
## PROTOTYPE — NOT SHIPPED.


func _init() -> void:
	var audio: Node = load("res://audio.gd").new()
	root.add_child(audio)
	var failures: Array[String] = []

	audio.ensure_buses()
	var count_after_first := AudioServer.bus_count
	audio.ensure_buses()
	if AudioServer.bus_count != count_after_first:
		failures.append("ensure_buses must be idempotent")
	for bus_name in ["Music", "SFX"]:
		var idx := AudioServer.get_bus_index(bus_name)
		if idx == -1:
			failures.append(bus_name + " bus missing")
		elif AudioServer.get_bus_send(idx) != &"Master":
			failures.append(bus_name + " must send to Master")

	if audio.set_bus_volume_db("Music", -12.0) != OK:
		failures.append("set Music volume failed")
	if audio.get_bus_volume_db("Music") != -12.0:
		failures.append("Music volume round-trip mismatch")
	audio.set_bus_volume_db("Music", 30.0)
	if audio.get_bus_volume_db("Music") != 0.0:
		failures.append("volume must clamp to 0 dB")
	audio.set_bus_volume_db("SFX", -999.0)
	if audio.get_bus_volume_db("SFX") != -60.0:
		failures.append("volume must clamp to -60 dB")

	if audio.set_bus_muted("SFX", true) != OK or not audio.is_bus_muted("SFX"):
		failures.append("SFX mute failed")
	audio.set_bus_muted("SFX", false)

	if audio.set_bus_volume_db("Nope", -6.0) != ERR_INVALID_PARAMETER:
		failures.append("unknown bus must be ERR_INVALID_PARAMETER")
	if audio.set_bus_muted("Nope", true) != ERR_INVALID_PARAMETER:
		failures.append("unknown bus mute must be ERR_INVALID_PARAMETER")
	if audio.bus_index("Master") != 0:
		failures.append("Master must be index 0")

	var tone: AudioStreamWAV = audio.make_tone(440.0, 0.1)
	if tone.data.size() != int(22050 * 0.1) * 2:
		failures.append("tone data size wrong")

	if failures.is_empty():
		print("SAMPLE_AUDIO_PASS")
		quit(0)
	else:
		for f in failures:
			printerr("FAIL: ", f)
		print("SAMPLE_AUDIO_FAIL")
		quit(1)
