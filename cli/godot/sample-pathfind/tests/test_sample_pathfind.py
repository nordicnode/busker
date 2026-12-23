import pathlib, unittest
from collections import deque
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID = 0, 1
DIRS = [(1, 0), (0, 1), (-1, 0), (0, -1)]
DIAG_DIRS = [(1, 1), (-1, 1), (-1, -1), (1, -1)]

class Pathfind:
    # Mirror of pathfind.gd: same costs, neighbour order, tie-break.
    def __init__(self):
        self.w = self.h = 0; self.costs = []; self.blocked = []
        self.allow_diagonal = False
    def setup(self, w, h):
        if not (1 <= w <= 64 and 1 <= h <= 64): return INVALID
        self.w, self.h = w, h
        self.costs = [1] * (w * h); self.blocked = [False] * (w * h)
        return OK
    def in_bounds(self, c): return 0 <= c[0] < self.w and 0 <= c[1] < self.h
    def _i(self, c): return c[1] * self.w + c[0]
    def cost_at(self, c): return self.costs[self._i(c)] if self.in_bounds(c) else -1
    def is_blocked(self, c):
        return self.blocked[self._i(c)] if self.in_bounds(c) else True
    def set_cost(self, c, cost):
        if not self.in_bounds(c) or not (1 <= cost <= 99): return INVALID
        self.costs[self._i(c)] = cost; return OK
    def set_blocked(self, c, blocked):
        if not self.in_bounds(c): return INVALID
        self.blocked[self._i(c)] = blocked; return OK
    def set_diagonal(self, enabled): self.allow_diagonal = enabled
    def _heur(self, a, b):
        dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
        if self.allow_diagonal: return 14 * min(dx, dy) + 10 * abs(dx - dy)
        return 10 * (dx + dy)
    def find_path(self, start, goal):
        def refusal(reason):
            return {"ok": False, "path": [], "cost": -1, "reason": reason}
        if not self.in_bounds(start) or not self.in_bounds(goal):
            return refusal("out_of_bounds")
        if self.blocked[self._i(start)] or self.blocked[self._i(goal)]:
            return refusal("blocked_endpoint")
        if start == goal:
            return {"ok": True, "path": [start], "cost": 0, "reason": ""}
        open_list = [(self._heur(start, goal), self._heur(start, goal), 0, start)]
        g = {start: 0}; came = {}; closed = set(); seq = 1
        while open_list:
            best = min(range(len(open_list)),
                       key=lambda i: open_list[i][:3])
            _, _, _, cur = open_list.pop(best)
            if cur in closed: continue
            if cur == goal:
                path = [cur]
                while cur in came:
                    cur = came[cur]; path.append(cur)
                return {"ok": True, "path": list(reversed(path)),
                        "cost": g[goal], "reason": ""}
            closed.add(cur)
            nbrs = [((cur[0] + dx, cur[1] + dy), 10) for dx, dy in DIRS]
            if self.allow_diagonal:
                for dx, dy in DIAG_DIRS:
                    a, b = (cur[0] + dx, cur[1]), (cur[0], cur[1] + dy)
                    if self.in_bounds(a) and self.in_bounds(b) \
                            and not self.blocked[self._i(a)] \
                            and not self.blocked[self._i(b)]:
                        nbrs.append(((cur[0] + dx, cur[1] + dy), 14))
            for nb, step in nbrs:
                if not self.in_bounds(nb) or self.blocked[self._i(nb)] \
                        or nb in closed:
                    continue
                ng = g[cur] + step * self.costs[self._i(nb)]
                if nb not in g or ng < g[nb]:
                    g[nb] = ng; came[nb] = cur
                    h = self._heur(nb, goal)
                    open_list.append((ng + h, h, seq, nb)); seq += 1
        return refusal("unreachable")

def bfs_steps(pf, start, goal):
    seen = {start: 0}; q = deque([start])
    while q:
        cur = q.popleft()
        if cur == goal: return seen[cur]
        for dx, dy in DIRS:
            nb = (cur[0] + dx, cur[1] + dy)
            if pf.in_bounds(nb) and not pf.is_blocked(nb) and nb not in seen:
                seen[nb] = seen[cur] + 1; q.append(nb)
    return None

class Files(unittest.TestCase):
    def test_exact_set(self):
        got = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                     if p.is_file() and "__pycache__" not in p.parts
                     and p.suffix != ".pyc")
        self.assertEqual(got, sorted([".gitignore", "README.md", "pathfind.gd",
            "main.gd", "main.tscn", "project.godot", "tests/engine_test.gd",
            "tests/test_sample_pathfind.py"]))
    def test_no_traps_uid_crlf(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                b = p.read_bytes(); self.assertNotIn(b"\r\n", b, p)
                self.assertNotIn(b"uid" + b"://", b, p)
                self.assertNotIn(p.name, {"secret.gd", ".env", "ignored.gd"})
    def test_inputmap_no_autoload(self):
        t = (ROOT / "project.godot").read_text()
        self.assertIn('"physical_keycode":80', t); self.assertIn("pathfind=", t)
        self.assertNotIn("[autoload]", t)
    def test_shape(self):
        h = (ROOT / "pathfind.gd").read_text()
        for s in ["signal grid_changed", "func find_path", "func set_blocked",
                  "func set_cost", "unreachable", "blocked_endpoint",
                  "out_of_bounds"]:
            self.assertIn(s, h)
        self.assertIn("SAMPLE_PATHFIND_PASS",
                      (ROOT / "tests/engine_test.gd").read_text())

class Mirror(unittest.TestCase):
    def grid(self, w=5, h=5):
        pf = Pathfind(); self.assertEqual(pf.setup(w, h), OK); return pf
    def test_setup_refusals_unchanged(self):
        pf = self.grid()
        self.assertEqual(pf.setup(0, 5), INVALID)
        self.assertEqual(pf.setup(5, 65), INVALID)
        self.assertEqual((pf.w, pf.h), (5, 5))
    def test_open_straight(self):
        r = self.grid().find_path((0, 0), (4, 0))
        self.assertEqual(r["cost"], 40)
        self.assertEqual(r["path"], [(x, 0) for x in range(5)])
    def test_tie_break_and_determinism(self):
        pf = self.grid()
        r = pf.find_path((0, 0), (2, 2))
        self.assertEqual(r["path"], [(0, 0), (1, 0), (2, 0), (2, 1), (2, 2)])
        self.assertEqual(pf.find_path((0, 0), (2, 2)), r)
    def test_start_equals_goal(self):
        r = self.grid().find_path((2, 2), (2, 2))
        self.assertEqual((r["ok"], r["cost"], r["path"]), (True, 0, [(2, 2)]))
    def test_wall_reroute_and_seal(self):
        pf = self.grid()
        for y in range(4): pf.set_blocked((2, y), True)
        r = pf.find_path((0, 2), (4, 2))
        self.assertEqual(r["cost"], 80); self.assertIn((2, 4), r["path"])
        pf.set_blocked((2, 4), True)
        r = pf.find_path((0, 2), (4, 2))
        self.assertEqual((r["ok"], r["reason"], r["path"], r["cost"]),
                         (False, "unreachable", [], -1))
        pf.set_blocked((2, 2), False)  # dynamic re-path
        self.assertEqual(pf.find_path((0, 2), (4, 2))["cost"], 40)
    def test_refusal_reasons(self):
        pf = self.grid(); pf.set_blocked((2, 0), True)
        self.assertEqual(pf.find_path((-1, 0), (4, 2))["reason"],
                         "out_of_bounds")
        self.assertEqual(pf.find_path((0, 2), (2, 0))["reason"],
                         "blocked_endpoint")
        self.assertEqual(pf.find_path((2, 0), (2, 0))["reason"],
                         "blocked_endpoint")
    def test_cost_refusals_unchanged(self):
        pf = self.grid()
        self.assertEqual(pf.set_cost((1, 1), 0), INVALID)
        self.assertEqual(pf.set_cost((1, 1), 100), INVALID)
        self.assertEqual(pf.set_cost((9, 9), 2), INVALID)
        self.assertEqual(pf.cost_at((1, 1)), 1)
        self.assertEqual(pf.cost_at((-1, 0)), -1)
        self.assertTrue(pf.is_blocked((-1, 0)))
    def test_weighted_detour(self):
        pf = self.grid(5, 3)
        for x in (1, 2, 3): pf.set_cost((x, 1), 9)
        r = pf.find_path((0, 1), (4, 1))
        self.assertEqual(r["cost"], 60); self.assertNotIn((2, 1), r["path"])
    def test_weighted_shortcut_when_cheap(self):
        pf = self.grid(3, 3)
        pf.set_cost((1, 0), 9); pf.set_cost((1, 1), 9); pf.set_cost((1, 2), 9)
        # Direct through cost-9 centre column: 90+10; no cheaper route.
        self.assertEqual(pf.find_path((0, 1), (2, 1))["cost"], 100)
    def test_diagonal_and_corner_rule(self):
        pf = self.grid(3, 3); pf.set_diagonal(True)
        r = pf.find_path((0, 0), (2, 2))
        self.assertEqual((r["cost"], r["path"]),
                         (28, [(0, 0), (1, 1), (2, 2)]))
        pf.set_blocked((1, 0), True)
        r = pf.find_path((0, 0), (2, 2))
        self.assertEqual(r["cost"], 34)
        self.assertEqual(r["path"][1], (0, 1))  # no corner cut
        pf.set_blocked((0, 1), True)
        self.assertEqual(pf.find_path((0, 0), (2, 2))["reason"],
                         "unreachable")
    def test_diagonal_off_by_default(self):
        r = self.grid(3, 3).find_path((0, 0), (2, 2))
        self.assertEqual(r["cost"], 40); self.assertEqual(len(r["path"]), 5)
    def test_optimal_vs_bfs_unweighted(self):
        pf = self.grid(10, 8)
        for y in range(7): pf.set_blocked((5, y), True)
        for x in range(2, 8): pf.set_blocked((x, 3), x != 2)
        r = pf.find_path((0, 0), (9, 7))
        self.assertTrue(r["ok"])
        self.assertEqual(r["cost"], 10 * bfs_steps(pf, (0, 0), (9, 7)))
        self.assertEqual(len(r["path"]) - 1, bfs_steps(pf, (0, 0), (9, 7)))
    def test_path_is_contiguous_and_unblocked(self):
        pf = self.grid(8, 8); pf.set_diagonal(True)
        for i in range(6): pf.set_blocked((3, i), True)
        r = pf.find_path((0, 7), (7, 0))
        self.assertTrue(r["ok"])
        for a, b in zip(r["path"], r["path"][1:]):
            self.assertLessEqual(max(abs(a[0] - b[0]), abs(a[1] - b[1])), 1)
            self.assertFalse(pf.is_blocked(b))

if __name__ == "__main__": unittest.main()
