extends Node2D
## 1 plays a Music-bus tone, 2 an SFX-bus tone. Q/A adjust Music
## volume, W/S adjust SFX volume, M mutes Music, N mutes SFX.
## Players are routed by their `bus` property in main.tscn.
## PROTOTYPE — NOT SHIPPED.

@onready var music_player: AudioStreamPlayer = $MusicPlayer
@onready var sfx_player: AudioStreamPlayer = $SfxPlayer
@onready var status: Label = $Status


func _ready() -> void:
	Audio.ensure_buses()
	# Re-assert routing after buses exist (scene set it before autoload ready).
	music_player.bus = &"Music"
	sfx_player.bus = &"SFX"
	music_player.stream = Audio.make_tone(220.0, 0.8)
	sfx_player.stream = Audio.make_tone(880.0, 0.25)
	_refresh()


func _unhandled_input(event: InputEvent) -> void:
	if not (event is InputEventKey and event.pressed and not event.echo):
		return
	var key := (event as InputEventKey).physical_keycode
	match key:
		KEY_1:
			music_player.play()
		KEY_2:
			sfx_player.play()
		KEY_Q:
			_adjust("Music", 3.0)
		KEY_A:
			_adjust("Music", -3.0)
		KEY_W:
			_adjust("SFX", 3.0)
		KEY_S:
			_adjust("SFX", -3.0)
		KEY_M:
			Audio.set_bus_muted("Music", not Audio.is_bus_muted("Music"))
		KEY_N:
			Audio.set_bus_muted("SFX", not Audio.is_bus_muted("SFX"))
		_:
			return
	_refresh()


func _adjust(bus_name: String, delta_db: float) -> void:
	Audio.set_bus_volume_db(bus_name, Audio.get_bus_volume_db(bus_name) + delta_db)


func _refresh() -> void:
	status.text = "Music %.0f dB%s - SFX %.0f dB%s" % [
		Audio.get_bus_volume_db("Music"),
		" (muted)" if Audio.is_bus_muted("Music") else "",
		Audio.get_bus_volume_db("SFX"),
		" (muted)" if Audio.is_bus_muted("SFX") else "",
	]
