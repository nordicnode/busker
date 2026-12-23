extends Node2D
## Boss demo — PROTOTYPE, NOT SHIPPED.
## Arrows (plus A/W/S) move, Space (attack_boss) hits
## for 40 when in range, D dodges (0.4 s invulnerable),
## H heals 30 (3 charges), R restarts the fight. The
## boss telegraphs each attack (name + shrinking bar);
## when it lands you take its damage unless dodging.
## Records persist to user://boss.cfg.

const Boss := preload("res://boss.gd")
const SAVE_PATH := "user://boss.cfg"
const BOSS_POS := Vector2(800, 320)
const BOSS_SIZE := Vector2(190, 230)
const PLAYER_SPEED := 280.0
const ATTACK_RANGE := 300.0
const ATTACK_DAMAGE := 40
const ATTACK_COOLDOWN := 0.35
const DODGE_SECONDS := 0.4
const DODGE_COOLDOWN := 1.0

var boss := Boss.new()
var player_pos := Vector2(220, 430)
var player_hp := 100
var heals := 3
var message := "The boss stirs..."
var _attack_left := 0.0
var _dodge_left := 0.0
var _dodge_cooldown := 0.0
var _player_dead := false

@onready var message_label: Label = $Message
@onready var status_label: Label = $Status


func _ready() -> void:
    boss.load_records(SAVE_PATH)
    boss.attack_telegraphed.connect(
        func(attack_name: String, seconds: float,
                damage: int) -> void:
            message = "Boss telegraphs %s (%d dmg) — dodge!" \
                % [attack_name, damage])
    boss.attack_landed.connect(_on_attack_landed)
    boss.phase_changed.connect(func(phase: int) -> void:
        message = "Phase %d! The boss roars." % phase)
    boss.staggered.connect(func() -> void:
        message = "Staggered! Double damage — hit it!")
    boss.enraged.connect(func() -> void:
        message = "ENRAGED! Faster, harder attacks!")
    boss.defeated.connect(func(clear_time: float) -> void:
        message = "Boss defeated in %.1f s!" % clear_time
        boss.save_records(SAVE_PATH))
    _start()


func _start() -> void:
    boss.reset()
    player_pos = Vector2(220, 430)
    player_hp = 100
    heals = 3
    _player_dead = false
    _attack_left = 0.0
    _dodge_left = 0.0
    _dodge_cooldown = 0.0
    boss.start_fight()
    boss.save_records(SAVE_PATH)
    message = "The boss stirs..."


func _on_attack_landed(attack_name: String,
        damage: int) -> void:
    if _player_dead:
        return
    if _dodge_left > 0.0:
        message = "Dodged the %s!" % attack_name
        return
    player_hp -= damage
    if player_hp <= 0:
        player_hp = 0
        _player_dead = true
        message = "You died to %s. Press R to retry." \
            % attack_name
    else:
        message = "%s hits you for %d!" \
            % [attack_name, damage]


func _process(delta: float) -> void:
    if not _player_dead:
        boss.advance(delta)
        var move := Vector2(
            Input.get_axis("ui_left", "ui_right"),
            Input.get_axis("ui_up", "ui_down"))
        if Input.is_key_pressed(KEY_A):
            move.x -= 1.0
        if Input.is_key_pressed(KEY_W):
            move.y -= 1.0
        if Input.is_key_pressed(KEY_S):
            move.y += 1.0
        # D is dodge, so no KEY_D movement here.
        if move.length() > 1.0:
            move = move.normalized()
        player_pos += move * PLAYER_SPEED * delta
        player_pos.x = clampf(player_pos.x, 40.0, 1112.0)
        player_pos.y = clampf(player_pos.y, 130.0, 570.0)
    _attack_left = maxf(0.0, _attack_left - delta)
    _dodge_left = maxf(0.0, _dodge_left - delta)
    _dodge_cooldown = maxf(0.0, _dodge_cooldown - delta)
    _refresh()
    queue_redraw()


func _unhandled_input(event: InputEvent) -> void:
    if event.is_action_pressed("attack_boss"):
        if _player_dead or _attack_left > 0.0:
            return
        _attack_left = ATTACK_COOLDOWN
        if player_pos.distance_to(BOSS_POS) \
                > ATTACK_RANGE:
            message = "Too far away to hit the boss."
            return
        var r: Dictionary = boss.take_damage(ATTACK_DAMAGE)
        if bool(r["ok"]):
            message = "Hit for %d! Boss HP %d." \
                % [int(r["applied"]), int(r["hp"])]
        else:
            message = "The boss is invulnerable right now."
        return
    if not (event is InputEventKey) or not event.pressed \
            or event.echo:
        return
    match event.physical_keycode:
        KEY_D:
            if not _player_dead and _dodge_cooldown <= 0.0:
                _dodge_left = DODGE_SECONDS
                _dodge_cooldown = DODGE_COOLDOWN
        KEY_H:
            if not _player_dead and heals > 0 \
                    and player_hp < 100:
                heals -= 1
                player_hp = mini(100, player_hp + 30)
                message = "Healed to %d (%d left)." \
                    % [player_hp, heals]
        KEY_R:
            _start()


func _refresh() -> void:
    message_label.text = message
    var best := "none"
    if boss.best_time() >= 0.0:
        best = "%.1f s" % boss.best_time()
    status_label.text = \
        "Boss %d/%d HP phase %d %s%s | you %d HP heals %d" \
        + " | %.0f s, enrage in %.0f s" \
        + " | attempts %d victories %d best %s" \
        + " | Space hit, D dodge, H heal, R restart"
    status_label.text = status_label.text % [
        boss.hp(), boss.max_hp(), boss.phase(),
        boss.state(),
        " ENRAGED" if boss.is_enraged() else "",
        player_hp, heals, boss.fight_time(),
        boss.time_to_enrage(), boss.attempts(),
        boss.victories(), best]


func _draw() -> void:
    # Arena floor.
    draw_rect(Rect2(32, 120, 1088, 460),
        Color(0.16, 0.18, 0.24))
    # Boss body, coloured by state/phase.
    var boss_color := Color(0.55, 0.25, 0.65)
    if boss.state() == "staggered":
        boss_color = Color(0.95, 0.8, 0.25)
    elif boss.phase() == 2:
        boss_color = Color(0.75, 0.3, 0.3)
    elif boss.phase() == 3:
        boss_color = Color(0.9, 0.2, 0.2)
    if boss.state() == "defeated":
        boss_color = Color(0.35, 0.35, 0.4)
    var boss_rect := Rect2(
        BOSS_POS - BOSS_SIZE / 2.0, BOSS_SIZE)
    draw_rect(boss_rect, boss_color)
    # Telegraph flash + shrinking bar above the boss.
    if boss.attack_stage() == "telegraph":
        draw_rect(boss_rect, Color(1, 1, 1, 0.35), false, 4.0)
        var spec: Array = Boss.ATTACKS[boss.current_attack()]
        var total := float(spec[0])
        if boss.is_enraged():
            total *= Boss.ENRAGE_TIME_FACTOR
        var frac := clampf(boss.stage_left() / total,
            0.0, 1.0)
        draw_rect(Rect2(BOSS_POS.x - 95, BOSS_POS.y - 150,
            190, 12), Color(0.25, 0.25, 0.3))
        draw_rect(Rect2(BOSS_POS.x - 95, BOSS_POS.y - 150,
            190 * frac, 12), Color(1.0, 0.75, 0.2))
    # Boss HP bar with phase pips at 660 / 330.
    draw_rect(Rect2(276, 108, 600, 16),
        Color(0.25, 0.25, 0.3))
    draw_rect(Rect2(276, 108,
        600 * boss.hp_fraction(), 16),
        Color(0.85, 0.25, 0.3))
    for pip_hp in [Boss.PHASE2_HP, Boss.PHASE3_HP]:
        var x := 276.0 + 600.0 * float(pip_hp) \
            / float(Boss.MAX_HP)
        draw_line(Vector2(x, 106), Vector2(x, 126),
            Color.WHITE, 2.0)
    # Stagger meter under the HP bar.
    draw_rect(Rect2(276, 128, 600, 8),
        Color(0.25, 0.25, 0.3))
    draw_rect(Rect2(276, 128, 600.0
        * float(boss.stagger_meter())
        / float(Boss.STAGGER_THRESHOLD), 8),
        Color(0.95, 0.8, 0.25))
    # Player.
    var player_color := Color(0.3, 0.75, 0.95)
    if _dodge_left > 0.0:
        player_color = Color(0.7, 0.95, 1.0)
    if _player_dead:
        player_color = Color(0.4, 0.4, 0.45)
    draw_rect(Rect2(player_pos - Vector2(18, 24),
        Vector2(36, 48)), player_color)
    draw_rect(Rect2(player_pos.x - 24, player_pos.y - 40,
        48, 7), Color(0.25, 0.25, 0.3))
    draw_rect(Rect2(player_pos.x - 24, player_pos.y - 40,
        48.0 * float(player_hp) / 100.0, 7),
        Color(0.35, 0.9, 0.45))
