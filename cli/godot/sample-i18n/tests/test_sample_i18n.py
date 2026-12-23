import pathlib, re, unittest
ROOT = pathlib.Path(__file__).resolve().parent.parent
OK, INVALID, NOT_FOUND, INVALID_DATA = 0, 1, 3, 4
ORDER = ["en", "es", "fr", "de", "ja"]
# Mirror of i18n.gd TABLES; test_translations_in_source ties
# every value below to the shipped GDScript text.
TABLES = {
    "en": {
        "menu_title": "Starfall", "menu_start": "Start",
        "menu_settings": "Settings", "menu_quit": "Quit",
        "hud_score": "Score: {score}",
        "hud_health": "Health: {health}",
        "dialog_greeting": "Hello, {name}!",
        "items_collected": {"one": "{count} item collected",
                            "other": "{count} items collected"},
        "quest_complete": "Quest complete!",
        "pause_resume": "Resume", "settings_volume": "Volume",
        "game_over": "Game over",
    },
    "es": {
        "menu_title": "Starfall", "menu_start": "Empezar",
        "menu_settings": "Ajustes", "menu_quit": "Salir",
        "hud_score": "Puntos: {score}",
        "hud_health": "Salud: {health}",
        "dialog_greeting": "¡Hola, {name}!",
        "items_collected": {"one": "{count} objeto recogido",
                            "other": "{count} objetos recogidos"},
        "quest_complete": "¡Misión completada!",
        "pause_resume": "Reanudar", "settings_volume": "Volumen",
        "game_over": "Fin del juego",
    },
    "fr": {
        "menu_title": "Starfall", "menu_start": "Commencer",
        "menu_settings": "Paramètres", "menu_quit": "Quitter",
        "hud_score": "Score : {score}",
        "hud_health": "Santé : {health}",
        "dialog_greeting": "Bonjour, {name} !",
        "items_collected": {"one": "{count} objet ramassé",
                            "other": "{count} objets ramassés"},
        "pause_resume": "Reprendre", "settings_volume": "Volume",
        "game_over": "Partie terminée",
    },
    "de": {
        "menu_title": "Starfall", "menu_start": "Starten",
        "menu_settings": "Einstellungen", "menu_quit": "Beenden",
        "hud_score": "Punkte: {score}",
        "hud_health": "Gesundheit: {health}",
        "dialog_greeting": "Hallo, {name}!",
        "items_collected": {
            "one": "{count} Gegenstand gesammelt",
            "other": "{count} Gegenstände gesammelt"},
        "quest_complete": "Quest abgeschlossen!",
        "pause_resume": "Weiter", "game_over": "Spiel vorbei",
    },
    "ja": {
        "menu_title": "Starfall", "menu_start": "スタート",
        "menu_settings": "設定", "menu_quit": "終了",
        "hud_score": "スコア: {score}",
        "hud_health": "体力: {health}",
        "dialog_greeting": "こんにちは、{name}！",
        "items_collected": {"other": "{count} 個のアイテムを集めた"},
        "quest_complete": "クエスト完了！",
        "pause_resume": "再開", "settings_volume": "音量",
        "game_over": "ゲームオーバー",
    },
}

def placeholders(template):
    return sorted(set(re.findall(r"\{([a-z_]+)\}", template)))

def placeholders_of(value):
    if isinstance(value, str):
        return placeholders(value)
    return sorted({p for f in value.values()
                   for p in placeholders(f)})

def validate(tables):
    problems = []
    if "en" not in tables:
        return ["no source locale"]
    source = tables["en"]
    for locale, table in tables.items():
        for key, value in table.items():
            if key not in source:
                problems.append(f"{locale}: orphan key {key}")
                continue
            if isinstance(value, str):
                forms = [value]
            elif isinstance(value, dict):
                if "other" not in value:
                    problems.append(f"{locale}: {key} lacks other form")
                forms = list(value.values())
            else:
                problems.append(f"{locale}: {key} not a string")
                continue
            for form in forms:
                if not isinstance(form, str) or not form:
                    problems.append(f"{locale}: {key} empty form")
                elif placeholders(form) != placeholders_of(source[key]):
                    problems.append(
                        f"{locale}: {key} placeholders differ")
    return sorted(problems)

class I18n:
    def __init__(self):
        self.locale = "en"
        self.fallback, self.missing, self.events = [], [], []
    def set_locale(self, code):
        if code not in TABLES:
            return INVALID
        if code == self.locale:
            return OK
        self.locale = code
        self.events.append(code)
        return OK
    def cycle(self):
        i = ORDER.index(self.locale)
        self.set_locale(ORDER[(i + 1) % len(ORDER)])
        return self.locale
    def _lookup(self, key):
        if key in TABLES[self.locale]:
            return TABLES[self.locale][key]
        if key in TABLES["en"]:
            if key not in self.fallback:
                self.fallback.append(key)
            return TABLES["en"][key]
        if key not in self.missing:
            self.missing.append(key)
        return None
    @staticmethod
    def _format(template, args):
        for name, value in args.items():
            template = template.replace("{%s}" % name, str(value))
        return template
    def translate(self, key, args=None):
        value = self._lookup(key)
        if value is None:
            return key
        if isinstance(value, dict):
            value = value.get("other", key)
        return self._format(value, args or {})
    @staticmethod
    def category(locale, count):
        if locale == "ja":
            return "other"
        if locale == "fr":
            return "one" if count in (0, 1) else "other"
        return "one" if count == 1 else "other"
    def translate_plural(self, key, count, args=None):
        if count < 0:
            return key
        value = self._lookup(key)
        if value is None:
            return key
        merged = dict(args or {})
        merged.setdefault("count", count)
        if isinstance(value, str):
            return self._format(value, merged)
        cat = self.category(self.locale, count)
        return self._format(value.get(cat, value.get("other", key)),
                            merged)
    def completeness(self, locale):
        if locale not in TABLES:
            return -1.0
        source = TABLES["en"]
        return sum(k in TABLES[locale] for k in source) / len(source)
    def missing_in(self, locale):
        if locale not in TABLES:
            return []
        return sorted(k for k in TABLES["en"]
                      if k not in TABLES[locale])
    def load_dict(self, data):
        if data is None:
            return NOT_FOUND
        if set(data) - {"locale"}:
            return INVALID_DATA
        section = data.get("locale", {})
        if set(section) - {"code"}:
            return INVALID_DATA
        code = section.get("code")
        if not isinstance(code, str) or code not in TABLES:
            return INVALID_DATA
        return self.set_locale(code)

def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")

class TestShape(unittest.TestCase):
    def test_exact_file_set(self):
        found = sorted(str(p.relative_to(ROOT)) for p in ROOT.rglob("*")
                       if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
        self.assertEqual(found, [
            "README.md", "i18n.gd", "main.gd", "main.tscn",
            "project.godot", "tests/engine_test.gd",
            "tests/test_sample_i18n.py"])
    def test_no_traps_uid_crlf_bom(self):
        for p in ROOT.rglob("*"):
            if not p.is_file() or "__pycache__" in p.parts \
                    or p.suffix == ".pyc":
                continue
            self.assertNotIn(p.name, {".env", "secret.gd"}, p)
            b = p.read_bytes()
            self.assertNotIn(b"uid" + b"://", b, p)
            self.assertNotIn(b"\r\n", b, p)
            self.assertFalse(b.startswith(b"\xef\xbb\xbf"), p)
    def test_project_shape(self):
        text = read("project.godot")
        self.assertIn("config_version=5", text)
        self.assertIn('"physical_keycode":76', text)
        self.assertIn('"deadzone": 0.5', text)
        self.assertNotIn("[autoload]", text)
    def test_i18n_shape(self):
        text = read("i18n.gd")
        for needle in ["extends RefCounted", "signal locale_changed",
                       "func translate(", "func translate_plural(",
                       "static func plural_category(",
                       "func completeness(", "func missing_in(",
                       "static func validate_tables(",
                       "deliberately untranslated",
                       "TranslationServer"]:
            self.assertIn(needle, text)
    def test_main_shape(self):
        text = read("main.gd")
        for needle in ['"cycle_locale"', "user://i18n.cfg",
                       "translate_plural", "completeness"]:
            self.assertIn(needle, text)
        self.assertIn('path="res://main.gd"', read("main.tscn"))
    def test_translations_in_source(self):
        text = read("i18n.gd")
        for locale, table in TABLES.items():
            for key, value in table.items():
                forms = [value] if isinstance(value, str) \
                    else list(value.values())
                for form in forms:
                    self.assertIn(form, text, (locale, key))
        # Deliberate gaps really are gaps in the source tables:
        # each gap key appears once fewer than the locale count
        # would suggest (en + 3 translated locales).
        self.assertEqual(text.count('"quest_complete":'), 4)
        self.assertEqual(text.count('"settings_volume":'), 4)

class TestMirror(unittest.TestCase):
    def test_lookup_and_placeholder(self):
        t = I18n()
        self.assertEqual(t.translate("menu_start"), "Start")
        self.assertEqual(t.translate("dialog_greeting", {"name": "Ada"}),
                         "Hello, Ada!")
        self.assertEqual(t.translate("dialog_greeting"),
                         "Hello, {name}!")
        self.assertEqual(t.translate("hud_score", {"score": 5}),
                         "Score: 5")
    def test_set_locale_refusals_and_cycle(self):
        t = I18n()
        self.assertEqual(t.set_locale("xx"), INVALID)
        self.assertEqual((t.locale, t.events), ("en", []))
        self.assertEqual(t.set_locale("en"), OK)
        self.assertEqual(t.events, [])
        self.assertEqual([t.cycle() for _ in range(5)],
                         ["es", "fr", "de", "ja", "en"])
        self.assertEqual(t.events, ["es", "fr", "de", "ja", "en"])
    def test_fallback_and_missing_recorded_once(self):
        t = I18n()
        t.set_locale("fr")
        self.assertEqual(t.translate("quest_complete"),
                         "Quest complete!")
        t.translate("quest_complete")
        self.assertEqual(t.fallback, ["quest_complete"])
        t.set_locale("de")
        self.assertEqual(t.translate("settings_volume"), "Volume")
        self.assertEqual(t.fallback,
                         ["quest_complete", "settings_volume"])
        self.assertEqual(t.translate("nope"), "nope")
        t.translate("nope")
        self.assertEqual(t.missing, ["nope"])
    def test_plural_categories(self):
        cases = [("en", 0, "other"), ("en", 1, "one"),
                 ("es", 1, "one"), ("de", 2, "other"),
                 ("fr", 0, "one"), ("fr", 1, "one"),
                 ("fr", 2, "other"), ("ja", 1, "other"),
                 ("ja", 0, "other")]
        for locale, count, cat in cases:
            self.assertEqual(I18n.category(locale, count), cat,
                             (locale, count))
        t = I18n()
        t.set_locale("fr")
        self.assertEqual(t.translate_plural("items_collected", 0),
                         "0 objet ramassé")
        t.set_locale("ja")
        self.assertEqual(t.translate_plural("items_collected", 1),
                         "1 個のアイテムを集めた")
        self.assertEqual(t.translate_plural("items_collected", -1),
                         "items_collected")
        self.assertEqual(t.translate_plural("menu_start", 2), "スタート")
    def test_completeness_and_missing_in(self):
        t = I18n()
        self.assertEqual(t.completeness("en"), 1.0)
        self.assertEqual(t.completeness("es"), 1.0)
        self.assertAlmostEqual(t.completeness("fr"), 11 / 12)
        self.assertAlmostEqual(t.completeness("de"), 11 / 12)
        self.assertEqual(t.missing_in("fr"), ["quest_complete"])
        self.assertEqual(t.missing_in("de"), ["settings_volume"])
        self.assertEqual(t.completeness("xx"), -1.0)
        self.assertEqual(t.missing_in("xx"), [])
    def test_validate_tables(self):
        self.assertEqual(validate(TABLES), [])
        import copy
        bad = copy.deepcopy(TABLES)
        bad["es"]["orphan_key"] = "x"
        bad["fr"]["hud_score"] = "Score"
        bad["ja"]["items_collected"] = {"one": "{count}"}
        bad["de"]["menu_quit"] = ""
        self.assertEqual(validate(bad), [
            "de: menu_quit empty form",
            "es: orphan key orphan_key",
            "fr: hud_score placeholders differ",
            "ja: items_collected lacks other form"])
        self.assertEqual(validate({}), ["no source locale"])
    def test_load_validation(self):
        t = I18n()
        t.set_locale("es")
        self.assertEqual(t.load_dict(None), NOT_FOUND)
        for bad in [{"locale": {"code": "xx"}},
                    {"locale": {"code": 3}},
                    {"locale": {}},
                    {"locale": {"code": "fr", "extra": 1}},
                    {"other": {"code": "fr"}}]:
            self.assertEqual(t.load_dict(bad), INVALID_DATA, bad)
            self.assertEqual(t.locale, "es")
        self.assertEqual(t.load_dict({"locale": {"code": "ja"}}), OK)
        self.assertEqual(t.locale, "ja")

if __name__ == "__main__":
    unittest.main()
