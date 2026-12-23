extends RefCounted
## Minimal slot/stack inventory. PROTOTYPE — NOT SHIPPED.
## add_item returns how many were actually added (0..amount);
## remove_item is atomic: insufficient stock changes nothing.

signal changed

const MAX_SLOTS := 8
const STACK_LIMITS := {"potion": 99, "key": 1, "coin": 999}

var _slots: Array[Dictionary] = []


func is_known(item_id: String) -> bool:
	return STACK_LIMITS.has(item_id)


func add_item(item_id: String, amount: int = 1) -> int:
	if not is_known(item_id) or amount <= 0:
		return 0
	var limit: int = STACK_LIMITS[item_id]
	var remaining := amount
	# Top up existing stacks first.
	for slot in _slots:
		if remaining == 0:
			break
		if slot["id"] == item_id and slot["count"] < limit:
			var moved: int = mini(limit - slot["count"], remaining)
			slot["count"] += moved
			remaining -= moved
	# Then open new slots while capacity remains.
	while remaining > 0 and _slots.size() < MAX_SLOTS:
		var moved: int = mini(limit, remaining)
		_slots.append({"id": item_id, "count": moved})
		remaining -= moved
	var added := amount - remaining
	if added > 0:
		changed.emit()
	return added


func remove_item(item_id: String, amount: int = 1) -> bool:
	if not is_known(item_id) or amount <= 0 or count(item_id) < amount:
		return false
	var remaining := amount
	var i := _slots.size() - 1
	while remaining > 0 and i >= 0:
		if _slots[i]["id"] == item_id:
			var moved: int = mini(_slots[i]["count"], remaining)
			_slots[i]["count"] -= moved
			remaining -= moved
			if _slots[i]["count"] == 0:
				_slots.remove_at(i)
		i -= 1
	changed.emit()
	return true


func count(item_id: String) -> int:
	var total := 0
	for slot in _slots:
		if slot["id"] == item_id:
			total += slot["count"]
	return total


func has(item_id: String, amount: int = 1) -> bool:
	return amount > 0 and count(item_id) >= amount


func slots() -> Array[Dictionary]:
	var copy: Array[Dictionary] = []
	for slot in _slots:
		copy.append(slot.duplicate())
	return copy


func clear() -> void:
	if not _slots.is_empty():
		_slots.clear()
		changed.emit()
