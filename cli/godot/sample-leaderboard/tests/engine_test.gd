extends SceneTree
## Headless engine test — NOT RUN locally (no Godot on authoring VM;
## E1/E2 owed). Run against a copy:
##   godot --headless --path <copy> --script res://tests/engine_test.gd
## Expect SAMPLE_LEADERBOARD_PASS, exit 0. Report verbatim output.

var failures: Array[String] = []
var log: Array = []


func check(cond: bool, label: String) -> void:
    if not cond:
        failures.append(label)
        print("FAIL: ", label)


func _init() -> void:
    _run()


func _run() -> void:
    check(InputMap.has_action("show_leaderboard"),
        "show_leaderboard exists")
    var bound := false
    for event in InputMap.action_get_events(
            "show_leaderboard"):
        if event is InputEventKey \
                and event.physical_keycode == KEY_L:
            bound = true
    check(bound, "show_leaderboard bound to physical L")

    var board = load("res://leaderboard.gd").new()
    board.entry_added.connect(
        func(entry_name: String, score: int,
                rank: int) -> void:
            log.append("added:%s:%d:%d" % [
                entry_name, score, rank]))

    check(board.count() == 0 and board.capacity() == 10
        and board.best().is_empty()
        and board.rank_of("Ada") == 0
        and board.best_for("Ada") == -1, "starts empty")
    check(board.qualifies(0) and board.rank_for(0) == 1
        and board.rank_for(-1) == -1
        and not board.qualifies(-1), "empty-board qualify")

    # Ordering, trimming, and tie order.
    check(int(board.submit(" Jo ", 100)["rank"]) == 1,
        "trimmed submit rank 1")
    check(int(board.submit("Ada", 500)["rank"]) == 1,
        "higher score takes rank 1")
    check(int(board.submit("Sam", 200)["rank"]) == 2,
        "middle score rank 2")
    check(int(board.submit("Tie", 500)["rank"]) == 2,
        "tie ranks below earlier entry")
    check(board.rank_of("Ada") == 1
        and board.rank_of("Tie") == 2
        and board.best_for("Jo") == 100
        and board.top(2).size() == 2
        and board.top(0).is_empty(), "rank_of/best_for/top")
    check(log == ["added:Jo:100:1", "added:Ada:500:1",
        "added:Sam:200:2", "added:Tie:500:2"],
        "entry_added order exact")

    # Refusals change and emit nothing, consume no seq.
    var before: Array = board.entries()
    for pair in [["", 10], ["   ", 10],
            ["xxxxxxxxxxxxxxxxx", 10], ["Bo", -1],
            ["Bo", 1000000000]]:
        var result: Dictionary = board.submit(
            pair[0], int(pair[1]))
        check(not bool(result["ok"])
            and int(result["error"])
                == ERR_INVALID_PARAMETER,
            "refused: %s/%d" % [pair[0], int(pair[1])])
    check(board.entries() == before and log.size() == 4,
        "refusals unchanged, nothing emitted")
    board.submit("Bo", 500)
    check(int(board.entries()[2]["seq"]) == 4,
        "refusals consumed no seq")

    # Full board: cutoff tie refused, +1 displaces last.
    var full = load("res://leaderboard.gd").new()
    for i in 10:
        full.submit("P%d" % i, 1000 - i * 100)
    check(full.is_full() and not full.qualifies(100)
        and full.qualifies(101)
        and full.rank_for(100) == 11, "cutoff tie rule")
    var late: Dictionary = full.submit("Late", 100)
    check(bool(late["ok"]) and not bool(late["qualified"])
        and int(late["rank"]) == 0
        and full.rank_of("Late") == 0,
        "non-qualifying submit is a no-op")
    check(int(full.submit("Late", 101)["rank"]) == 10
        and full.rank_of("P9") == 0
        and full.count() == 10, "displacement at cutoff")
    check(int(full.submit("Top", 2000)["rank"]) == 1
        and full.rank_of("P0") == 2
        and full.count() == 10, "new top shifts down")

    # Save/load round-trip keeps tie order; corrupt and
    # missing files refuse with live state untouched.
    var path := "user://leaderboard_engine_test.cfg"
    check(board.save_to(path) == OK, "save ok")
    var loaded = load("res://leaderboard.gd").new()
    check(loaded.load_from(path) == OK
        and loaded.entries() == board.entries(),
        "round-trip exact")
    check(int(loaded.submit("New", 500)["rank"]) == 4,
        "tie order survives load")
    var cfg := ConfigFile.new()
    cfg.set_value("leaderboard", "names",
        PackedStringArray(["Jo", "Ada"]))
    cfg.set_value("leaderboard", "scores",
        PackedInt64Array([100, 500]))
    cfg.set_value("leaderboard", "seqs",
        PackedInt64Array([0, 1]))
    cfg.set_value("leaderboard", "next_seq", 2)
    cfg.save(path)
    check(loaded.load_from(path) == ERR_INVALID_DATA
        and loaded.rank_of("Ada") == 1,
        "unsorted load refused unchanged")
    cfg = ConfigFile.new()
    cfg.set_value("leaderboard", "names",
        PackedStringArray(["Ada", "Jo"]))
    cfg.set_value("leaderboard", "scores",
        PackedInt64Array([500]))
    cfg.set_value("leaderboard", "seqs",
        PackedInt64Array([0, 1]))
    cfg.set_value("leaderboard", "next_seq", 2)
    cfg.save(path)
    check(loaded.load_from(path) == ERR_INVALID_DATA,
        "length mismatch refused")
    cfg = ConfigFile.new()
    cfg.set_value("leaderboard", "names",
        PackedStringArray(["Ada"]))
    cfg.set_value("leaderboard", "scores",
        PackedInt64Array([500]))
    cfg.set_value("leaderboard", "seqs",
        PackedInt64Array([3]))
    cfg.set_value("leaderboard", "next_seq", 3)
    cfg.save(path)
    check(loaded.load_from(path) == ERR_INVALID_DATA,
        "seq reuse refused")
    check(loaded.load_from("user://leaderboard_missing.cfg")
        == ERR_FILE_NOT_FOUND, "missing load refused")

    # Clear resets seq; fresh board accepts again.
    loaded.clear()
    check(loaded.count() == 0
        and int(loaded.submit("Ada", 500)["rank"]) == 1
        and int(loaded.entries()[0]["seq"]) == 0,
        "clear resets board and seq")

    # Demo scene: R reseeds, C scores, Enter submits YOU,
    # real L press toggles the panel.
    var scene = load("res://main.tscn").instantiate()
    root.add_child(scene)
    await process_frame
    var reset_press := InputEventKey.new()
    reset_press.physical_keycode = KEY_R
    reset_press.pressed = true
    Input.parse_input_event(reset_press)
    await process_frame
    await process_frame
    check(scene.board.count() == 5
        and scene.run_score == 0 and scene.panel_open,
        "R press reseeds demo")
    var coin_press := InputEventKey.new()
    coin_press.physical_keycode = KEY_C
    coin_press.pressed = true
    Input.parse_input_event(coin_press)
    await process_frame
    await process_frame
    check(scene.run_score == 25, "C press scores 25")
    var enter_press := InputEventKey.new()
    enter_press.physical_keycode = KEY_ENTER
    enter_press.pressed = true
    Input.parse_input_event(enter_press)
    await process_frame
    await process_frame
    check(scene.board.rank_of("YOU") == 6
        and scene.run_score == 0,
        "Enter submits YOU at rank 6")
    var panel_press := InputEventKey.new()
    panel_press.physical_keycode = KEY_L
    panel_press.pressed = true
    Input.parse_input_event(panel_press)
    await process_frame
    await process_frame
    check(not scene.panel_open
        and not scene.get_node("Panel").visible,
        "L press hides panel in scene")

    if failures.is_empty():
        print("SAMPLE_LEADERBOARD_PASS")
        quit(0)
    else:
        print("SAMPLE_LEADERBOARD_FAIL ", failures.size())
        quit(1)
