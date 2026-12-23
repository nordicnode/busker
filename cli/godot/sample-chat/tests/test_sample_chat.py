"""Static shape + Python mirror for sample-chat.

PROTOTYPE — NOT SHIPPED. The mirror replicates chat.gd
rules so behaviour is verified without a Godot binary
(none on this VM; engine proof E1/E2 owed via HAL).
"""
import math
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OK, INVALID, UNAVAILABLE, ALREADY, NOT_FOUND, INVALID_DATA = \
    0, 31, 2, 32, 7, 30  # mirrors only need distinct codes

CHANNELS = ["global", "team", "whisper", "system"]
ACTIVE = ["global", "team", "whisper"]
BLOCKED = ["badword", "spamlink"]
CAP, SLOW, MAX_NAME, MAX_TEXT = 50, 1.0, 16, 200


def name_valid(n):
    return (isinstance(n, str) and n == n.strip()
            and 1 <= len(n) <= MAX_NAME
            and not any(c in n for c in "\n\r\t"))


def text_valid(t):
    return (isinstance(t, str) and 1 <= len(t.strip()) <= MAX_TEXT
            and not any(c in t for c in "\n\r\t"))


class Chat:
    def __init__(self):
        self.history, self.next_seq = [], 1
        self.active, self.filter_on = "global", True
        self.unread = {c: 0 for c in CHANNELS}
        self.muted, self.clock, self.last_post = [], 0.0, {}
        self.log = []

    def is_muted(self, n):
        return any(m.lower() == n.strip().lower()
                   for m in self.muted)

    def advance_time(self, d):
        if not math.isfinite(d) or d < 0:
            return INVALID
        self.clock += d
        return OK

    def _filtered(self, text):
        if not self.filter_on:
            return text
        out = []
        for word in text.split(" "):
            core = word.strip(".,!?;:\"'()[]{}")
            out.append(word.replace(core, "***")
                       if core.lower() in BLOCKED else word)
        return " ".join(out)

    def _append(self, sender, channel, kind, target, text):
        msg = {"seq": self.next_seq, "sender": sender,
               "channel": channel, "kind": kind,
               "target": target,
               "text": self._filtered(text.strip())}
        self.next_seq += 1
        self.history.append(msg)
        while len(self.history) > CAP:
            self.history.pop(0)
        if channel != self.active:
            self.unread[channel] += 1
        self.log.append("posted:%d" % msg["seq"])
        return {"ok": True, "seq": msg["seq"], "error": OK}

    def _gate(self, sender):
        if not name_valid(sender) or sender.lower() == "system":
            return INVALID
        if self.is_muted(sender):
            return UNAVAILABLE
        last = self.last_post.get(sender.lower())
        if last is not None and self.clock - last < SLOW:
            return UNAVAILABLE
        return OK

    def _send(self, sender, channel, kind, target, text):
        gate = self._gate(sender)
        if gate != OK:
            return {"ok": False, "seq": 0, "error": gate}
        self.last_post[sender.lower()] = self.clock
        return self._append(sender, channel, kind, target, text)

    def post(self, sender, channel, text):
        if channel not in ("global", "team") \
                or not text_valid(text):
            return {"ok": False, "seq": 0, "error": INVALID}
        return self._send(sender, channel, "chat", "", text)

    def emote(self, sender, channel, text):
        if channel not in ("global", "team") \
                or not text_valid(text):
            return {"ok": False, "seq": 0, "error": INVALID}
        return self._send(sender, channel, "emote", "", text)

    def whisper(self, sender, target, text):
        if not name_valid(target) \
                or target.lower() in (sender.lower(), "system") \
                or not text_valid(text):
            return {"ok": False, "seq": 0, "error": INVALID}
        return self._send(sender, "whisper", "whisper",
                          target, text)

    def post_system(self, text):
        if not text_valid(text):
            return {"ok": False, "seq": 0, "error": INVALID}
        return self._append("System", "system", "system",
                            "", text)

    def submit(self, sender, raw):
        text = raw.strip()
        if not text or not text_valid(raw):
            return {"ok": False, "seq": 0, "action": "",
                    "error": INVALID}
        if not text.startswith("/"):
            if self.active == "whisper":
                return {"ok": False, "seq": 0, "action": "",
                        "error": UNAVAILABLE}
            r = self.post(sender, self.active, text)
            r["action"] = "post"
            return r
        parts = text.split(" ", 1)
        cmd = parts[0].lower()
        rest = parts[1].strip() if len(parts) > 1 else ""
        if cmd == "/me":
            if self.active == "whisper" or not rest:
                return {"ok": False, "seq": 0,
                        "action": "emote", "error": INVALID}
            r = self.emote(sender, self.active, rest)
            r["action"] = "emote"
            return r
        if cmd == "/w":
            bits = rest.split(" ", 1)
            if len(bits) < 2:
                return {"ok": False, "seq": 0,
                        "action": "whisper", "error": INVALID}
            r = self.whisper(sender, bits[0], bits[1].strip())
            r["action"] = "whisper"
            return r
        if cmd in ("/mute", "/unmute"):
            if not rest or " " in rest:
                return {"ok": False, "seq": 0,
                        "action": cmd[1:], "error": INVALID}
            err = self.mute(rest) if cmd == "/mute" \
                else self.unmute(rest)
            return {"ok": err == OK, "seq": 0,
                    "action": cmd[1:], "error": err}
        if cmd == "/clear":
            if rest:
                return {"ok": False, "seq": 0,
                        "action": "clear", "error": INVALID}
            self.clear_history()
            return {"ok": True, "seq": 0, "action": "clear",
                    "error": OK}
        return {"ok": False, "seq": 0, "action": "",
                "error": INVALID}

    def set_active(self, channel):
        if channel not in ACTIVE:
            return INVALID
        if channel == self.active:
            return OK
        self.active = channel
        self.unread[channel] = 0
        return OK

    def mark_read(self, channel):
        if channel not in CHANNELS:
            return INVALID
        self.unread[channel] = 0
        return OK

    def mute(self, n):
        if not name_valid(n) or n.lower() == "system":
            return INVALID
        if self.is_muted(n):
            return ALREADY
        self.muted.append(n)
        return OK

    def unmute(self, n):
        for i, m in enumerate(self.muted):
            if m.lower() == n.strip().lower():
                del self.muted[i]
                return OK
        return UNAVAILABLE

    def set_filter(self, on):
        self.filter_on = on
        return OK

    def clear_history(self):
        self.history.clear()
        self.unread = {c: 0 for c in CHANNELS}

    def reset(self):
        self.__init__()

    def load_settings_dict(self, data):
        if set(data) - {"filter_on", "active_channel", "muted"}:
            return INVALID_DATA
        f = data.get("filter_on", True)
        a = data.get("active_channel", "global")
        m = data.get("muted", [])
        if not isinstance(f, bool) or a not in ACTIVE \
                or not isinstance(m, list):
            return INVALID_DATA
        seen = set()
        for e in m:
            if not name_valid(e) or e.lower() == "system" \
                    or e.lower() in seen:
                return INVALID_DATA
            seen.add(e.lower())
        self.filter_on, self.active, self.muted = f, a, list(m)
        self.unread[a] = 0
        return OK


class ShapeTests(unittest.TestCase):
    def test_exact_file_set_no_traps(self):
        files = sorted(str(p.relative_to(ROOT))
                       for p in ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(files, [
            "README.md", "chat.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_chat.py"])

    def test_no_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc":
                data = p.read_bytes()
                self.assertNotIn(b"\r\n", data, p)
                self.assertFalse(data.startswith(b"\xef\xbb\xbf"), p)
                self.assertNotIn(b"uid" + b"://", data, p)

    def test_project_inputmap_no_autoload(self):
        text = (ROOT / "project.godot").read_text()
        self.assertIn("config_version=5", text)
        self.assertIn("cycle_channel", text)
        self.assertIn('"physical_keycode":67', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)

    def test_source_shape(self):
        src = (ROOT / "chat.gd").read_text()
        self.assertTrue(src.startswith("extends RefCounted"))
        for token in ['"global", "team", "whisper", "system"',
                      '"badword", "spamlink"',
                      "HISTORY_CAP := 50",
                      "SLOW_SECONDS := 1.0",
                      "signal message_posted",
                      "func submit(", "func load_settings("]:
            self.assertIn(token, src)
        for banned in ["ENet", "WebSocket", "HTTPRequest",
                       "multiplayer."]:
            self.assertNotIn(banned, src)


class MirrorTests(unittest.TestCase):
    def test_defaults_and_post(self):
        c = Chat()
        self.assertEqual((c.active, c.filter_on), ("global", True))
        r = c.post("YOU", "global", "  hello  ")
        self.assertEqual(r, {"ok": True, "seq": 1, "error": OK})
        self.assertEqual(c.history[0]["text"], "hello")
        self.assertEqual(c.unread["global"], 0)

    def test_refusals_unchanged(self):
        c = Chat()
        c.post("YOU", "global", "hi")
        before = (len(c.history), c.next_seq, dict(c.unread))
        for r in [c.post("", "global", "x"),
                  c.post("System", "global", "x"),
                  c.post("YOU", "system", "x"),
                  c.post("YOU", "moon", "x"),
                  c.post("YOU", "global", "   "),
                  c.post("YOU", "global", "x" * 201),
                  c.post("YOU", "global", "a\nb"),
                  c.whisper("YOU", "YOU", "x"),
                  c.post_system("")]:
            self.assertFalse(r["ok"], r)
        self.assertEqual(
            (len(c.history), c.next_seq, dict(c.unread)), before)

    def test_slow_mode(self):
        c = Chat()
        self.assertTrue(c.post("YOU", "global", "one")["ok"])
        r = c.post("YOU", "global", "two")
        self.assertEqual(r["error"], UNAVAILABLE)
        self.assertTrue(c.post("Ada", "global", "hi")["ok"])
        self.assertEqual(c.advance_time(-1), INVALID)
        self.assertEqual(c.advance_time(float("nan")), INVALID)
        c.advance_time(0.5)
        self.assertFalse(c.post("YOU", "global", "two")["ok"])
        c.advance_time(0.5)
        self.assertTrue(c.post("YOU", "global", "two")["ok"])
        # System exempt from slow mode.
        self.assertTrue(c.post_system("a")["ok"])
        self.assertTrue(c.post_system("b")["ok"])

    def test_filter(self):
        c = Chat()
        c.post("YOU", "global", "that Badword, and spamlink!")
        self.assertEqual(c.history[0]["text"],
                         "that ***, and ***!")
        c.advance_time(1)
        c.set_filter(False)
        c.post("YOU", "global", "badword plain")
        self.assertEqual(c.history[1]["text"], "badword plain")
        # Toggling never rewrites history.
        c.set_filter(True)
        self.assertEqual(c.history[1]["text"], "badword plain")

    def test_unread_and_active(self):
        c = Chat()
        c.post("Ada", "team", "push")
        c.post_system("round starts")
        c.advance_time(1)
        c.whisper("Ada", "YOU", "psst")
        self.assertEqual((c.unread["team"], c.unread["system"],
                          c.unread["whisper"]), (1, 1, 1))
        self.assertEqual(c.set_active("system"), INVALID)
        self.assertEqual(c.set_active("team"), OK)
        self.assertEqual(c.unread["team"], 0)
        c.advance_time(1)
        c.post("Ada", "team", "again")  # active: no unread
        self.assertEqual(c.unread["team"], 0)
        self.assertEqual(c.mark_read("moon"), INVALID)
        self.assertEqual(c.mark_read("system"), OK)
        self.assertEqual(c.unread["system"], 0)

    def test_mute(self):
        c = Chat()
        self.assertEqual(c.mute("System"), INVALID)
        self.assertEqual(c.mute("Ada"), OK)
        self.assertEqual(c.mute("ada"), ALREADY)
        self.assertEqual(c.post("Ada", "global", "hi")["error"],
                         UNAVAILABLE)
        self.assertEqual(len(c.history), 0)
        self.assertEqual(c.unmute("Grace"), UNAVAILABLE)
        self.assertEqual(c.unmute("ADA"), OK)
        self.assertTrue(c.post("Ada", "global", "hi")["ok"])

    def test_commands(self):
        c = Chat()
        self.assertEqual(c.submit("YOU", "hello")["action"],
                         "post")
        c.advance_time(1)
        r = c.submit("YOU", "/me waves")
        self.assertEqual((r["action"], c.history[-1]["kind"]),
                         ("emote", "emote"))
        c.advance_time(1)
        r = c.submit("YOU", "/w Ada secret")
        self.assertEqual(c.history[-1]["target"], "Ada")
        self.assertEqual(c.submit("YOU", "/mute Ada")["action"],
                         "mute")
        self.assertTrue(c.is_muted("Ada"))
        self.assertEqual(c.submit("YOU", "/unmute Ada")["ok"],
                         True)
        for bad in ["/dance", "/w Ada", "/me", "/mute",
                    "/mute A B", "/clear now", ""]:
            self.assertFalse(c.submit("YOU", bad)["ok"], bad)
        self.assertTrue(c.submit("YOU", "/clear")["ok"])
        self.assertEqual(len(c.history), 0)
        # Seq survives clear.
        c.advance_time(1)
        self.assertGreater(c.post("YOU", "global", "x")["seq"], 3)
        # Plain text with whisper active refused.
        c.set_active("whisper")
        c.advance_time(1)
        self.assertEqual(c.submit("YOU", "hello")["error"],
                         UNAVAILABLE)

    def test_history_cap(self):
        c = Chat()
        for i in range(55):
            c.post_system("m%d" % i)
        self.assertEqual(len(c.history), CAP)
        self.assertEqual(c.history[0]["seq"], 6)
        self.assertEqual(c.history[-1]["text"], "m54")

    def test_settings_validation(self):
        c = Chat()
        c.post("Ada", "team", "push")
        self.assertEqual(c.load_settings_dict(
            {"filter_on": False, "active_channel": "team",
             "muted": ["Ada"]}), OK)
        self.assertEqual((c.filter_on, c.active, c.muted),
                         (False, "team", ["Ada"]))
        self.assertEqual(c.unread["team"], 0)
        self.assertEqual(len(c.history), 1)  # history kept
        for bad in [{"filter_on": "yes"},
                    {"active_channel": "system"},
                    {"muted": ["Ada", "ada"]},
                    {"muted": ["System"]},
                    {"muted": "Ada"},
                    {"extra": 1}]:
            self.assertEqual(c.load_settings_dict(bad),
                             INVALID_DATA, bad)
            self.assertEqual(c.muted, ["Ada"])

    def test_reset(self):
        c = Chat()
        c.post("YOU", "global", "hi")
        c.mute("Ada")
        c.set_filter(False)
        c.reset()
        self.assertEqual((len(c.history), c.muted, c.filter_on,
                          c.active), (0, [], True, "global"))
        self.assertEqual(c.post("YOU", "global", "hi")["seq"], 1)


if __name__ == "__main__":
    unittest.main()
