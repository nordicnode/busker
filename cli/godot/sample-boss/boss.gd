extends RefCounted
## Boss fight state machine — PROTOTYPE, NOT SHIPPED.
## Pure local logic: no autoload, no rendering, no RNG.
## The game owns one Boss, calls advance(delta) from
## _process, feeds player hits to take_damage(), and
## reacts to signals: attack_telegraphed gives the
## player a fair dodge window before attack_landed
## reports the damage the game should apply (the boss
## never touches the player itself).
##
## States: "idle" -> "intro" -> "fighting" <->
## "staggered" -> "defeated". The boss is invulnerable
## during intro and during the 1 s roar on each phase
## change. Phases follow HP: phase 2 at <= 660,
## phase 3 at <= 330 of 1000. Each phase rotates a
## fixed attack pattern (deterministic, no RNG), and
## every attack is telegraph -> strike -> recover.
## Hits build a stagger meter while fighting; at 200
## the boss staggers for 3 s, takes double damage, and
## its current attack is cancelled and skipped. At
## 180 s of fight time the boss enrages once: attacks
## telegraphed afterwards deal 3/2 damage (floored)
## with half telegraph/recover time; an attack already
## telegraphed keeps the damage/duration it started
## with. Refusals change and emit nothing.

signal fight_started
signal phase_changed(phase: int)
signal attack_telegraphed(attack_name: String,
    telegraph_seconds: float, damage: int)
signal attack_landed(attack_name: String, damage: int)
signal staggered
signal stagger_ended
signal enraged
signal defeated(clear_time: float)
signal hp_changed(hp: int, max_hp: int)
signal state_changed

const MAX_HP := 1000
const PHASE2_HP := 660
const PHASE3_HP := 330
const INTRO_SECONDS := 2.0
const ROAR_SECONDS := 1.0
const STAGGER_THRESHOLD := 200
const STAGGER_SECONDS := 3.0
const STAGGER_DAMAGE_MULTIPLIER := 2
const ENRAGE_SECONDS := 180.0
const ENRAGE_TIME_FACTOR := 0.5
# name -> [telegraph, recover, damage]
const ATTACKS := {
    "slash": [0.75, 1.25, 12],
    "slam": [1.5, 2.0, 30],
    "barrage": [1.0, 1.5, 18],
}
const PATTERNS := {
    1: ["slash", "slash", "slam"],
    2: ["slash", "slam", "slash", "barrage"],
    3: ["slam", "barrage", "slash", "barrage"],
}

var _state := "idle"
var _hp := MAX_HP
var _phase := 1
var _attack_index := 0
var _stage := "none"  # none / telegraph / recover
var _stage_left := 0.0
var _current_attack := ""
var _current_damage := 0
var _intro_left := 0.0
var _roar_left := 0.0
var _stagger_left := 0.0
var _stagger_meter := 0
var _fight_time := 0.0
var _enraged := false
# Records persist; the fight itself never does.
var _attempts := 0
var _victories := 0
var _best_time := -1.0  # -1 = no clear yet


func state() -> String:
    return _state


func hp() -> int:
    return _hp


func max_hp() -> int:
    return MAX_HP


func hp_fraction() -> float:
    return float(_hp) / float(MAX_HP)


func phase() -> int:
    return _phase


func current_attack() -> String:
    return _current_attack


func attack_stage() -> String:
    return _stage


func stage_left() -> float:
    return _stage_left


func stagger_meter() -> int:
    return _stagger_meter


func fight_time() -> float:
    return _fight_time


func is_enraged() -> bool:
    return _enraged


func is_invulnerable() -> bool:
    return _state == "intro" or _roar_left > 0.0 \
        or _state == "idle" or _state == "defeated"


func time_to_enrage() -> float:
    return maxf(0.0, ENRAGE_SECONDS - _fight_time)


func attempts() -> int:
    return _attempts


func victories() -> int:
    return _victories


func best_time() -> float:
    return _best_time


func stats() -> Dictionary:
    return {"state": _state, "hp": _hp, "phase": _phase,
        "attack": _current_attack, "stage": _stage,
        "stagger_meter": _stagger_meter,
        "fight_time": _fight_time, "enraged": _enraged,
        "attempts": _attempts, "victories": _victories,
        "best_time": _best_time}


## Begin a fight from idle/defeated. Counts an attempt.
func start_fight() -> int:
    if _state == "intro" or _state == "fighting" \
            or _state == "staggered":
        return ERR_UNAVAILABLE
    _attempts += 1
    _hp = MAX_HP
    _phase = 1
    _attack_index = 0
    _stage = "none"
    _stage_left = 0.0
    _current_attack = ""
    _current_damage = 0
    _roar_left = 0.0
    _stagger_left = 0.0
    _stagger_meter = 0
    _fight_time = 0.0
    _enraged = false
    _state = "intro"
    _intro_left = INTRO_SECONDS
    fight_started.emit()
    hp_changed.emit(_hp, MAX_HP)
    state_changed.emit()
    return OK


## Back to idle at full HP; records are kept. Silent
## no-op when already idle at full HP.
func reset() -> void:
    if _state == "idle" and _hp == MAX_HP:
        return
    _state = "idle"
    _hp = MAX_HP
    _phase = 1
    _attack_index = 0
    _stage = "none"
    _stage_left = 0.0
    _current_attack = ""
    _current_damage = 0
    _intro_left = 0.0
    _roar_left = 0.0
    _stagger_left = 0.0
    _stagger_meter = 0
    _fight_time = 0.0
    _enraged = false
    hp_changed.emit(_hp, MAX_HP)
    state_changed.emit()


func _time_factor() -> float:
    return ENRAGE_TIME_FACTOR if _enraged else 1.0


func _begin_telegraph() -> void:
    var pattern: Array = PATTERNS[_phase]
    _current_attack = String(
        pattern[_attack_index % pattern.size()])
    var spec: Array = ATTACKS[_current_attack]
    var telegraph := float(spec[0]) * _time_factor()
    _current_damage = int(spec[2])
    if _enraged:
        _current_damage = _current_damage * 3 / 2
    _stage = "telegraph"
    _stage_left = telegraph
    attack_telegraphed.emit(
        _current_attack, telegraph, _current_damage)


## Deterministic clock: drive from _process(delta).
## Large deltas are consumed event by event, so no
## telegraph, strike, phase or enrage is ever skipped
## or merged, however big the step.
func advance(delta: float) -> int:
    if not is_finite(delta) or delta < 0.0:
        return ERR_INVALID_PARAMETER
    var remaining := delta
    var guard := 0
    while remaining > 0.0 and guard < 100000:
        guard += 1
        if _state == "idle" or _state == "defeated":
            break
        var event_dt := 0.0
        if _state == "intro":
            event_dt = _intro_left
        elif _state == "staggered":
            event_dt = _stagger_left
        elif _roar_left > 0.0:
            event_dt = _roar_left
        else:
            event_dt = _stage_left
        var step := minf(remaining, event_dt)
        if _state != "intro" and not _enraged:
            step = minf(step,
                ENRAGE_SECONDS - _fight_time)
        if step <= 0.0:
            step = event_dt
        remaining -= step
        if _state == "intro":
            _intro_left -= step
        else:
            _fight_time += step
            if _state == "staggered":
                _stagger_left -= step
            elif _roar_left > 0.0:
                _roar_left -= step
            else:
                _stage_left -= step
        if _state != "intro" and not _enraged \
                and _fight_time >= ENRAGE_SECONDS:
            _enraged = true
            enraged.emit()
        if _state == "intro" and _intro_left <= 0.0:
            _state = "fighting"
            state_changed.emit()
            _begin_telegraph()
        elif _state == "staggered" \
                and _stagger_left <= 0.0:
            _state = "fighting"
            stagger_ended.emit()
            state_changed.emit()
            _begin_telegraph()
        elif _state == "fighting" and _roar_left <= 0.0 \
                and _stage == "none":
            _begin_telegraph()
        elif _state == "fighting" and _stage_left <= 0.0:
            if _stage == "telegraph":
                attack_landed.emit(
                    _current_attack, _current_damage)
                var spec: Array = ATTACKS[_current_attack]
                _stage = "recover"
                _stage_left = float(spec[1]) * _time_factor()
            elif _stage == "recover":
                _attack_index += 1
                _begin_telegraph()
    return OK


## Feed one player hit. Returns
## {ok, applied, hp, phase, error}. Double damage
## while staggered; invulnerable states refuse.
func take_damage(amount: int) -> Dictionary:
    if amount <= 0:
        return {"ok": false, "applied": 0, "hp": _hp,
            "phase": _phase,
            "error": ERR_INVALID_PARAMETER}
    if is_invulnerable():
        return {"ok": false, "applied": 0, "hp": _hp,
            "phase": _phase, "error": ERR_UNAVAILABLE}
    var applied := amount
    if _state == "staggered":
        applied *= STAGGER_DAMAGE_MULTIPLIER
    applied = mini(applied, _hp)
    _hp -= applied
    hp_changed.emit(_hp, MAX_HP)
    if _hp <= 0:
        _state = "defeated"
        _stage = "none"
        _current_attack = ""
        _victories += 1
        if _best_time < 0.0 or _fight_time < _best_time:
            _best_time = _fight_time
        defeated.emit(_fight_time)
        state_changed.emit()
        return {"ok": true, "applied": applied,
            "hp": _hp, "phase": _phase, "error": OK}
    var new_phase := 1
    if _hp <= PHASE3_HP:
        new_phase = 3
    elif _hp <= PHASE2_HP:
        new_phase = 2
    if new_phase > _phase:
        # Phase change interrupts everything: current
        # attack cancelled, stagger cleared, 1 s roar.
        _phase = new_phase
        _attack_index = 0
        _stagger_meter = 0
        _stage = "none"
        _current_attack = ""
        _roar_left = ROAR_SECONDS
        _state = "fighting"
        phase_changed.emit(_phase)
        state_changed.emit()
    elif _state == "fighting":
        _stagger_meter += applied
        if _stagger_meter >= STAGGER_THRESHOLD:
            _stagger_meter = 0
            _stage = "none"
            _current_attack = ""
            _attack_index += 1  # cancelled attack skipped
            _state = "staggered"
            _stagger_left = STAGGER_SECONDS
            staggered.emit()
            state_changed.emit()
    return {"ok": true, "applied": applied, "hp": _hp,
        "phase": _phase, "error": OK}


## Records only persist: attempts, victories, best
## clear time (-1 = none). Fight state never saves.
func save_records(path: String) -> int:
    var cfg := ConfigFile.new()
    cfg.set_value("boss", "attempts", _attempts)
    cfg.set_value("boss", "victories", _victories)
    cfg.set_value("boss", "best_time", _best_time)
    return cfg.save(path)


## Whole-file validated; corrupt refuses untouched,
## missing file is ERR_FILE_NOT_FOUND, missing keys
## take defaults. Victories cannot exceed attempts,
## and a best time requires at least one victory.
func load_records(path: String) -> int:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    for section in cfg.get_sections():
        if section != "boss":
            return ERR_INVALID_DATA
        for key in cfg.get_section_keys(section):
            if key not in ["attempts", "victories",
                    "best_time"]:
                return ERR_INVALID_DATA
    var att: Variant = cfg.get_value("boss", "attempts", 0)
    var vic: Variant = cfg.get_value("boss", "victories", 0)
    var best: Variant = cfg.get_value(
        "boss", "best_time", -1.0)
    if typeof(att) != TYPE_INT or int(att) < 0 \
            or typeof(vic) != TYPE_INT or int(vic) < 0 \
            or int(vic) > int(att) \
            or (typeof(best) != TYPE_FLOAT
                and typeof(best) != TYPE_INT) \
            or not is_finite(float(best)) \
            or float(best) < -1.0 \
            or (float(best) >= 0.0 and int(vic) == 0) \
            or (float(best) < 0.0 and float(best) != -1.0):
        return ERR_INVALID_DATA
    _attempts = int(att)
    _victories = int(vic)
    _best_time = float(best)
    return OK
