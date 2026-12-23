# Busker headless runner — PROTOTYPE, NOT SHIPPED

One command to run the Godot headless engine tests for all
fifty-nine templates (`../sample-save`, `../sample-settings`,
`../sample-coyote`, `../sample-pause`, `../sample-transition`,
`../sample-inventory`, `../sample-dialogue`, `../sample-remap`,
`../sample-audio`, `../sample-export`, `../sample-state`,
`../sample-health`, `../sample-menu`, `../sample-hud`,
`../sample-mainmenu`, `../sample-gameover`,
`../sample-checkpoint`, `../sample-camera`,
`../sample-enemy`, `../sample-particles`,
`../sample-tilemap`, `../sample-pickup`,
`../sample-parallax`,
`../sample-cutscene`, `../sample-quest`,
`../sample-minimap`, `../sample-shop`,
`../sample-crafting`, `../sample-questlog`,
`../sample-daynight`, `../sample-weather`,
`../sample-levelup`, `../sample-skills`,
`../sample-i18n`, `../sample-access`,
`../sample-gamepad`, `../sample-touch`,
`../sample-tutorial`,
`../sample-achievements`, `../sample-leaderboard`,
`../sample-lobby`, `../sample-chat`,
`../sample-procgen`, `../sample-boss`,
`../sample-stealth`,
`../sample-vehicle`, `../sample-fishing`,
`../sample-farming`, `../sample-cooking`,
`../sample-housing`, `../sample-pet`,
`../sample-weather-effects`, `../sample-dialogue-choice`,
`../sample-rhythm`, `../sample-pathfind`, `../sample-buffs`,
`../sample-cooldown`, `../sample-wave`, `../sample-loot`)
against disposable copies, with
PASS / FAIL / SKIP per template.
Local draft only. No publish, no PR, no engine download/install.
Licence/D1/provider/clearance/owners gates unchanged.

## Run

```sh
cd workspace/busker/headless-runner
python3 run_headless.py            # engine tests, all fifty-nine templates
python3 run_headless.py --static   # + Python unit tests (no engine)
python3 run_headless.py --godot /path/to/godot sample-coyote
GODOT=/path/to/godot python3 run_headless.py --timeout 60
```

Godot lookup: `--godot`, then `$GODOT`, then PATH
(`godot`, `godot4`, `Godot`). Per template it copies
`../<template>` to a temp dir (`--keep` to retain) and runs:

```sh
godot --headless --path <copy> --script res://tests/engine_test.gd
```

PASS requires exit 0 **and** the PASS marker on stdout
(`SAMPLE_SAVE_PASS` / `SAMPLE_SETTINGS_PASS` /
`SAMPLE_COYOTE_PASS` / `SAMPLE_PAUSE_PASS` /
`SAMPLE_TRANSITION_PASS` / `SAMPLE_INVENTORY_PASS` /
`SAMPLE_DIALOGUE_PASS` / `SAMPLE_REMAP_PASS` /
`SAMPLE_AUDIO_PASS` / `SAMPLE_EXPORT_PASS` /
`SAMPLE_STATE_PASS` / `SAMPLE_HEALTH_PASS` /
`SAMPLE_MENU_PASS` / `SAMPLE_HUD_PASS` /
`SAMPLE_MAINMENU_PASS` / `SAMPLE_GAMEOVER_PASS` /
`SAMPLE_CHECKPOINT_PASS` / `SAMPLE_CAMERA_PASS` /
`SAMPLE_ENEMY_PASS` / `SAMPLE_PARTICLES_PASS` /
`SAMPLE_TILEMAP_PASS` / `SAMPLE_PICKUP_PASS` /
`SAMPLE_PARALLAX_PASS` /
`SAMPLE_CUTSCENE_PASS` / `SAMPLE_QUEST_PASS` /
`SAMPLE_MINIMAP_PASS` / `SAMPLE_SHOP_PASS` /
`SAMPLE_CRAFTING_PASS` / `SAMPLE_QUESTLOG_PASS` /
`SAMPLE_DAYNIGHT_PASS` / `SAMPLE_WEATHER_PASS` /
`SAMPLE_LEVELUP_PASS` / `SAMPLE_SKILLS_PASS` /
`SAMPLE_I18N_PASS` / `SAMPLE_ACCESS_PASS` /
`SAMPLE_GAMEPAD_PASS` / `SAMPLE_TOUCH_PASS` /
`SAMPLE_TUTORIAL_PASS` /
`SAMPLE_ACHIEVEMENTS_PASS` / `SAMPLE_LEADERBOARD_PASS` /
`SAMPLE_LOBBY_PASS` / `SAMPLE_CHAT_PASS` /
`SAMPLE_PROCGEN_PASS` / `SAMPLE_BOSS_PASS` /
`SAMPLE_STEALTH_PASS` / `SAMPLE_VEHICLE_PASS` /
`SAMPLE_FISHING_PASS` /
`SAMPLE_FARMING_PASS` / `SAMPLE_COOKING_PASS` /
`SAMPLE_HOUSING_PASS` / `SAMPLE_PET_PASS` /
`SAMPLE_WEATHER_EFFECTS_PASS` /
`SAMPLE_DIALOGUE_CHOICE_PASS` /
`SAMPLE_RHYTHM_PASS` / `SAMPLE_PATHFIND_PASS` /
`SAMPLE_BUFFS_PASS` / `SAMPLE_COOLDOWN_PASS` /
`SAMPLE_WAVE_PASS` / `SAMPLE_LOOT_PASS`) and no FAIL marker.
Verbatim stdout/stderr is always shown — engine warnings are
findings, not noise to hide.

Exit codes: `0` all PASS · `1` any FAIL · `2` setup error ·
`3` no engine found (engine tests SKIP, never fake-PASS).

## Files

| File | Role |
|---|---|
| `run_headless.py` | Runner (Python 3 stdlib only) |
| `tests/test_run_headless.py` | Runner tests via fake-godot stub |

## Local verification (2026-12-23, this VM)

- Runner tests: `python3 -m unittest discover -s tests` → 180 OK
  (SKIP/exit 3, stub PASS all fifty-nine, coyote/pause/transition/
  inventory/dialogue/remap/audio/export/state/health/menu/hud/
  mainmenu/gameover/checkpoint/camera/enemy/particles/tilemap/pickup/parallax/cutscene/quest/minimap/shop/crafting/questlog/daynight/weather/levelup/skills/i18n/access/gamepad/touch/tutorial/achievements/leaderboard/lobby/chat/procgen/boss/stealth/vehicle/fishing/farming/cooking/housing/pet/weather-effects/dialogue-choice/rhythm/pathfind/buffs/cooldown/wave/loot PASS markers,
  coyote/pause/transition/inventory/dialogue/remap/audio/export/
  state/health/menu/hud/mainmenu/gameover/checkpoint/camera/enemy/
  particles/tilemap/pickup/parallax/cutscene/quest/minimap/shop/crafting/questlog/daynight/weather/levelup/skills/i18n/access/gamepad/touch/tutorial/achievements/leaderboard/lobby/chat/procgen/boss/stealth/vehicle/fishing/farming/cooking/housing/pet/weather-effects/dialogue-choice/rhythm/pathfind/buffs/cooldown/wave/loot FAIL-marker-at-exit-0 FAIL,
  coyote/pause/transition/inventory/dialogue/remap/audio/export/
  state/health/menu/hud/mainmenu/gameover/checkpoint/camera/enemy/
  particles/tilemap/pickup/parallax/cutscene/quest/minimap/shop/crafting/questlog/daynight/weather/levelup/skills/i18n/access/gamepad/touch/tutorial/achievements/leaderboard/lobby/chat/procgen/boss/stealth/vehicle/fishing/farming/cooking/housing/pet/weather-effects/dialogue-choice/rhythm/pathfind/buffs/cooldown/wave/loot exit-0-without-marker FAIL,
  stub FAIL, exit-0-without-marker FAIL, timeout FAIL,
  static PASS).
- Real run `--static`: sample-save static PASS (7 tests),
  sample-settings static PASS (7 tests), sample-coyote static
  PASS (10 tests), sample-pause static PASS (10 tests),
  sample-transition static PASS (11 tests), sample-inventory
  static PASS (14 tests), sample-dialogue static PASS
  (11 tests), sample-remap static PASS (14 tests),
  sample-audio static PASS (7 tests), sample-export static
  PASS (8 tests), sample-state static PASS (11 tests),
  sample-health static PASS (10 tests),
  sample-menu static PASS (13 tests), sample-hud static
  PASS (10 tests), sample-mainmenu static PASS (11 tests),
  sample-gameover static PASS (12 tests),
  sample-checkpoint static PASS (14 tests),
  sample-camera static PASS (15 tests),
  sample-enemy static PASS (14 tests),
  sample-particles static PASS (11 tests),
  sample-tilemap static PASS (13 tests),
  sample-pickup static PASS (15 tests),
  sample-parallax static PASS (16 tests),
  sample-cutscene static PASS (13 tests),
  sample-quest static PASS (11 tests),
  sample-minimap static PASS (16 tests),
  sample-shop static PASS (15 tests),
  sample-crafting static PASS (16 tests),
  sample-questlog static PASS (13 tests),
  sample-daynight static PASS (17 tests),
  sample-weather static PASS (14 tests),
  sample-levelup static PASS (12 tests),
  sample-skills static PASS (15 tests),
  sample-i18n static PASS (13 tests),
  sample-access static PASS (13 tests),
  sample-gamepad static PASS (16 tests),
  sample-touch static PASS (16 tests),
  sample-tutorial static PASS (12 tests),
  sample-achievements static PASS (15 tests),
  sample-leaderboard static PASS (13 tests),
  sample-lobby static PASS (16 tests),
  sample-chat static PASS (14 tests),
  sample-procgen static PASS (14 tests),
  sample-boss static PASS (17 tests),
  sample-stealth static PASS (14 tests),
  sample-vehicle static PASS (16 tests),
  sample-fishing static PASS (14 tests),
  sample-farming static PASS (16 tests),
  sample-cooking static PASS (14 tests),
  sample-housing static PASS (15 tests),
  sample-pet static PASS (18 tests),
  sample-weather-effects static PASS (16 tests),
  sample-dialogue-choice static PASS (16 tests),
  sample-rhythm static PASS (17 tests),
  sample-pathfind static PASS (17 tests),
  sample-buffs static PASS (18 tests),
  sample-cooldown static PASS (14 tests),
  sample-wave static PASS (15 tests),
  sample-loot static PASS (16 tests),
  all fifty-nine engine SKIP, overall exit 3 —
  **no Godot binary on this VM**, so engine proof is still owed
  (E1/E2). HAL: run `python3 run_headless.py --static` where
  Godot 4.7.2 lives and report verbatim output + exit code
  (expect `OVERALL PASS`, exit 0).
