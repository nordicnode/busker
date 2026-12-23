extends RefCounted
## Health/damage component. PROTOTYPE — NOT SHIPPED.
## No autoload; attach one instance per entity.
## Invariants: 0 <= current <= max_health; dead is current == 0.
## Signals fire only on real change; died fires once per death.

signal health_changed(current: int, max_health: int)
signal died
signal revived

var max_health: int
var current: int
var invulnerable: bool = false


func _init(p_max_health: int = 100) -> void:
	max_health = maxi(1, p_max_health)
	current = max_health


func is_dead() -> bool:
	return current == 0


func fraction() -> float:
	return float(current) / float(max_health)


## Returns actual damage dealt (after clamp / invulnerability).
func take_damage(amount: int) -> int:
	if amount <= 0 or invulnerable or is_dead():
		return 0
	var dealt := mini(amount, current)
	current -= dealt
	health_changed.emit(current, max_health)
	if is_dead():
		died.emit()
	return dealt


## Returns actual amount healed. Does not revive the dead;
## use revive() explicitly so death stays a real state.
func heal(amount: int) -> int:
	if amount <= 0 or is_dead():
		return 0
	var healed := mini(amount, max_health - current)
	if healed == 0:
		return 0
	current += healed
	health_changed.emit(current, max_health)
	return healed


## Bring back from dead at the given health (clamped 1..max).
## No-op returning false when alive.
func revive(to_health: int = 1) -> bool:
	if not is_dead():
		return false
	current = clampi(to_health, 1, max_health)
	health_changed.emit(current, max_health)
	revived.emit()
	return true


## Resize max; current clamps down, never grows for free.
func set_max_health(new_max: int) -> void:
	new_max = maxi(1, new_max)
	if new_max == max_health:
		return
	max_health = new_max
	if current > max_health:
		current = max_health
	health_changed.emit(current, max_health)
