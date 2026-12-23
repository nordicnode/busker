extends RefCounted
## Localisation tables + lookup. PROTOTYPE — NOT SHIPPED.
##
## Keys are stable ids, never source text. Lookup falls back
## current locale -> source locale ("en") -> the key itself, and
## records which keys fell back or were missing entirely so gaps
## are visible instead of silent. Two gaps are deliberate in the
## shipped tables (fr quest_complete, de settings_volume) to
## demonstrate fallback and completeness reporting.
##
## Godot's built-in route is TranslationServer + tr() with CSV
## or .translation resources and NOTIFICATION_TRANSLATION_CHANGED;
## this manual table keeps the logic deterministic and testable
## headless. The key/fallback/plural rules carry over unchanged.

signal locale_changed(code: String)

const SOURCE_LOCALE := "en"
const LOCALE_ORDER := ["en", "es", "fr", "de", "ja"]

# locale -> key -> String, or {plural_category: String}.
const TABLES := {
	"en": {
		"menu_title": "Starfall",
		"menu_start": "Start",
		"menu_settings": "Settings",
		"menu_quit": "Quit",
		"hud_score": "Score: {score}",
		"hud_health": "Health: {health}",
		"dialog_greeting": "Hello, {name}!",
		"items_collected": {
			"one": "{count} item collected",
			"other": "{count} items collected",
		},
		"quest_complete": "Quest complete!",
		"pause_resume": "Resume",
		"settings_volume": "Volume",
		"game_over": "Game over",
	},
	"es": {
		"menu_title": "Starfall",
		"menu_start": "Empezar",
		"menu_settings": "Ajustes",
		"menu_quit": "Salir",
		"hud_score": "Puntos: {score}",
		"hud_health": "Salud: {health}",
		"dialog_greeting": "¡Hola, {name}!",
		"items_collected": {
			"one": "{count} objeto recogido",
			"other": "{count} objetos recogidos",
		},
		"quest_complete": "¡Misión completada!",
		"pause_resume": "Reanudar",
		"settings_volume": "Volumen",
		"game_over": "Fin del juego",
	},
	"fr": {
		"menu_title": "Starfall",
		"menu_start": "Commencer",
		"menu_settings": "Paramètres",
		"menu_quit": "Quitter",
		"hud_score": "Score : {score}",
		"hud_health": "Santé : {health}",
		"dialog_greeting": "Bonjour, {name} !",
		"items_collected": {
			"one": "{count} objet ramassé",
			"other": "{count} objets ramassés",
		},
		# quest_complete deliberately untranslated: falls back to en.
		"pause_resume": "Reprendre",
		"settings_volume": "Volume",
		"game_over": "Partie terminée",
	},
	"de": {
		"menu_title": "Starfall",
		"menu_start": "Starten",
		"menu_settings": "Einstellungen",
		"menu_quit": "Beenden",
		"hud_score": "Punkte: {score}",
		"hud_health": "Gesundheit: {health}",
		"dialog_greeting": "Hallo, {name}!",
		"items_collected": {
			"one": "{count} Gegenstand gesammelt",
			"other": "{count} Gegenstände gesammelt",
		},
		"quest_complete": "Quest abgeschlossen!",
		"pause_resume": "Weiter",
		# settings_volume deliberately untranslated: falls back to en.
		"game_over": "Spiel vorbei",
	},
	"ja": {
		"menu_title": "Starfall",
		"menu_start": "スタート",
		"menu_settings": "設定",
		"menu_quit": "終了",
		"hud_score": "スコア: {score}",
		"hud_health": "体力: {health}",
		"dialog_greeting": "こんにちは、{name}！",
		"items_collected": {
			"other": "{count} 個のアイテムを集めた",
		},
		"quest_complete": "クエスト完了！",
		"pause_resume": "再開",
		"settings_volume": "音量",
		"game_over": "ゲームオーバー",
	},
}

var _locale := SOURCE_LOCALE
var _fallback_keys: Array[String] = []
var _missing_keys: Array[String] = []


func locales() -> Array:
	return LOCALE_ORDER.duplicate()


func current_locale() -> String:
	return _locale


func set_locale(code: String) -> int:
	if code not in TABLES:
		return ERR_INVALID_PARAMETER
	if code == _locale:
		return OK
	_locale = code
	locale_changed.emit(code)
	return OK


func cycle_locale() -> String:
	var i: int = LOCALE_ORDER.find(_locale)
	set_locale(String(LOCALE_ORDER[(i + 1) % LOCALE_ORDER.size()]))
	return _locale


## Keys that fell back to the source locale at least once.
func fallback_keys() -> Array[String]:
	return _fallback_keys.duplicate()


## Keys absent from every table (returned as the raw key).
func missing_keys() -> Array[String]:
	return _missing_keys.duplicate()


func translate(key: String, args: Dictionary = {}) -> String:
	var value = _lookup(key)
	if value == null:
		return key
	if value is Dictionary:
		# Plural entry read without a count: use "other".
		value = value.get("other", key)
	return _format(value, args)


func translate_plural(key: String, count: int, args: Dictionary = {}) -> String:
	if count < 0:
		return key
	var value = _lookup(key)
	if value == null:
		return key
	if value is String:
		return _format(value, _with_count(args, count))
	var category: String = plural_category(_locale, count)
	var template: String = value.get(category, value.get("other", key))
	return _format(template, _with_count(args, count))


## CLDR-style category for the shipped locales. French treats
## 0 and 1 as "one"; Japanese has a single form.
static func plural_category(locale: String, count: int) -> String:
	match locale:
		"ja":
			return "other"
		"fr":
			return "one" if count == 0 or count == 1 else "other"
		_:
			return "one" if count == 1 else "other"


## Fraction of source keys present in a locale; -1 if unknown.
func completeness(locale: String) -> float:
	if locale not in TABLES:
		return -1.0
	var source: Dictionary = TABLES[SOURCE_LOCALE]
	var present: int = 0
	for key in source:
		if key in TABLES[locale]:
			present += 1
	return float(present) / float(source.size())


func missing_in(locale: String) -> Array[String]:
	var out: Array[String] = []
	if locale not in TABLES:
		return out
	for key in TABLES[SOURCE_LOCALE]:
		if key not in TABLES[locale]:
			out.append(key)
	out.sort()
	return out


## Structural problems in a table set: orphan keys (not in the
## source), empty/non-string values, plural entries without an
## "other" form, and placeholder sets that differ from the
## source. Deliberate gaps are NOT problems; see missing_in().
static func validate_tables(tables: Dictionary) -> Array[String]:
	var problems: Array[String] = []
	if SOURCE_LOCALE not in tables:
		return ["no source locale"]
	var source: Dictionary = tables[SOURCE_LOCALE]
	for locale in tables:
		for key in tables[locale]:
			if key not in source:
				problems.append("%s: orphan key %s" % [locale, key])
				continue
			var value = tables[locale][key]
			var forms: Array = []
			if value is String:
				forms = [value]
			elif value is Dictionary:
				if "other" not in value:
					problems.append(
						"%s: %s lacks other form" % [locale, key])
				forms = value.values()
			else:
				problems.append("%s: %s not a string" % [locale, key])
				continue
			for form in forms:
				if not (form is String) or form.is_empty():
					problems.append(
						"%s: %s empty form" % [locale, key])
				elif _placeholders(form) != _placeholders_of(source[key]):
					problems.append(
						"%s: %s placeholders differ" % [locale, key])
	problems.sort()
	return problems


func save_locale(path: String) -> int:
	var cfg := ConfigFile.new()
	cfg.set_value("locale", "code", _locale)
	return cfg.save(path)


## Whole-file validated: unknown sections/keys, wrong type, or
## an unknown locale code refuse with the live locale untouched.
func load_locale(path: String) -> int:
	var cfg := ConfigFile.new()
	var err := cfg.load(path)
	if err == ERR_FILE_NOT_FOUND:
		return ERR_FILE_NOT_FOUND
	if err != OK:
		return ERR_INVALID_DATA
	for section in cfg.get_sections():
		if section != "locale":
			return ERR_INVALID_DATA
		for key in cfg.get_section_keys(section):
			if key != "code":
				return ERR_INVALID_DATA
	var code = cfg.get_value("locale", "code", null)
	if not (code is String) or code not in TABLES:
		return ERR_INVALID_DATA
	return set_locale(code)


func _lookup(key: String):
	if key in TABLES[_locale]:
		return TABLES[_locale][key]
	if key in TABLES[SOURCE_LOCALE]:
		if key not in _fallback_keys:
			_fallback_keys.append(key)
		return TABLES[SOURCE_LOCALE][key]
	if key not in _missing_keys:
		_missing_keys.append(key)
	return null


func _with_count(args: Dictionary, count: int) -> Dictionary:
	var merged: Dictionary = args.duplicate()
	if "count" not in merged:
		merged["count"] = count
	return merged


## {name} placeholders; a missing arg leaves the placeholder
## visible rather than silently blanking it.
static func _format(template: String, args: Dictionary) -> String:
	var out: String = template
	for name in args:
		out = out.replace("{%s}" % name, str(args[name]))
	return out


static func _placeholders(template: String) -> Array:
	var found: Dictionary = {}
	var regex: RegEx = RegEx.new()
	regex.compile("\\{([a-z_]+)\\}")
	for m in regex.search_all(template):
		found[m.get_string(1)] = true
	var out: Array = found.keys()
	out.sort()
	return out


static func _placeholders_of(value) -> Array:
	if value is String:
		return _placeholders(value)
	var found: Dictionary = {}
	for form in value.values():
		for name in _placeholders(form):
			found[name] = true
	var out: Array = found.keys()
	out.sort()
	return out
