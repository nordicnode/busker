extends Node2D
## Moving square proving pause freezes gameplay. Default process
## mode (pausable): _process stops while get_tree().paused.
## PROTOTYPE — NOT SHIPPED.

var speed := 200.0
var direction := 1.0
var elapsed := 0.0


func _process(delta: float) -> void:
	elapsed += delta
	var mover: Polygon2D = $Mover
	mover.position.x += speed * direction * delta
	if mover.position.x > 1000.0:
		direction = -1.0
	elif mover.position.x < 100.0:
		direction = 1.0
	$Status.text = "elapsed %.2f  (Esc/P pauses)" % elapsed
