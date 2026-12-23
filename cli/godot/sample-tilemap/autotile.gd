extends TileMapLayer
## Code-driven 4-bit autotile layer. PROTOTYPE — NOT SHIPPED.
##
## The grid model is the source of truth; the TileMapLayer is
## only its rendering. Each filled cell picks one of 16 atlas
## tiles from a neighbour mask (N=1, E=2, S=4, W=8), so edges
## and corners resolve themselves as you paint — the same
## idea as a TileSet terrain, spelled out in code so the
## rules are testable without editor-authored peering bits.
## The atlas itself is generated at runtime (no binary
## assets): exposed sides get a pale rim, joined sides don't.
## No collision layer: this is painting/visual autotile only.

signal cell_changed(cell: Vector2i, filled: bool)

const TILE_SIZE := 32
const GRID_WIDTH := 36
const GRID_HEIGHT := 18
const BIT_NORTH := 1
const BIT_EAST := 2
const BIT_SOUTH := 4
const BIT_WEST := 8

var _cells: Dictionary = {}  # Vector2i -> true
var _source_id := -1


func _ready() -> void:
	tile_set = _build_tile_set()


func in_bounds(cell: Vector2i) -> bool:
	return cell.x >= 0 and cell.x < GRID_WIDTH \
		and cell.y >= 0 and cell.y < GRID_HEIGHT


func is_filled(cell: Vector2i) -> bool:
	return _cells.has(cell)


func filled_count() -> int:
	return _cells.size()


## Neighbour mask for a cell, filled or not. Out-of-bounds
## neighbours count as empty, so border cells get rims.
func mask_for(cell: Vector2i) -> int:
	var mask: int = 0
	if is_filled(cell + Vector2i.UP):
		mask |= BIT_NORTH
	if is_filled(cell + Vector2i.RIGHT):
		mask |= BIT_EAST
	if is_filled(cell + Vector2i.DOWN):
		mask |= BIT_SOUTH
	if is_filled(cell + Vector2i.LEFT):
		mask |= BIT_WEST
	return mask


static func atlas_coords_for_mask(mask: int) -> Vector2i:
	return Vector2i(mask % 4, mask >> 2)


func paint_at(cell: Vector2i) -> Error:
	if not in_bounds(cell):
		return ERR_INVALID_PARAMETER
	if is_filled(cell):
		return OK  # Repainting is a no-op, no signal.
	_cells[cell] = true
	_refresh_around(cell)
	cell_changed.emit(cell, true)
	return OK


func erase_at(cell: Vector2i) -> Error:
	if not in_bounds(cell):
		return ERR_INVALID_PARAMETER
	if not is_filled(cell):
		return OK  # Erasing empty is a no-op, no signal.
	_cells.erase(cell)
	_refresh_around(cell)
	cell_changed.emit(cell, false)
	return OK


func clear_all() -> void:
	if _cells.is_empty():
		return
	_cells.clear()
	clear()
	cell_changed.emit(Vector2i(-1, -1), false)


## Replace the grid from text rows ("#" filled, "." empty).
## Validated whole before anything changes: ragged rows,
## unknown characters or a pattern larger than the grid
## return ERR_INVALID_DATA and leave the grid untouched.
func load_pattern(rows: Array) -> Error:
	if rows.is_empty() or rows.size() > GRID_HEIGHT:
		return ERR_INVALID_DATA
	var width: int = -1
	var next: Dictionary = {}
	for y in rows.size():
		var row: String = String(rows[y])
		if width == -1:
			width = row.length()
			if width == 0 or width > GRID_WIDTH:
				return ERR_INVALID_DATA
		elif row.length() != width:
			return ERR_INVALID_DATA
		for x in row.length():
			match row[x]:
				"#":
					next[Vector2i(x, y)] = true
				".":
					pass
				_:
					return ERR_INVALID_DATA
	_cells = next
	clear()
	for cell in _cells:
		var cell_pos: Vector2i = cell
		_refresh_cell(cell_pos)
	cell_changed.emit(Vector2i(-1, -1), true)
	return OK


func _refresh_around(cell: Vector2i) -> void:
	_refresh_cell(cell)
	_refresh_cell(cell + Vector2i.UP)
	_refresh_cell(cell + Vector2i.RIGHT)
	_refresh_cell(cell + Vector2i.DOWN)
	_refresh_cell(cell + Vector2i.LEFT)


func _refresh_cell(cell: Vector2i) -> void:
	if not in_bounds(cell):
		return
	if is_filled(cell):
		set_cell(cell, _source_id,
			atlas_coords_for_mask(mask_for(cell)))
	else:
		erase_cell(cell)


func _build_tile_set() -> TileSet:
	var atlas: Image = Image.create(TILE_SIZE * 4, TILE_SIZE * 4,
		false, Image.FORMAT_RGBA8)
	for mask in 16:
		_draw_tile(atlas, mask)
	var source: TileSetAtlasSource = TileSetAtlasSource.new()
	source.texture = ImageTexture.create_from_image(atlas)
	source.texture_region_size = Vector2i(TILE_SIZE, TILE_SIZE)
	for mask in 16:
		source.create_tile(atlas_coords_for_mask(mask))
	var built: TileSet = TileSet.new()
	built.tile_size = Vector2i(TILE_SIZE, TILE_SIZE)
	_source_id = built.add_source(source)
	return built


func _draw_tile(atlas: Image, mask: int) -> void:
	var origin: Vector2i = atlas_coords_for_mask(mask) * TILE_SIZE
	var body: Color = Color(0.32, 0.55, 0.38, 1.0)
	var rim: Color = Color(0.85, 0.92, 0.75, 1.0)
	atlas.fill_rect(Rect2i(origin,
		Vector2i(TILE_SIZE, TILE_SIZE)), body)
	# Pale rim on every exposed side (no neighbour that way).
	var rim_px := 5
	if not mask & BIT_NORTH:
		atlas.fill_rect(Rect2i(origin,
			Vector2i(TILE_SIZE, rim_px)), rim)
	if not mask & BIT_SOUTH:
		atlas.fill_rect(Rect2i(
			origin + Vector2i(0, TILE_SIZE - rim_px),
			Vector2i(TILE_SIZE, rim_px)), rim)
	if not mask & BIT_WEST:
		atlas.fill_rect(Rect2i(origin,
			Vector2i(rim_px, TILE_SIZE)), rim)
	if not mask & BIT_EAST:
		atlas.fill_rect(Rect2i(
			origin + Vector2i(TILE_SIZE - rim_px, 0),
			Vector2i(rim_px, TILE_SIZE)), rim)
