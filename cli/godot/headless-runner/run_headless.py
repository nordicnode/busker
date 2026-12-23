#!/usr/bin/env python3
"""Busker headless runner — PROTOTYPE, NOT SHIPPED.

Runs the Godot headless engine tests for the sample-save,
sample-settings, sample-coyote, sample-pause,
sample-transition, sample-inventory, sample-dialogue,
sample-remap, sample-audio, sample-export,
sample-state, sample-health, sample-menu,
sample-hud, sample-mainmenu, sample-gameover,
sample-checkpoint, sample-camera, sample-enemy,
sample-particles, sample-tilemap, sample-pickup,
sample-parallax, sample-cutscene, sample-quest,
sample-minimap, sample-shop,
sample-crafting, sample-questlog,
sample-daynight, sample-weather, sample-levelup,
sample-skills, sample-i18n, sample-access,
sample-gamepad, sample-touch, sample-tutorial,
sample-achievements, sample-leaderboard,
sample-lobby, sample-chat, sample-procgen,
sample-boss, sample-stealth,
sample-vehicle, sample-fishing,
sample-farming, sample-cooking,
sample-housing, sample-pet,
sample-weather-effects, sample-dialogue-choice,
sample-rhythm, sample-pathfind, sample-buffs,
sample-cooldown, sample-wave and sample-loot templates against disposable copies, and
reports PASS / FAIL / SKIP per template. No engine
is downloaded or installed; if no Godot binary is found the
engine tests SKIP (exit 3) rather than pretending to pass.

Usage:
    python3 run_headless.py [--godot PATH] [--timeout SECONDS]
                            [--static] [--keep] [TEMPLATE ...]

Templates default to all fifty-nine: sample-save sample-settings
sample-coyote sample-pause sample-transition sample-inventory
sample-dialogue sample-remap sample-audio sample-export
sample-state sample-health sample-menu sample-hud
sample-mainmenu sample-gameover sample-checkpoint sample-camera
sample-enemy sample-particles sample-tilemap sample-pickup
sample-parallax sample-cutscene sample-quest
sample-minimap sample-shop sample-crafting
sample-questlog sample-daynight sample-weather sample-levelup
sample-skills sample-i18n sample-access
sample-gamepad sample-touch sample-tutorial sample-achievements
sample-leaderboard sample-lobby sample-chat sample-procgen
sample-boss sample-stealth sample-vehicle sample-fishing
sample-farming sample-cooking sample-housing sample-pet
sample-weather-effects sample-dialogue-choice
sample-rhythm sample-pathfind sample-buffs
sample-cooldown sample-wave sample-loot.
--static also runs each template's Python unit tests (no engine).

Godot lookup order: --godot, $GODOT, then PATH names
godot, godot4, Godot.

Per template the runner copies ../<template> to a temp dir and runs:
    godot --headless --path <copy> --script res://tests/engine_test.gd
PASS requires exit 0 AND the template's PASS marker on stdout
(SAMPLE_SAVE_PASS / SAMPLE_SETTINGS_PASS / SAMPLE_COYOTE_PASS /
SAMPLE_PAUSE_PASS / SAMPLE_TRANSITION_PASS /
SAMPLE_INVENTORY_PASS / SAMPLE_DIALOGUE_PASS /
SAMPLE_REMAP_PASS / SAMPLE_AUDIO_PASS /
SAMPLE_EXPORT_PASS / SAMPLE_STATE_PASS /
SAMPLE_HEALTH_PASS / SAMPLE_MENU_PASS / SAMPLE_HUD_PASS /
SAMPLE_MAINMENU_PASS / SAMPLE_GAMEOVER_PASS /
SAMPLE_CHECKPOINT_PASS / SAMPLE_CAMERA_PASS /
SAMPLE_ENEMY_PASS / SAMPLE_PARTICLES_PASS /
SAMPLE_TILEMAP_PASS / SAMPLE_PICKUP_PASS /
SAMPLE_PARALLAX_PASS / SAMPLE_CUTSCENE_PASS /
SAMPLE_QUEST_PASS / SAMPLE_MINIMAP_PASS /
SAMPLE_SHOP_PASS / SAMPLE_CRAFTING_PASS /
SAMPLE_QUESTLOG_PASS / SAMPLE_DAYNIGHT_PASS /
SAMPLE_WEATHER_PASS / SAMPLE_LEVELUP_PASS /
SAMPLE_SKILLS_PASS / SAMPLE_I18N_PASS /
SAMPLE_ACCESS_PASS / SAMPLE_GAMEPAD_PASS /
SAMPLE_TOUCH_PASS / SAMPLE_TUTORIAL_PASS /
SAMPLE_ACHIEVEMENTS_PASS / SAMPLE_LEADERBOARD_PASS /
SAMPLE_LOBBY_PASS / SAMPLE_CHAT_PASS / SAMPLE_PROCGEN_PASS /
SAMPLE_BOSS_PASS / SAMPLE_STEALTH_PASS /
SAMPLE_VEHICLE_PASS / SAMPLE_FISHING_PASS /
SAMPLE_FARMING_PASS / SAMPLE_COOKING_PASS /
SAMPLE_HOUSING_PASS / SAMPLE_PET_PASS /
SAMPLE_WEATHER_EFFECTS_PASS /
SAMPLE_DIALOGUE_CHOICE_PASS /
SAMPLE_RHYTHM_PASS / SAMPLE_PATHFIND_PASS /
SAMPLE_BUFFS_PASS / SAMPLE_COOLDOWN_PASS /
SAMPLE_WAVE_PASS / SAMPLE_LOOT_PASS)
and no FAIL marker.
Anything else is FAIL, with verbatim stdout/stderr shown.

Exit codes: 0 all PASS, 1 any FAIL, 2 usage/setup error,
3 no engine found (all engine tests SKIP).
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BUSKER = HERE.parent

TEMPLATES = {
    "sample-save": "SAMPLE_SAVE_PASS",
    "sample-settings": "SAMPLE_SETTINGS_PASS",
    "sample-coyote": "SAMPLE_COYOTE_PASS",
    "sample-pause": "SAMPLE_PAUSE_PASS",
    "sample-transition": "SAMPLE_TRANSITION_PASS",
    "sample-inventory": "SAMPLE_INVENTORY_PASS",
    "sample-dialogue": "SAMPLE_DIALOGUE_PASS",
    "sample-remap": "SAMPLE_REMAP_PASS",
    "sample-audio": "SAMPLE_AUDIO_PASS",
    "sample-export": "SAMPLE_EXPORT_PASS",
    "sample-state": "SAMPLE_STATE_PASS",
    "sample-health": "SAMPLE_HEALTH_PASS",
    "sample-menu": "SAMPLE_MENU_PASS",
    "sample-hud": "SAMPLE_HUD_PASS",
    "sample-mainmenu": "SAMPLE_MAINMENU_PASS",
    "sample-gameover": "SAMPLE_GAMEOVER_PASS",
    "sample-checkpoint": "SAMPLE_CHECKPOINT_PASS",
    "sample-camera": "SAMPLE_CAMERA_PASS",
    "sample-enemy": "SAMPLE_ENEMY_PASS",
    "sample-particles": "SAMPLE_PARTICLES_PASS",
    "sample-tilemap": "SAMPLE_TILEMAP_PASS",
    "sample-pickup": "SAMPLE_PICKUP_PASS",
    "sample-parallax": "SAMPLE_PARALLAX_PASS",
    "sample-cutscene": "SAMPLE_CUTSCENE_PASS",
    "sample-quest": "SAMPLE_QUEST_PASS",
    "sample-minimap": "SAMPLE_MINIMAP_PASS",
    "sample-shop": "SAMPLE_SHOP_PASS",
    "sample-crafting": "SAMPLE_CRAFTING_PASS",
    "sample-questlog": "SAMPLE_QUESTLOG_PASS",
    "sample-daynight": "SAMPLE_DAYNIGHT_PASS",
    "sample-weather": "SAMPLE_WEATHER_PASS",
    "sample-levelup": "SAMPLE_LEVELUP_PASS",
    "sample-skills": "SAMPLE_SKILLS_PASS",
    "sample-i18n": "SAMPLE_I18N_PASS",
    "sample-access": "SAMPLE_ACCESS_PASS",
    "sample-gamepad": "SAMPLE_GAMEPAD_PASS",
    "sample-touch": "SAMPLE_TOUCH_PASS",
    "sample-tutorial": "SAMPLE_TUTORIAL_PASS",
    "sample-achievements": "SAMPLE_ACHIEVEMENTS_PASS",
    "sample-leaderboard": "SAMPLE_LEADERBOARD_PASS",
    "sample-lobby": "SAMPLE_LOBBY_PASS",
    "sample-chat": "SAMPLE_CHAT_PASS",
    "sample-procgen": "SAMPLE_PROCGEN_PASS",
    "sample-boss": "SAMPLE_BOSS_PASS",
    "sample-stealth": "SAMPLE_STEALTH_PASS",
    "sample-vehicle": "SAMPLE_VEHICLE_PASS",
    "sample-fishing": "SAMPLE_FISHING_PASS",
    "sample-farming": "SAMPLE_FARMING_PASS",
    "sample-cooking": "SAMPLE_COOKING_PASS",
    "sample-housing": "SAMPLE_HOUSING_PASS",
    "sample-pet": "SAMPLE_PET_PASS",
    "sample-weather-effects": "SAMPLE_WEATHER_EFFECTS_PASS",
    "sample-dialogue-choice": "SAMPLE_DIALOGUE_CHOICE_PASS",
    "sample-rhythm": "SAMPLE_RHYTHM_PASS",
    "sample-pathfind": "SAMPLE_PATHFIND_PASS",
    "sample-buffs": "SAMPLE_BUFFS_PASS",
    "sample-cooldown": "SAMPLE_COOLDOWN_PASS",
    "sample-wave": "SAMPLE_WAVE_PASS",
    "sample-loot": "SAMPLE_LOOT_PASS",
}
FAIL_MARKERS = ("SAMPLE_SAVE_FAIL", "SAMPLE_SETTINGS_FAIL",
                "SAMPLE_COYOTE_FAIL", "SAMPLE_PAUSE_FAIL",
                "SAMPLE_TRANSITION_FAIL", "SAMPLE_INVENTORY_FAIL",
                "SAMPLE_DIALOGUE_FAIL", "SAMPLE_REMAP_FAIL",
                "SAMPLE_AUDIO_FAIL", "SAMPLE_EXPORT_FAIL",
                "SAMPLE_STATE_FAIL", "SAMPLE_HEALTH_FAIL",
                "SAMPLE_MENU_FAIL", "SAMPLE_HUD_FAIL",
                "SAMPLE_MAINMENU_FAIL", "SAMPLE_GAMEOVER_FAIL",
                "SAMPLE_CHECKPOINT_FAIL", "SAMPLE_CAMERA_FAIL",
                "SAMPLE_ENEMY_FAIL", "SAMPLE_PARTICLES_FAIL",
                "SAMPLE_TILEMAP_FAIL", "SAMPLE_PICKUP_FAIL",
                "SAMPLE_PARALLAX_FAIL", "SAMPLE_CUTSCENE_FAIL",
                "SAMPLE_QUEST_FAIL", "SAMPLE_MINIMAP_FAIL",
                "SAMPLE_SHOP_FAIL", "SAMPLE_CRAFTING_FAIL",
                "SAMPLE_QUESTLOG_FAIL", "SAMPLE_DAYNIGHT_FAIL",
                "SAMPLE_WEATHER_FAIL", "SAMPLE_LEVELUP_FAIL",
                "SAMPLE_SKILLS_FAIL", "SAMPLE_I18N_FAIL",
                "SAMPLE_ACCESS_FAIL",
                "SAMPLE_GAMEPAD_FAIL", "SAMPLE_TOUCH_FAIL",
                "SAMPLE_TUTORIAL_FAIL",
                "SAMPLE_ACHIEVEMENTS_FAIL",
                "SAMPLE_LEADERBOARD_FAIL",
                "SAMPLE_LOBBY_FAIL", "SAMPLE_CHAT_FAIL",
                "SAMPLE_PROCGEN_FAIL", "SAMPLE_BOSS_FAIL",
                "SAMPLE_STEALTH_FAIL",
                "SAMPLE_VEHICLE_FAIL",
                "SAMPLE_FISHING_FAIL",
                "SAMPLE_FARMING_FAIL",
                "SAMPLE_COOKING_FAIL",
                "SAMPLE_HOUSING_FAIL",
                "SAMPLE_PET_FAIL",
                "SAMPLE_WEATHER_EFFECTS_FAIL",
                "SAMPLE_DIALOGUE_CHOICE_FAIL",
                "SAMPLE_RHYTHM_FAIL",
                "SAMPLE_PATHFIND_FAIL",
                "SAMPLE_BUFFS_FAIL",
                "SAMPLE_COOLDOWN_FAIL",
                "SAMPLE_WAVE_FAIL",
                "SAMPLE_LOOT_FAIL")
GODOT_NAMES = ("godot", "godot4", "Godot")


def find_godot(explicit: str | None) -> str | None:
    if explicit:
        return explicit if shutil.which(explicit) or Path(explicit).is_file() else None
    env = os.environ.get("GODOT")
    if env:
        return env if shutil.which(env) or Path(env).is_file() else None
    for name in GODOT_NAMES:
        found = shutil.which(name)
        if found:
            return found
    return None


def run_engine_test(godot: str, template: str, timeout: float,
                    keep: bool) -> tuple[str, str]:
    """Return (verdict, detail). Verdict: PASS or FAIL."""
    src = BUSKER / template
    marker = TEMPLATES[template]
    tmp = Path(tempfile.mkdtemp(prefix=f"busker-{template}-"))
    copy = tmp / template
    try:
        shutil.copytree(src, copy,
                        ignore=shutil.ignore_patterns("__pycache__", ".godot",
                                                      "*.pyc"))
        cmd = [godot, "--headless", "--path", str(copy),
               "--script", "res://tests/engine_test.gd"]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True,
                                  timeout=timeout)
        except subprocess.TimeoutExpired as exc:
            out = (exc.stdout or b"").decode(errors="replace") \
                if isinstance(exc.stdout, bytes) else (exc.stdout or "")
            err = (exc.stderr or b"").decode(errors="replace") \
                if isinstance(exc.stderr, bytes) else (exc.stderr or "")
            return "FAIL", (f"timeout after {timeout}s\n"
                            f"--- stdout ---\n{out}\n--- stderr ---\n{err}")
        detail = (f"cmd: {' '.join(cmd)}\nexit: {proc.returncode}\n"
                  f"--- stdout ---\n{proc.stdout}"
                  f"--- stderr ---\n{proc.stderr}")
        if proc.returncode != 0:
            return "FAIL", detail
        if marker not in proc.stdout:
            return "FAIL", detail + f"(PASS marker {marker} missing)\n"
        if any(m in proc.stdout for m in FAIL_MARKERS):
            return "FAIL", detail + "(FAIL marker present)\n"
        return "PASS", detail
    finally:
        if keep:
            print(f"kept copy: {copy}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)


def run_static_tests(template: str, timeout: float) -> tuple[str, str]:
    src = BUSKER / template
    cmd = [sys.executable, "-m", "unittest", "discover",
           "-s", "tests", "-p", "test_*.py"]
    try:
        proc = subprocess.run(cmd, cwd=src, capture_output=True,
                              text=True, timeout=timeout,
                              env={**os.environ,
                                   "PYTHONDONTWRITEBYTECODE": "1"})
    except subprocess.TimeoutExpired:
        return "FAIL", f"static tests timeout after {timeout}s"
    detail = (f"cmd: {' '.join(cmd)} (cwd {src})\n"
              f"exit: {proc.returncode}\n"
              f"--- stdout ---\n{proc.stdout}"
              f"--- stderr ---\n{proc.stderr}")
    return ("PASS" if proc.returncode == 0 else "FAIL"), detail


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("templates", nargs="*", choices=[*TEMPLATES, []],
                        help="templates to run (default: all fifty-four)")
    parser.add_argument("--godot", help="path to Godot binary")
    parser.add_argument("--timeout", type=float, default=120.0,
                        help="per-test timeout seconds (default 120)")
    parser.add_argument("--static", action="store_true",
                        help="also run Python unit tests (no engine)")
    parser.add_argument("--keep", action="store_true",
                        help="keep disposable template copies")
    args = parser.parse_args(argv)

    templates = args.templates or list(TEMPLATES)
    for t in templates:
        if not (BUSKER / t / "tests" / "engine_test.gd").is_file():
            print(f"ERROR {t}: tests/engine_test.gd not found under {BUSKER}")
            return 2

    godot = find_godot(args.godot)
    if godot:
        print(f"godot: {godot}")
    else:
        print("godot: NOT FOUND (engine tests SKIP; "
              "set --godot or $GODOT)")

    verdicts: dict[str, str] = {}
    for t in templates:
        if args.static:
            verdict, detail = run_static_tests(t, args.timeout)
            print(f"\n== {t} static: {verdict} ==\n{detail}")
            verdicts[f"{t} static"] = verdict
        if godot is None:
            print(f"\n== {t} engine: SKIP (no Godot binary) ==")
            verdicts[f"{t} engine"] = "SKIP"
        else:
            verdict, detail = run_engine_test(godot, t, args.timeout,
                                              args.keep)
            print(f"\n== {t} engine: {verdict} ==\n{detail}")
            verdicts[f"{t} engine"] = verdict

    print("\n== summary ==")
    for name, verdict in verdicts.items():
        print(f"{verdict}  {name}")
    if any(v == "FAIL" for v in verdicts.values()):
        print("OVERALL FAIL")
        return 1
    if any(v == "SKIP" for v in verdicts.values()):
        print("OVERALL SKIP (engine not run)")
        return 3
    print("OVERALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
