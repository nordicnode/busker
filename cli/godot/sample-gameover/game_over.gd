extends CanvasLayer
## Game-over overlay: final score, persisted best score, Retry/Quit.
## PROTOTYPE — NOT SHIPPED.
##
## show_game_over(score) pauses the tree; this layer runs with
## process_mode ALWAYS (set in the scene) so its buttons still work
## while the game behind it is frozen. Retry unpauses before the
## scene change, or the fresh scene would start paused. Best score
## lives in user://best_score.cfg (ConfigFile, scores/best int);
## a corrupt or wrong-typed value is ERR_INVALID_DATA and the best
## falls back to 0 without overwriting the file. Showing twice is
## refused: the first final score stands.

signal retry_requested
signal quit_requested

const GAME_SCENE := "res://game.tscn"
const BEST_PATH := "user://best_score.cfg"

var shown: bool = false
var final_score: int = 0
var best_score: int = 0
var is_new_best: bool = false
## Overridable so tests can point at a missing scene without
## editing the shipped constant.
var retry_scene_path: String = GAME_SCENE

@onready var _score_label: Label = $Panel/VBox/Score
@onready var _best_label: Label = $Panel/VBox/Best
@onready var _retry_button: Button = $Panel/VBox/Retry
@onready var _quit_button: Button = $Panel/VBox/Quit


func _ready() -> void:
	visible = false
	_retry_button.pressed.connect(retry)
	_quit_button.pressed.connect(confirm_quit)
	load_best()


## Missing file is a fresh best of 0 (OK). Wrong type or negative
## is ERR_INVALID_DATA; best_score is left at 0, file untouched.
func load_best() -> Error:
	best_score = 0
	if not FileAccess.file_exists(BEST_PATH):
		return OK
	var cfg := ConfigFile.new()
	var err := cfg.load(BEST_PATH)
	if err != OK:
		return err
	var value: Variant = cfg.get_value("scores", "best", 0)
	if typeof(value) != TYPE_INT or int(value) < 0:
		return ERR_INVALID_DATA
	best_score = int(value)
	return OK


func _save_best() -> Error:
	var cfg := ConfigFile.new()
	cfg.set_value("scores", "best", best_score)
	return cfg.save(BEST_PATH)


## Negative score is refused and changes nothing. A second call
## while already shown is ERR_ALREADY_IN_USE: first score stands,
## best is not re-saved.
func show_game_over(score: int) -> Error:
	if score < 0:
		return ERR_INVALID_PARAMETER
	if shown:
		return ERR_ALREADY_IN_USE
	shown = true
	final_score = score
	is_new_best = score > best_score
	if is_new_best:
		best_score = score
		_save_best()
	_score_label.text = "Score: %d" % final_score
	_best_label.text = "New best!" if is_new_best \
			else "Best: %d" % best_score
	visible = true
	get_tree().paused = true
	_retry_button.grab_focus()
	return OK


## Missing retry scene is refused and the overlay stays up, tree
## still paused, so the player is not dropped into a frozen void.
func retry() -> Error:
	if not shown:
		return ERR_UNAVAILABLE
	if not ResourceLoader.exists(retry_scene_path):
		_best_label.text = "Retry scene missing: " + retry_scene_path
		return ERR_FILE_NOT_FOUND
	retry_requested.emit()
	get_tree().paused = false
	return get_tree().change_scene_to_file(retry_scene_path)


func confirm_quit() -> void:
	quit_requested.emit()
	get_tree().quit()
