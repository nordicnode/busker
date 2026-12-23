# Busker sample-i18n — PROTOTYPE, NOT SHIPPED

Standalone minimal Godot 4 localisation template, trap-free and
UID-free. Local draft only. No publish, no PR. Licence/D1/
provider/clearance/owners gates unchanged; decides none.

## How it works

- `i18n.gd` (`RefCounted`, no autoload): string tables as data
  for five locales (en source, es, fr, de, ja), twelve keys.
  Keys are stable ids, never source text, so rewording English
  never breaks another locale.
- Lookup falls back current locale -> en -> the raw key, and
  records `fallback_keys()` / `missing_keys()` (deduplicated)
  so gaps are visible instead of silent. Two gaps are
  deliberate: fr `quest_complete`, de `settings_volume`.
- `translate(key, args)` fills `{name}` placeholders; a
  missing arg leaves the placeholder visible rather than
  blanking it. `translate_plural(key, count)` picks the
  CLDR-style category per locale (fr 0 and 1 are "one", ja
  has a single form) and injects `{count}`.
- `completeness(locale)` / `missing_in(locale)` report table
  coverage (fr and de are 11/12 by design).
  `validate_tables()` catches structural rot: orphan keys,
  empty forms, plural entries without "other", and
  placeholder sets that differ from the source. Deliberate
  gaps are not validation errors.
- `set_locale` refuses unknown codes changing nothing; the
  same locale is a silent no-op; `locale_changed` fires only
  on a real switch. Locale preference save/load via
  `ConfigFile`, whole-file validated.
- `main.gd` demo: `L` cycles locale (`cycle_locale` InputMap
  = physical L `76`, deadzone 0.5), `1`–`5` pick directly,
  `+`/`-` change the item count so plural forms switch.
  Persists to `user://i18n.cfg`; status renders every string
  plus per-locale completeness.
- Godot's built-in route is `TranslationServer` + `tr()` with
  CSV or `.translation` resources and
  `NOTIFICATION_TRANSLATION_CHANGED` for live re-render. This
  manual table keeps lookup deterministic and testable
  headless; the key/fallback/plural rules carry over.
- Proposed repo home: `cli/godot/sample-i18n/` only.

## Files

| File | Role |
|---|---|
| `project.godot` | Godot 4, cycle_locale InputMap |
| `i18n.gd` | Tables, fallback, plurals, validation, save/load |
| `main.gd` / `main.tscn` | Demo keys, rendered strings |
| `tests/test_sample_i18n.py` | Static shape + simulation |
| `tests/engine_test.gd` | Headless test, **not run locally** |

## Run

```sh
godot --path .   # L cycle, 1-5 pick, +/- items
cp -r . /tmp/sample-i18n && godot --headless --path /tmp/sample-i18n \
  --script res://tests/engine_test.gd   # expect SAMPLE_I18N_PASS
python3 -m unittest discover -s tests -p 'test_*.py'
```

## Blockers / honesty

- GDScript not engine-executed on this VM (no Godot; E1/E2
  owed). Static + Python simulation only; HAL engine run with
  verbatim stdout/stderr needed before any claim.
- Hand-authored scene/project; editor may add `.godot/`/`*.uid`.
- Translations are short UI strings written for the demo, not
  professionally reviewed; no RTL/bidi, gender/context
  variants, date/number/currency formatting, or font fallback
  story. Plural rules cover only the five shipped locales.
