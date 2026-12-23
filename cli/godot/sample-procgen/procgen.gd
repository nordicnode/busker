extends RefCounted
## Procedural level logic — PROTOTYPE, NOT SHIPPED.
## Pure local logic: no autoload, no rendering, no
## tile map. The game owns one ProcGen, asks it to
## generate(seed, width, height, rooms), then paints
## the returned grid however it likes, so every rule
## below is testable headless.
##
## Determinism: generation uses its own 32-bit LCG
## (state = state * 1664525 + 1013904223, masked to
## 32 bits), never the engine RNG, so the same seed
## and parameters produce the identical level on
## every run and platform. rand_below uses modulo;
## the slight bias is accepted and documented.
##
## Layout: non-overlapping rooms (1-tile padding)
## are placed by rejection sampling, then each room
## centre is joined to the previous one with an
## L-shaped corridor, so every floor tile is
## reachable from spawn by construction. Spawn is
## the first room centre, exit the last. Pickups
## (one per placed room) and enemies (half as many)
## sit on distinct floor tiles, never on spawn or
## exit. Fewer rooms than requested may be placed
## on a crowded grid; the count actually placed is
## reported, never silently padded.
##
## Refusals (seed/width/height/rooms out of range)
## change and emit nothing; the previous level
## stays live. Only the generation parameters
## persist via ConfigFile, whole-file validated;
## the level itself is re-derived from them.

signal generated(seed_value: int)
signal state_changed

const MIN_WIDTH := 24
const MAX_WIDTH := 80
const MIN_HEIGHT := 18
const MAX_HEIGHT := 60
const MIN_ROOMS := 3
const MAX_ROOMS := 20
const MAX_SEED := 4294967295
const DEFAULT_SEED := 12345
const DEFAULT_WIDTH := 48
const DEFAULT_HEIGHT := 30
const DEFAULT_ROOMS := 8
const WALL := "#"
const FLOOR := "."

var _seed = DEFAULT_SEED
var _width = DEFAULT_WIDTH
var _height = DEFAULT_HEIGHT
var _room_target = DEFAULT_ROOMS
var _grid: Array[String] = []
var _rooms: Array = []  # dicts {x, y, w, h, cx, cy}
var _spawn = Vector2i.ZERO
var _exit = Vector2i.ZERO
var _pickups: Array[Vector2i] = []
var _enemies: Array[Vector2i] = []
var _rng_state = 0


func _init() -> void:
    generate(DEFAULT_SEED, DEFAULT_WIDTH,
        DEFAULT_HEIGHT, DEFAULT_ROOMS)


static func params_valid(seed_value: int, width: int,
        height: int, rooms: int) -> bool:
    return seed_value >= 0 and seed_value <= MAX_SEED \
        and width >= MIN_WIDTH and width <= MAX_WIDTH \
        and height >= MIN_HEIGHT and height <= MAX_HEIGHT \
        and rooms >= MIN_ROOMS and rooms <= MAX_ROOMS


func generate(seed_value: int, width: int, height: int,
        rooms: int) -> Dictionary:
    if not params_valid(seed_value, width, height, rooms):
        return {"ok": false, "error": ERR_INVALID_PARAMETER,
            "rooms_placed": _rooms.size(),
            "floor_count": floor_count()}
    _rng_state = seed_value
    var grid: Array[String] = []
    for y in height:
        grid.append(WALL.repeat(width))
    var placed: Array = []
    var attempts = rooms * 20
    while placed.size() < rooms and attempts > 0:
        attempts -= 1
        var w = 4 + _below(7)
        var h = 3 + _below(6)
        var x = 1 + _below(width - w - 1)
        var y = 1 + _below(height - h - 1)
        var overlaps = false
        for room in placed:
            if x < int(room["x"]) + int(room["w"]) + 1 \
                    and int(room["x"]) < x + w + 1 \
                    and y < int(room["y"]) \
                        + int(room["h"]) + 1 \
                    and int(room["y"]) < y + h + 1:
                overlaps = true
                break
        if overlaps:
            continue
        for ry in range(y, y + h):
            for rx in range(x, x + w):
                _carve(grid, rx, ry)
        placed.append({"x": x, "y": y, "w": w, "h": h,
            "cx": x + w / 2, "cy": y + h / 2})
    if placed.size() < 2:
        return {"ok": false, "error": ERR_INVALID_DATA,
            "rooms_placed": _rooms.size(),
            "floor_count": floor_count()}
    for i in range(1, placed.size()):
        var ax = int(placed[i - 1]["cx"])
        var ay = int(placed[i - 1]["cy"])
        var bx = int(placed[i]["cx"])
        var by = int(placed[i]["cy"])
        if _below(2) == 0:
            _carve_h(grid, ax, bx, ay)
            _carve_v(grid, ay, by, bx)
        else:
            _carve_v(grid, ay, by, ax)
            _carve_h(grid, ax, bx, by)
    var spawn = Vector2i(int(placed[0]["cx"]),
        int(placed[0]["cy"]))
    var exit_tile = Vector2i(
        int(placed[placed.size() - 1]["cx"]),
        int(placed[placed.size() - 1]["cy"]))
    var free_tiles: Array[Vector2i] = []
    for y in height:
        for x in width:
            if grid[y].substr(x, 1) == FLOOR \
                    and Vector2i(x, y) != spawn \
                    and Vector2i(x, y) != exit_tile:
                free_tiles.append(Vector2i(x, y))
    var pickups: Array[Vector2i] = []
    var enemies: Array[Vector2i] = []
    for i in placed.size():
        if free_tiles.is_empty():
            break
        pickups.append(free_tiles.pop_at(
            _below(free_tiles.size())))
    for i in placed.size() / 2:
        if free_tiles.is_empty():
            break
        enemies.append(free_tiles.pop_at(
            _below(free_tiles.size())))
    _seed = seed_value
    _width = width
    _height = height
    _room_target = rooms
    _grid = grid
    _rooms = placed
    _spawn = spawn
    _exit = exit_tile
    _pickups = pickups
    _enemies = enemies
    generated.emit(_seed)
    state_changed.emit()
    return {"ok": true, "error": OK,
        "rooms_placed": _rooms.size(),
        "floor_count": floor_count()}


func regenerate_next() -> Dictionary:
    return generate((_seed + 1) & MAX_SEED, _width,
        _height, _room_target)


func _next() -> int:
    _rng_state = (_rng_state * 1664525 + 1013904223) \
        & MAX_SEED
    return _rng_state


func _below(n: int) -> int:
    return _next() % n


func _carve(grid: Array[String], x: int, y: int) -> void:
    var row = grid[y]
    grid[y] = row.substr(0, x) + FLOOR + row.substr(x + 1)


func _carve_h(grid: Array[String], x1: int, x2: int,
        y: int) -> void:
    for x in range(mini(x1, x2), maxi(x1, x2) + 1):
        _carve(grid, x, y)


func _carve_v(grid: Array[String], y1: int, y2: int,
        x: int) -> void:
    for y in range(mini(y1, y2), maxi(y1, y2) + 1):
        _carve(grid, x, y)


func current_seed() -> int:
    return _seed


func width() -> int:
    return _width


func height() -> int:
    return _height


func room_target() -> int:
    return _room_target


func rooms() -> Array:
    return _rooms.duplicate(true)


func rooms_placed() -> int:
    return _rooms.size()


func spawn() -> Vector2i:
    return _spawn


func exit_tile() -> Vector2i:
    return _exit


func pickups() -> Array[Vector2i]:
    return _pickups.duplicate()


func enemies() -> Array[Vector2i]:
    return _enemies.duplicate()


func tile_at(x: int, y: int) -> String:
    if x < 0 or y < 0 or x >= _width or y >= _height:
        return WALL
    return _grid[y].substr(x, 1)


func is_floor(x: int, y: int) -> bool:
    return tile_at(x, y) == FLOOR


func floor_count() -> int:
    var count = 0
    for row in _grid:
        count += row.count(FLOOR)
    return count


func ascii_map() -> String:
    var rows: Array[String] = _grid.duplicate()
    for p in _pickups:
        _overlay(rows, p, "*")
    for e in _enemies:
        _overlay(rows, e, "e")
    _overlay(rows, _exit, "E")
    _overlay(rows, _spawn, "S")
    return "\n".join(rows)


func _overlay(rows: Array[String], at: Vector2i,
        mark: String) -> void:
    var row = rows[at.y]
    rows[at.y] = row.substr(0, at.x) + mark \
        + row.substr(at.x + 1)


func reachable(from_tile: Vector2i, to_tile: Vector2i) \
        -> bool:
    return _flood(from_tile).has(to_tile)


func all_floor_reachable() -> bool:
    return _flood(_spawn).size() == floor_count()


func _flood(from_tile: Vector2i) -> Dictionary:
    var seen = {}
    if not is_floor(from_tile.x, from_tile.y):
        return seen
    var queue: Array[Vector2i] = [from_tile]
    seen[from_tile] = true
    while not queue.is_empty():
        var at: Vector2i = queue.pop_back()
        for step in [Vector2i(1, 0), Vector2i(-1, 0),
                Vector2i(0, 1), Vector2i(0, -1)]:
            var next_tile = at + step
            if not seen.has(next_tile) \
                    and is_floor(next_tile.x, next_tile.y):
                seen[next_tile] = true
                queue.append(next_tile)
    return seen


func stats() -> Dictionary:
    return {"seed": _seed, "width": _width,
        "height": _height, "room_target": _room_target,
        "rooms_placed": _rooms.size(),
        "floor_count": floor_count(),
        "pickups": _pickups.size(),
        "enemies": _enemies.size()}


func save_settings(path: String) -> int:
    var cfg = ConfigFile.new()
    cfg.set_value("procgen", "seed", _seed)
    cfg.set_value("procgen", "width", _width)
    cfg.set_value("procgen", "height", _height)
    cfg.set_value("procgen", "rooms", _room_target)
    return cfg.save(path)


func load_settings(path: String) -> int:
    var cfg = ConfigFile.new()
    var err = cfg.load(path)
    if err != OK:
        return ERR_FILE_NOT_FOUND \
            if err == ERR_FILE_NOT_FOUND \
            else ERR_INVALID_DATA
    for section in cfg.get_sections():
        if section != "procgen":
            return ERR_INVALID_DATA
    for key in cfg.get_section_keys("procgen"):
        if key not in ["seed", "width", "height", "rooms"]:
            return ERR_INVALID_DATA
    var seed_value = cfg.get_value("procgen", "seed",
        DEFAULT_SEED)
    var width = cfg.get_value("procgen", "width",
        DEFAULT_WIDTH)
    var height = cfg.get_value("procgen", "height",
        DEFAULT_HEIGHT)
    var rooms = cfg.get_value("procgen", "rooms",
        DEFAULT_ROOMS)
    for value in [seed_value, width, height, rooms]:
        if typeof(value) != TYPE_INT:
            return ERR_INVALID_DATA
    if not params_valid(seed_value, width, height, rooms):
        return ERR_INVALID_DATA
    var result = generate(seed_value, width, height, rooms)
    return OK if bool(result["ok"]) else ERR_INVALID_DATA
