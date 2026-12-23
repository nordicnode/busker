extends Node
## Audio autoload: Music + SFX buses sending to Master, created at
## runtime so no binary bus-layout resource is needed.
## ensure_buses() is idempotent. Volume clamped -60..0 dB.
## Unknown bus -> ERR_INVALID_PARAMETER, nothing changed.
## PROTOTYPE — NOT SHIPPED.

const BUS_NAMES: Array[String] = ["Music", "SFX"]
const MIN_VOLUME_DB := -60.0
const MAX_VOLUME_DB := 0.0


func _ready() -> void:
	ensure_buses()


func ensure_buses() -> void:
	for bus_name in BUS_NAMES:
		if AudioServer.get_bus_index(bus_name) != -1:
			continue
		var idx := AudioServer.bus_count
		AudioServer.add_bus(idx)
		AudioServer.set_bus_name(idx, bus_name)
		AudioServer.set_bus_send(idx, "Master")


func bus_index(bus_name: String) -> int:
	if bus_name == "Master":
		return 0
	if bus_name not in BUS_NAMES:
		return -1
	ensure_buses()
	return AudioServer.get_bus_index(bus_name)


func set_bus_volume_db(bus_name: String, volume_db: float) -> Error:
	var idx := bus_index(bus_name)
	if idx == -1:
		return ERR_INVALID_PARAMETER
	if not is_finite(volume_db):
		return ERR_INVALID_PARAMETER
	AudioServer.set_bus_volume_db(idx, clampf(volume_db, MIN_VOLUME_DB, MAX_VOLUME_DB))
	return OK


func get_bus_volume_db(bus_name: String) -> float:
	var idx := bus_index(bus_name)
	if idx == -1:
		return MIN_VOLUME_DB
	return AudioServer.get_bus_volume_db(idx)


func set_bus_muted(bus_name: String, muted: bool) -> Error:
	var idx := bus_index(bus_name)
	if idx == -1:
		return ERR_INVALID_PARAMETER
	AudioServer.set_bus_mute(idx, muted)
	return OK


func is_bus_muted(bus_name: String) -> bool:
	var idx := bus_index(bus_name)
	if idx == -1:
		return false
	return AudioServer.is_bus_mute(idx)


## Generated sine tone so the template needs no binary audio assets.
func make_tone(frequency_hz: float, seconds: float) -> AudioStreamWAV:
	var rate := 22050
	var frames := int(rate * seconds)
	var data := PackedByteArray()
	data.resize(frames * 2)
	for i in frames:
		var t := float(i) / float(rate)
		var envelope := 1.0 - float(i) / float(frames)
		var sample := int(sin(TAU * frequency_hz * t) * envelope * 12000.0)
		data.encode_s16(i * 2, sample)
	var stream := AudioStreamWAV.new()
	stream.format = AudioStreamWAV.FORMAT_16_BITS
	stream.mix_rate = rate
	stream.stereo = false
	stream.data = data
	return stream
