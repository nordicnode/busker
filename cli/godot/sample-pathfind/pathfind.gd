extends RefCounted
## Grid A* pathfinding. PROTOTYPE — NOT SHIPPED.
## Weighted grid: each cell has an integer terrain cost 1..99
## (default 1) or is blocked. Step cost is the destination
## cell's cost x10 orthogonal, x14 diagonal (integer octile
## scaling, so path costs are exact ints). Diagonals are off
## unless set_diagonal(true); a diagonal step is refused when
## either orthogonal neighbour is blocked (no corner cutting).
## Tie-break is deterministic: lowest f, then lowest h, then
## earliest insertion; neighbours expand E, S, W, N, then
## SE, SW, NW, NE. Same grid + endpoints = same path, always.
## find_path returns a Dictionary:
##   {ok: bool, path: Array[Vector2i], cost: int, reason: String}
## Refusals: ok=false, empty path, cost=-1, reason one of
## "out_of_bounds", "blocked_endpoint", "unreachable".
## start == goal is ok with path [start], cost 0. No
## persistence: the grid is caller-owned data.

signal grid_changed(cell: Vector2i)

const MAX_SIZE := 64
const MAX_COST := 99
const ORTHO := 10
const DIAG := 14
const DIRS: Array[Vector2i] = [Vector2i(1, 0), Vector2i(0, 1),
	Vector2i(-1, 0), Vector2i(0, -1)]
const DIAG_DIRS: Array[Vector2i] = [Vector2i(1, 1), Vector2i(-1, 1),
	Vector2i(-1, -1), Vector2i(1, -1)]

var width := 0
var height := 0
var allow_diagonal := false
var _costs: Array[int] = []
var _blocked: Array[bool] = []


## (Re)initialise an all-cost-1, unblocked grid. Sizes outside
## 1..64 are refused and leave any existing grid untouched.
func setup(new_width: int, new_height: int) -> Error:
	if new_width < 1 or new_width > MAX_SIZE \
			or new_height < 1 or new_height > MAX_SIZE:
		return ERR_INVALID_PARAMETER
	width = new_width
	height = new_height
	_costs.clear()
	_blocked.clear()
	for i in range(width * height):
		_costs.append(1)
		_blocked.append(false)
	return OK


func in_bounds(cell: Vector2i) -> bool:
	return cell.x >= 0 and cell.x < width \
		and cell.y >= 0 and cell.y < height


func _index(cell: Vector2i) -> int:
	return cell.y * width + cell.x


func cost_at(cell: Vector2i) -> int:
	if not in_bounds(cell):
		return -1
	return _costs[_index(cell)]


func is_blocked(cell: Vector2i) -> bool:
	if not in_bounds(cell):
		return true
	return _blocked[_index(cell)]


## Terrain cost 1..99. Out-of-bounds or out-of-range refused,
## grid unchanged. Setting a cost does not unblock the cell.
func set_cost(cell: Vector2i, cost: int) -> Error:
	if not in_bounds(cell) or cost < 1 or cost > MAX_COST:
		return ERR_INVALID_PARAMETER
	_costs[_index(cell)] = cost
	grid_changed.emit(cell)
	return OK


func set_blocked(cell: Vector2i, blocked: bool) -> Error:
	if not in_bounds(cell):
		return ERR_INVALID_PARAMETER
	_blocked[_index(cell)] = blocked
	grid_changed.emit(cell)
	return OK


func set_diagonal(enabled: bool) -> void:
	allow_diagonal = enabled


func _heuristic(a: Vector2i, b: Vector2i) -> int:
	var dx: int = absi(a.x - b.x)
	var dy: int = absi(a.y - b.y)
	if allow_diagonal:
		return DIAG * mini(dx, dy) + ORTHO * absi(dx - dy)
	return ORTHO * (dx + dy)


func _refusal(reason: String) -> Dictionary:
	return {"ok": false, "path": [], "cost": -1, "reason": reason}


func find_path(start: Vector2i, goal: Vector2i) -> Dictionary:
	if not in_bounds(start) or not in_bounds(goal):
		return _refusal("out_of_bounds")
	if _blocked[_index(start)] or _blocked[_index(goal)]:
		return _refusal("blocked_endpoint")
	if start == goal:
		return {"ok": true, "path": [start], "cost": 0, "reason": ""}
	# Open list entries: [f, h, seq, cell]; linear min-scan is
	# fine at <=64x64 and keeps tie-breaking obvious.
	var open_list: Array = []
	var g_score: Dictionary = {start: 0}
	var came_from: Dictionary = {}
	var closed: Dictionary = {}
	var seq := 0
	var start_h: int = _heuristic(start, goal)
	open_list.append([start_h, start_h, seq, start])
	seq += 1
	while not open_list.is_empty():
		var best := 0
		for i in range(1, open_list.size()):
			var cand: Array = open_list[i]
			var cur_best: Array = open_list[best]
			if int(cand[0]) < int(cur_best[0]) \
					or (int(cand[0]) == int(cur_best[0]) \
					and int(cand[1]) < int(cur_best[1])) \
					or (int(cand[0]) == int(cur_best[0]) \
					and int(cand[1]) == int(cur_best[1]) \
					and int(cand[2]) < int(cur_best[2])):
				best = i
		var entry: Array = open_list[best]
		open_list.remove_at(best)
		var current: Vector2i = entry[3]
		if closed.has(current):
			continue
		if current == goal:
			var path: Array[Vector2i] = [current]
			var step: Vector2i = current
			while came_from.has(step):
				step = came_from[step]
				path.append(step)
			path.reverse()
			return {"ok": true, "path": path,
				"cost": int(g_score[goal]), "reason": ""}
		closed[current] = true
		var neighbours: Array = []
		for dir in DIRS:
			neighbours.append([current + dir, ORTHO])
		if allow_diagonal:
			for dir in DIAG_DIRS:
				var side_a := Vector2i(current.x + dir.x, current.y)
				var side_b := Vector2i(current.x, current.y + dir.y)
				if in_bounds(side_a) and in_bounds(side_b) \
						and not _blocked[_index(side_a)] \
						and not _blocked[_index(side_b)]:
					neighbours.append([current + dir, DIAG])
		for pair in neighbours:
			var next: Vector2i = pair[0]
			if not in_bounds(next) or _blocked[_index(next)] \
					or closed.has(next):
				continue
			var new_g: int = int(g_score[current]) \
				+ int(pair[1]) * _costs[_index(next)]
			if not g_score.has(next) or new_g < int(g_score[next]):
				g_score[next] = new_g
				came_from[next] = current
				var h: int = _heuristic(next, goal)
				open_list.append([new_g + h, h, seq, next])
				seq += 1
	return _refusal("unreachable")
