import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, NOT_FOUND = 0, 7
INVALID_DATA, INVALID_PARAMETER = 30, 31
MAX_ENTRIES, MAX_NAME, MAX_SCORE = 10, 16, 999999999
SEED = [("Ada", 500), ("Grace", 420), ("Lin", 350),
        ("Sam", 200), ("Jo", 100)]


def name_valid(name):
    return (name == name.strip() and 0 < len(name) <= MAX_NAME
            and not any(c in name for c in "\n\r\t"))


def score_valid(score):
    return (isinstance(score, int)
            and not isinstance(score, bool)
            and 0 <= score <= MAX_SCORE)


class Board:
    def __init__(self):
        self.rows = []  # dicts, best first
        self.next_seq = 0
        self.log = []

    def qualifies(self, score):
        if not score_valid(score):
            return False
        return (len(self.rows) < MAX_ENTRIES
                or score > self.rows[-1]["score"])

    def rank_for(self, score):
        if not score_valid(score):
            return -1
        rank = 1
        for row in self.rows:
            if row["score"] >= score:
                rank += 1
            else:
                break
        return rank

    def best_for(self, name):
        vals = [r["score"] for r in self.rows
                if r["name"] == name.strip()]
        return max(vals) if vals else -1

    def rank_of(self, name):
        for i, row in enumerate(self.rows):
            if row["name"] == name.strip():
                return i + 1
        return 0

    def top(self, limit):
        return [dict(r) for r in
                self.rows[:max(0, min(limit, len(self.rows)))]]

    def submit(self, name, score):
        clean = name.strip()
        if not name_valid(clean) or not score_valid(score):
            return {"ok": False, "qualified": False,
                    "rank": 0, "error": INVALID_PARAMETER}
        if not self.qualifies(score):
            return {"ok": True, "qualified": False,
                    "rank": 0, "error": OK}
        rank = self.rank_for(score)
        self.rows.insert(rank - 1, {"name": clean,
                                    "score": score,
                                    "seq": self.next_seq})
        self.next_seq += 1
        del self.rows[MAX_ENTRIES:]
        self.log.append(f"added:{clean}:{score}:{rank}")
        return {"ok": True, "qualified": True,
                "rank": rank, "error": OK}

    def clear(self):
        if not self.rows and self.next_seq == 0:
            return
        self.rows, self.next_seq = [], 0
        self.log.append("cleared")

    def load_dict(self, data):
        if set(data) - {"names", "scores", "seqs",
                        "next_seq"}:
            return INVALID_DATA
        names = data.get("names", [])
        scores = data.get("scores", [])
        seqs = data.get("seqs", [])
        next_seq = data.get("next_seq", 0)
        if (not all(isinstance(x, (list, tuple))
                    for x in (names, scores, seqs))
                or not score_valid(next_seq)
                or len(names) != len(scores)
                or len(names) != len(seqs)
                or len(names) > MAX_ENTRIES):
            return INVALID_DATA
        rows, seen = [], set()
        for name, score, seq in zip(names, scores, seqs):
            if (not isinstance(name, str)
                    or not name_valid(name)
                    or not score_valid(score)
                    or not score_valid(seq)
                    or seq >= next_seq or seq in seen):
                return INVALID_DATA
            seen.add(seq)
            if rows:
                prev = rows[-1]
                if (score > prev["score"] or
                        (score == prev["score"]
                         and seq < prev["seq"])):
                    return INVALID_DATA
            rows.append({"name": name, "score": score,
                         "seq": seq})
        self.rows, self.next_seq = rows, next_seq
        return OK


def full_board():
    board = Board()
    for i in range(MAX_ENTRIES):
        board.submit(f"P{i}", 1000 - i * 100)
    return board  # scores 1000, 900, ..., 100


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        found = sorted(
            str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "leaderboard.gd", "main.gd",
            "main.tscn", "project.godot",
            "tests/engine_test.gd",
            "tests/test_sample_leaderboard.py"])

    def test_no_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(b"\r\n", data, p)
                self.assertFalse(
                    data.startswith(b"\xef\xbb\xbf"), p)
                self.assertNotIn(b"uid" + b"://", data, p)

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("show_leaderboard", text)
        self.assertIn('"physical_keycode":76', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)
        core = (ROOT / "leaderboard.gd").read_text()
        self.assertTrue(core.startswith("extends RefCounted"))
        # Local only: no networking anywhere in the template.
        for name in ("leaderboard.gd", "main.gd"):
            src = (ROOT / name).read_text()
            for token in ("HTTPRequest", "http://",
                          "https://", "StreamPeer"):
                self.assertNotIn(token, src, name)

    def test_constants_and_seed_in_source(self):
        core = (ROOT / "leaderboard.gd").read_text()
        self.assertIn("MAX_ENTRIES := 10", core)
        self.assertIn("MAX_NAME_LENGTH := 16", core)
        self.assertIn("MAX_SCORE := 999999999", core)
        demo = (ROOT / "main.gd").read_text()
        for name, score in SEED:
            self.assertIn(f'["{name}", {score}]', demo)
        engine = (ROOT / "tests/engine_test.gd").read_text()
        for token in ("SAMPLE_LEADERBOARD_PASS",
                      "SAMPLE_LEADERBOARD_FAIL"):
            self.assertIn(token, engine)


class MirrorTests(unittest.TestCase):
    def test_defaults_empty(self):
        board = Board()
        self.assertEqual(board.rows, [])
        self.assertEqual(board.rank_of("Ada"), 0)
        self.assertEqual(board.best_for("Ada"), -1)
        self.assertEqual(board.top(3), [])
        self.assertTrue(board.qualifies(0))
        self.assertEqual(board.rank_for(0), 1)

    def test_submit_orders_and_trims(self):
        board = Board()
        self.assertEqual(board.submit(" Jo ", 100)["rank"], 1)
        self.assertEqual(board.submit("Ada", 500)["rank"], 1)
        self.assertEqual(board.submit("Sam", 200)["rank"], 2)
        self.assertEqual([r["name"] for r in board.rows],
                         ["Ada", "Sam", "Jo"])
        self.assertEqual(board.log,
                         ["added:Jo:100:1", "added:Ada:500:1",
                          "added:Sam:200:2"])

    def test_ties_earlier_submission_wins(self):
        board = Board()
        board.submit("First", 300)
        result = board.submit("Second", 300)
        self.assertEqual(result["rank"], 2)
        self.assertEqual([r["name"] for r in board.rows],
                         ["First", "Second"])
        self.assertEqual(board.rank_for(300), 3)
        self.assertEqual(board.rank_for(301), 1)

    def test_refusals_unchanged_no_seq_consumed(self):
        board = Board()
        board.submit("Ada", 500)
        before = ([dict(r) for r in board.rows],
                  board.next_seq, list(board.log))
        for name, score in [("", 10), ("   ", 10),
                            ("x" * 17, 10), ("a\nb", 10),
                            ("Bo", -1),
                            ("Bo", MAX_SCORE + 1)]:
            result = board.submit(name, score)
            self.assertFalse(result["ok"], (name, score))
            self.assertEqual(result["error"],
                             INVALID_PARAMETER)
        self.assertEqual(([dict(r) for r in board.rows],
                          board.next_seq, list(board.log)),
                         before)
        board.submit("Bo", 500)
        self.assertEqual(board.rows[1]["seq"], 1)

    def test_full_board_cutoff_and_displacement(self):
        board = full_board()
        self.assertEqual(len(board.rows), MAX_ENTRIES)
        # Tie with last place does not qualify.
        self.assertFalse(board.qualifies(100))
        result = board.submit("Late", 100)
        self.assertEqual(result, {"ok": True,
                                  "qualified": False,
                                  "rank": 0, "error": OK})
        self.assertEqual(board.next_seq, MAX_ENTRIES)
        self.assertEqual(board.rank_for(100), 11)
        # One point more qualifies and displaces P9.
        result = board.submit("Late", 101)
        self.assertEqual(result["rank"], 10)
        self.assertEqual(board.rows[-1]["name"], "Late")
        self.assertEqual(board.rank_of("P9"), 0)
        # New top score shifts everyone down one.
        self.assertEqual(board.submit("Top", 2000)["rank"], 1)
        self.assertEqual(board.rows[1]["name"], "P0")
        self.assertEqual(len(board.rows), MAX_ENTRIES)

    def test_best_for_rank_of_top(self):
        board = Board()
        for name, score in SEED:
            board.submit(name, score)
        board.submit("Jo", 450)
        self.assertEqual(board.best_for("Jo"), 450)
        self.assertEqual(board.rank_of("Jo"), 2)
        self.assertEqual(board.best_for("Nobody"), -1)
        self.assertEqual([r["name"] for r in board.top(2)],
                         ["Ada", "Jo"])
        self.assertEqual(board.top(0), [])
        self.assertEqual(len(board.top(99)), 6)

    def test_clear(self):
        board = Board()
        board.clear()
        self.assertEqual(board.log, [])  # silent when fresh
        board.submit("Ada", 500)
        board.clear()
        self.assertEqual(board.rows, [])
        self.assertEqual(board.next_seq, 0)
        board.submit("Ada", 500)
        self.assertEqual(board.rows[0]["seq"], 0)

    def test_load_round_trip_and_defaults(self):
        board = Board()
        for name, score in SEED:
            board.submit(name, score)
        data = {"names": [r["name"] for r in board.rows],
                "scores": [r["score"] for r in board.rows],
                "seqs": [r["seq"] for r in board.rows],
                "next_seq": board.next_seq}
        other = Board()
        self.assertEqual(other.load_dict(data), OK)
        self.assertEqual(other.rows, board.rows)
        # Tie order survives: a new 500 ranks below Ada.
        self.assertEqual(other.submit("New", 500)["rank"], 2)
        self.assertEqual(Board().load_dict({}), OK)

    def test_corrupt_loads_unchanged(self):
        board = Board()
        board.submit("Ada", 500)
        before = [dict(r) for r in board.rows]
        good = {"names": ["Ada", "Jo"],
                "scores": [500, 100], "seqs": [0, 1],
                "next_seq": 2}
        variants = [
            {**good, "bogus": 1},
            {**good, "scores": [500]},
            {**good, "names": ["Jo", "Ada"],
             "scores": [100, 500]},
            {**good, "names": ["Ada", "Jo"],
             "scores": [500, 500], "seqs": [1, 0]},
            {**good, "seqs": [0, 0]},
            {**good, "next_seq": 1},
            {**good, "next_seq": -1},
            {**good, "names": ["", "Jo"]},
            {**good, "names": [" Ada", "Jo"]},
            {**good, "scores": [500, -5]},
            {**good, "names": ["P"] * 11,
             "scores": list(range(1100, 0, -100)),
             "seqs": list(range(11)), "next_seq": 11},
        ]
        for data in variants:
            self.assertEqual(board.load_dict(data),
                             INVALID_DATA, data)
            self.assertEqual(board.rows, before, data)


if __name__ == "__main__":
    unittest.main()
