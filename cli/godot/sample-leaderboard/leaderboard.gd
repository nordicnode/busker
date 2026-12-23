extends RefCounted
## Leaderboard core — PROTOTYPE, NOT SHIPPED.
## Local-only top-10 board: no network, no accounts, no
## anti-cheat (the save file is editable). Entries are
## {name, score, seq}; seq is submission order and breaks
## ties, so an earlier equal score always ranks above a
## later one — including at the cutoff, where a score that
## only ties the last entry does not qualify. Refused or
## non-qualifying submits change and emit nothing and do
## not consume a seq.

signal state_changed
signal entry_added(entry_name: String, score: int, rank: int)

const SAVE_SECTION := "leaderboard"
const MAX_ENTRIES := 10
const MAX_NAME_LENGTH := 16
const MAX_SCORE := 999999999

var _entries: Array[Dictionary] = []  # sorted best first
var _next_seq := 0


static func _name_is_valid(entry_name: String) -> bool:
    if entry_name != entry_name.strip_edges():
        return false
    if entry_name.is_empty() \
            or entry_name.length() > MAX_NAME_LENGTH:
        return false
    for bad in ["\n", "\r", "\t"]:
        if entry_name.contains(bad):
            return false
    return true


static func _score_is_valid(score: int) -> bool:
    return score >= 0 and score <= MAX_SCORE


func entries() -> Array:
    return _entries.duplicate(true)


func count() -> int:
    return _entries.size()


func capacity() -> int:
    return MAX_ENTRIES


func is_full() -> bool:
    return _entries.size() >= MAX_ENTRIES


func best() -> Dictionary:
    if _entries.is_empty():
        return {}
    return _entries[0].duplicate(true)


func top(limit: int) -> Array:
    var out: Array = []
    var take := clampi(limit, 0, _entries.size())
    for i in take:
        out.append(_entries[i].duplicate(true))
    return out


# Would this score make the board? Invalid scores never
# qualify; on a full board a tie with the last entry does
# not qualify, because the earlier entry wins the tie.
func qualifies(score: int) -> bool:
    if not _score_is_valid(score):
        return false
    if not is_full():
        return true
    return score > int(_entries[-1]["score"])


# Hypothetical 1-based rank if submitted now (may exceed
# capacity on a full board). Invalid score -> -1.
func rank_for(score: int) -> int:
    if not _score_is_valid(score):
        return -1
    var rank := 1
    for entry in _entries:
        if int(entry["score"]) >= score:
            rank += 1
        else:
            break
    return rank


# Best score under this exact name, or -1 if absent.
func best_for(entry_name: String) -> int:
    var wanted := entry_name.strip_edges()
    var found := -1
    for entry in _entries:
        if entry["name"] == wanted:
            found = maxi(found, int(entry["score"]))
    return found


# Rank of this name's best entry, or 0 if absent.
func rank_of(entry_name: String) -> int:
    var wanted := entry_name.strip_edges()
    for i in _entries.size():
        if _entries[i]["name"] == wanted:
            return i + 1
    return 0


# Submit a score. Returns {ok, qualified, rank, error}:
# invalid name/score -> ok=false, ERR_INVALID_PARAMETER;
# valid but below the cutoff -> ok=true, qualified=false,
# rank=0; placed -> qualified=true and the 1-based rank.
# Only a placed entry changes state or emits signals
# (entry_added, then state_changed); placing may displace
# the previous last entry off a full board. The same name
# may hold several entries; best_for/rank_of use its best.
func submit(entry_name: String, score: int) -> Dictionary:
    var clean := entry_name.strip_edges()
    if not _name_is_valid(clean) \
            or not _score_is_valid(score):
        return {"ok": false, "qualified": false, "rank": 0,
            "error": ERR_INVALID_PARAMETER}
    if not qualifies(score):
        return {"ok": true, "qualified": false, "rank": 0,
            "error": OK}
    var rank := rank_for(score)
    _entries.insert(rank - 1, {"name": clean,
        "score": score, "seq": _next_seq})
    _next_seq += 1
    while _entries.size() > MAX_ENTRIES:
        _entries.pop_back()
    entry_added.emit(clean, score, rank)
    state_changed.emit()
    return {"ok": true, "qualified": true, "rank": rank,
        "error": OK}


func clear() -> void:
    if _entries.is_empty() and _next_seq == 0:
        return
    _entries.clear()
    _next_seq = 0
    state_changed.emit()


func summary() -> String:
    if _entries.is_empty():
        return "leaderboard 0/%d  (empty)" % MAX_ENTRIES
    return "leaderboard %d/%d  best %s %d" % [
        count(), MAX_ENTRIES, _entries[0]["name"],
        int(_entries[0]["score"])]


func save_to(path: String) -> Error:
    var cfg := ConfigFile.new()
    var names := PackedStringArray()
    var scores := PackedInt64Array()
    var seqs := PackedInt64Array()
    for entry in _entries:
        names.append(entry["name"])
        scores.append(int(entry["score"]))
        seqs.append(int(entry["seq"]))
    cfg.set_value(SAVE_SECTION, "names", names)
    cfg.set_value(SAVE_SECTION, "scores", scores)
    cfg.set_value(SAVE_SECTION, "seqs", seqs)
    cfg.set_value(SAVE_SECTION, "next_seq", _next_seq)
    return cfg.save(path)


# Whole-file validated: unknown sections/keys, wrong
# types, mismatched array lengths, more entries than the
# capacity, invalid names/scores, duplicate or negative
# seqs, entries not in score-desc/seq-asc order, or a
# next_seq that would reuse a seq all refuse with live
# state untouched. Missing keys take defaults (empty
# board), so an empty file is a fresh start; a partial
# set of arrays mismatches and refuses.
func load_from(path: String) -> Error:
    var cfg := ConfigFile.new()
    var err := cfg.load(path)
    if err != OK:
        return err
    for section in cfg.get_sections():
        if section != SAVE_SECTION:
            return ERR_INVALID_DATA
    var loaded: Array[Dictionary] = []
    var next_seq := 0
    if cfg.has_section(SAVE_SECTION):
        var allowed := {"names": true, "scores": true,
            "seqs": true, "next_seq": true}
        for key in cfg.get_section_keys(SAVE_SECTION):
            if not allowed.has(key):
                return ERR_INVALID_DATA
        var names: Variant = cfg.get_value(
            SAVE_SECTION, "names", PackedStringArray())
        var scores: Variant = cfg.get_value(
            SAVE_SECTION, "scores", PackedInt64Array())
        var seqs: Variant = cfg.get_value(
            SAVE_SECTION, "seqs", PackedInt64Array())
        var raw_next: Variant = cfg.get_value(
            SAVE_SECTION, "next_seq", 0)
        if typeof(names) != TYPE_PACKED_STRING_ARRAY \
                or typeof(scores) != TYPE_PACKED_INT64_ARRAY \
                or typeof(seqs) != TYPE_PACKED_INT64_ARRAY \
                or typeof(raw_next) != TYPE_INT:
            return ERR_INVALID_DATA
        if names.size() != scores.size() \
                or names.size() != seqs.size() \
                or names.size() > MAX_ENTRIES \
                or int(raw_next) < 0:
            return ERR_INVALID_DATA
        next_seq = int(raw_next)
        var seen_seqs := {}
        for i in names.size():
            var entry_name: String = names[i]
            var score := int(scores[i])
            var seq := int(seqs[i])
            if not _name_is_valid(entry_name) \
                    or not _score_is_valid(score) \
                    or seq < 0 or seq >= next_seq \
                    or seen_seqs.has(seq):
                return ERR_INVALID_DATA
            seen_seqs[seq] = true
            if i > 0:
                var prev: Dictionary = loaded[i - 1]
                var prev_score := int(prev["score"])
                if score > prev_score or (score == prev_score
                        and seq < int(prev["seq"])):
                    return ERR_INVALID_DATA
            loaded.append({"name": entry_name,
                "score": score, "seq": seq})
    _entries = loaded
    _next_seq = next_seq
    state_changed.emit()
    return OK
