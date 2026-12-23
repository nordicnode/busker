import math, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, UNAVAILABLE, NOT_FOUND = 0, 2, 7
INVALID_DATA, INVALID_PARAMETER, ALREADY_EXISTS = 30, 31, 32
MIN_PLAYERS, CAP, MAX_NAME = 2, 8, 16
COUNTDOWN = 3.0
MAPS = ["arena", "harbor", "spire"]
MODES = ["ffa", "teams", "coop"]


def name_valid(n):
    return (n == n.strip() and 0 < len(n) <= MAX_NAME
            and not any(c in n for c in "\n\r\t"))


class Lobby:
    def __init__(self):
        self.state = "closed"
        self.players = []
        self.host_id = 0
        self.next_id = 1
        self.max_players = 4
        self.map = "arena"
        self.mode = "ffa"
        self.countdown_left = 0.0
        self.log = []

    def _find(self, pid):
        for i, p in enumerate(self.players):
            if p["id"] == pid:
                return i
        return -1

    def ready_count(self):
        return sum(1 for p in self.players if p["ready"])

    def all_ready(self):
        return (len(self.players) >= MIN_PLAYERS
                and self.ready_count() == len(self.players))

    def can_start(self):
        return self.state == "open" and self.all_ready()

    def _add(self, name):
        pid = self.next_id
        self.next_id += 1
        self.players.append({"id": pid, "name": name,
                             "ready": False})
        self.log.append(f"joined:{pid}:{name}")
        return pid

    def create(self, name, max_players=4):
        clean = name.strip()
        if self.state != "closed":
            return {"ok": False, "id": 0, "error": UNAVAILABLE}
        if (not name_valid(clean)
                or not MIN_PLAYERS <= max_players <= CAP):
            return {"ok": False, "id": 0,
                    "error": INVALID_PARAMETER}
        self.max_players = max_players
        self.state = "open"
        self.host_id = self._add(clean)
        return {"ok": True, "id": self.host_id, "error": OK}

    def _cancel(self):
        self.state = "open"
        self.countdown_left = 0.0
        self.log.append("countdown_cancelled")

    def join(self, name):
        clean = name.strip()
        if self.state not in ("open", "countdown"):
            return {"ok": False, "id": 0, "error": UNAVAILABLE}
        if not name_valid(clean):
            return {"ok": False, "id": 0,
                    "error": INVALID_PARAMETER}
        if any(p["name"].lower() == clean.lower()
               for p in self.players):
            return {"ok": False, "id": 0,
                    "error": ALREADY_EXISTS}
        if len(self.players) >= self.max_players:
            return {"ok": False, "id": 0, "error": UNAVAILABLE}
        pid = self._add(clean)
        if self.state == "countdown":
            self._cancel()
        return {"ok": True, "id": pid, "error": OK}

    def leave(self, pid):
        i = self._find(pid)
        if i < 0 or self.state == "started":
            return UNAVAILABLE
        was_host = pid == self.host_id
        name = self.players[i]["name"]
        del self.players[i]
        self.log.append(f"left:{pid}:{name}")
        if not self.players:
            self.state = "closed"
            self.host_id = 0
            self.countdown_left = 0.0
        else:
            if self.state == "countdown":
                self._cancel()
            if was_host:
                old = self.host_id
                self.host_id = self.players[0]["id"]
                for p in self.players:
                    p["ready"] = False
                self.log.append(f"host:{old}->{self.host_id}")
        return OK

    def kick(self, by, target):
        if by != self.host_id or target == self.host_id:
            return UNAVAILABLE
        return self.leave(target)

    def set_ready(self, pid, ready):
        i = self._find(pid)
        if i < 0 or self.state not in ("open", "countdown"):
            return UNAVAILABLE
        if self.players[i]["ready"] == ready:
            return OK
        self.players[i]["ready"] = ready
        self.log.append(f"ready:{pid}:{ready}")
        if not ready and self.state == "countdown":
            self._cancel()
        elif ready and self.state == "open" and self.all_ready():
            self.state = "countdown"
            self.countdown_left = COUNTDOWN
            self.log.append("countdown_started")
        return OK

    def _start(self):
        self.state = "started"
        self.countdown_left = 0.0
        self.log.append(
            "started:" + ",".join(
                str(p["id"]) for p in self.players))

    def start_now(self, by):
        if by != self.host_id or not self.can_start():
            return UNAVAILABLE
        self._start()
        return OK

    def advance(self, delta):
        if not math.isfinite(delta) or delta < 0:
            return INVALID_PARAMETER
        if self.state != "countdown" or delta == 0:
            return OK
        self.countdown_left -= delta
        if self.countdown_left <= 0:
            self._start()
        return OK

    def _setting(self, by, value, valid, attr):
        if (by != self.host_id or not valid
                or self.state not in ("open", "countdown")):
            return UNAVAILABLE
        if getattr(self, attr) == value:
            return OK
        setattr(self, attr, value)
        if self.state == "countdown":
            self._cancel()
        self.log.append(f"setting:{attr}={value}")
        return OK

    def set_map(self, by, v):
        return self._setting(by, v, v in MAPS, "map")

    def set_mode(self, by, v):
        return self._setting(by, v, v in MODES, "mode")

    def set_max_players(self, by, v):
        return self._setting(
            by, v,
            MIN_PLAYERS <= v <= CAP
            and v >= len(self.players), "max_players")

    def reset(self):
        if self.state == "closed" and not self.players:
            return
        self.__init__()

    def load_prefs_dict(self, data):
        if set(data) - {"max_players", "map", "mode"}:
            return INVALID_DATA
        if self.state != "closed":
            return UNAVAILABLE
        max_p = data.get("max_players", 4)
        map_v = data.get("map", "arena")
        mode_v = data.get("mode", "ffa")
        if (not isinstance(max_p, int)
                or isinstance(max_p, bool)
                or not MIN_PLAYERS <= max_p <= CAP
                or map_v not in MAPS or mode_v not in MODES):
            return INVALID_DATA
        self.max_players, self.map, self.mode = \
            max_p, map_v, mode_v
        return OK


def hosted():
    lobby = Lobby()
    assert lobby.create("YOU", 4)["id"] == 1
    return lobby


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(
            str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "lobby.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_lobby.py"])

    def test_no_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(b"\r\n", data, str(p))
                self.assertFalse(
                    data.startswith(b"\xef\xbb\xbf"), str(p))
                self.assertNotIn(b"uid:" + b"//", data, str(p))

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("ready_up", text)
        self.assertIn('"physical_keycode":89', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)

    def test_source_shape(self):
        src = (ROOT / "lobby.gd").read_text()
        for token in ["extends RefCounted", "MIN_PLAYERS := 2",
                      "MAX_PLAYERS_CAP := 8",
                      "COUNTDOWN_SECONDS := 3.0",
                      '"arena", "harbor", "spire"',
                      '"ffa", "teams", "coop"',
                      "signal game_started",
                      "signal host_changed",
                      "ERR_ALREADY_EXISTS",
                      "user://"]:
            if token == "user://":
                self.assertIn(token,
                              (ROOT / "main.gd").read_text())
            else:
                self.assertIn(token, src)
        # Local logic only: no transport calls.
        for banned in ["ENetMultiplayerPeer", "multiplayer.",
                       ".rpc(", "create_server(",
                       "create_client("]:
            self.assertNotIn(banned, src)


class MirrorTests(unittest.TestCase):
    def test_create_join_refusals(self):
        lobby = Lobby()
        self.assertEqual(lobby.join("Ada")["error"],
                         UNAVAILABLE)
        for bad in ["", "   ", "x" * 17]:
            self.assertEqual(lobby.create(bad)["error"],
                             INVALID_PARAMETER)
        self.assertEqual(lobby.create("YOU", 1)["error"],
                         INVALID_PARAMETER)
        self.assertEqual(lobby.create("YOU", 9)["error"],
                         INVALID_PARAMETER)
        self.assertEqual(lobby.state, "closed")
        self.assertEqual(lobby.log, [])
        lobby = hosted()
        self.assertEqual(lobby.create("Again")["error"],
                         UNAVAILABLE)
        self.assertEqual(lobby.join(" you ")["error"],
                         ALREADY_EXISTS)
        self.assertEqual(lobby.join("")["error"],
                         INVALID_PARAMETER)
        self.assertEqual(len(lobby.players), 1)

    def test_full_and_ids_never_reused(self):
        lobby = Lobby()
        lobby.create("YOU", 2)
        self.assertEqual(lobby.join("Ada")["id"], 2)
        self.assertEqual(lobby.join("Grace")["error"],
                         UNAVAILABLE)
        self.assertEqual(lobby.leave(2), OK)
        self.assertEqual(lobby.join("Grace")["id"], 3)

    def test_countdown_and_start_once(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.set_ready(1, True)
        self.assertEqual(lobby.state, "open")  # Ada not ready
        lobby.set_ready(2, True)
        self.assertEqual(lobby.state, "countdown")
        self.assertEqual(lobby.countdown_left, 3.0)
        self.assertEqual(lobby.advance(1.5), OK)
        self.assertEqual(lobby.state, "countdown")
        self.assertEqual(lobby.advance(1.5), OK)
        self.assertEqual(lobby.state, "started")
        self.assertEqual(lobby.advance(10.0), OK)
        self.assertEqual(
            lobby.log.count("started:1,2"), 1)
        self.assertEqual(lobby.leave(2), UNAVAILABLE)
        self.assertEqual(lobby.join("Late")["error"],
                         UNAVAILABLE)

    def test_countdown_cancel_paths(self):
        for cancel in ("unready", "leave", "join", "map"):
            lobby = hosted()
            lobby.join("Ada")
            lobby.set_ready(1, True)
            lobby.set_ready(2, True)
            self.assertEqual(lobby.state, "countdown")
            if cancel == "unready":
                lobby.set_ready(2, False)
            elif cancel == "leave":
                lobby.leave(2)
            elif cancel == "join":
                lobby.join("Grace")
            else:
                lobby.set_map(1, "harbor")
            self.assertEqual(lobby.state, "open", cancel)
            self.assertIn("countdown_cancelled", lobby.log)

    def test_solo_ready_never_starts(self):
        lobby = hosted()
        lobby.set_ready(1, True)
        self.assertFalse(lobby.all_ready())
        self.assertEqual(lobby.state, "open")
        self.assertEqual(lobby.start_now(1), UNAVAILABLE)

    def test_host_migration_clears_ready(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.join("Grace")
        lobby.set_ready(2, True)
        lobby.set_ready(3, True)
        self.assertEqual(lobby.leave(1), OK)
        self.assertEqual(lobby.host_id, 2)
        self.assertEqual(lobby.ready_count(), 0)
        self.assertIn("host:1->2", lobby.log)
        self.assertEqual(lobby.state, "open")

    def test_last_leave_closes_and_kick_rules(self):
        lobby = hosted()
        lobby.join("Ada")
        self.assertEqual(lobby.kick(2, 1), UNAVAILABLE)
        self.assertEqual(lobby.kick(1, 1), UNAVAILABLE)
        self.assertEqual(lobby.kick(1, 99), UNAVAILABLE)
        self.assertEqual(lobby.kick(1, 2), OK)
        self.assertEqual(lobby.leave(1), OK)
        self.assertEqual(lobby.state, "closed")
        self.assertEqual(lobby.host_id, 0)

    def test_settings_host_only_and_bounds(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.join("Grace")
        self.assertEqual(lobby.set_map(2, "harbor"),
                         UNAVAILABLE)
        self.assertEqual(lobby.set_map(1, "moon"),
                         UNAVAILABLE)
        self.assertEqual(lobby.set_mode(1, "teams"), OK)
        self.assertEqual(lobby.set_max_players(1, 2),
                         UNAVAILABLE)  # below count
        self.assertEqual(lobby.set_max_players(1, 3), OK)
        before = list(lobby.log)
        self.assertEqual(lobby.set_mode(1, "teams"), OK)
        self.assertEqual(lobby.log, before)  # same = silent

    def test_ready_same_value_silent_and_advance_refusal(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.set_ready(1, True)
        before = list(lobby.log)
        self.assertEqual(lobby.set_ready(1, True), OK)
        self.assertEqual(lobby.log, before)
        self.assertEqual(lobby.set_ready(99, True),
                         UNAVAILABLE)
        self.assertEqual(lobby.advance(-1.0),
                         INVALID_PARAMETER)
        self.assertEqual(lobby.advance(float("nan")),
                         INVALID_PARAMETER)

    def test_start_now(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.set_ready(1, True)
        lobby.set_ready(2, True)
        lobby.set_ready(2, False)  # cancels countdown
        lobby.set_ready(2, True)   # countdown again
        self.assertEqual(lobby.state, "countdown")
        lobby._cancel()
        self.assertTrue(lobby.can_start())
        self.assertEqual(lobby.start_now(2), UNAVAILABLE)
        self.assertEqual(lobby.start_now(1), OK)
        self.assertEqual(lobby.state, "started")

    def test_prefs_validation(self):
        lobby = Lobby()
        self.assertEqual(lobby.load_prefs_dict(
            {"max_players": 6, "map": "spire",
             "mode": "coop"}), OK)
        self.assertEqual(
            (lobby.max_players, lobby.map, lobby.mode),
            (6, "spire", "coop"))
        for bad in [{"max_players": 1}, {"max_players": "6"},
                    {"map": "moon"}, {"mode": "dm"},
                    {"extra": 1}]:
            self.assertEqual(lobby.load_prefs_dict(bad),
                             INVALID_DATA, bad)
            self.assertEqual(lobby.max_players, 6)
        lobby.create("YOU", lobby.max_players)
        self.assertEqual(lobby.load_prefs_dict({}),
                         UNAVAILABLE)

    def test_reset(self):
        lobby = hosted()
        lobby.join("Ada")
        lobby.reset()
        self.assertEqual(lobby.state, "closed")
        self.assertEqual(lobby.create("YOU")["id"], 1)


if __name__ == "__main__":
    unittest.main()
