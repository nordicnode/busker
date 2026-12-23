"""Tests for run_headless.py using a fake godot stub (no engine)."""
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUNNER = HERE.parent / "run_headless.py"
sys.path.insert(0, str(HERE.parent))
import run_headless  # noqa: E402


def make_stub(tmp: Path, body: str) -> Path:
    stub = tmp / "godot-stub"
    stub.write_text("#!/bin/sh\n" + body)
    stub.chmod(stub.stat().st_mode | stat.S_IEXEC)
    return stub


# Stub that prints the right PASS marker based on --path copy name.
PASS_STUB = (
    'case "$*" in\n'
    '  *sample-save*) echo "SAMPLE_SAVE_PASS rest_y=100.0 apex_rise=81.6";;\n'
    '  *sample-settings*) echo "SAMPLE_SETTINGS_PASS";;\n'
    '  *sample-coyote*) echo "SAMPLE_COYOTE_PASS";;\n'
    '  *sample-pause*) echo "SAMPLE_PAUSE_PASS";;\n'
    '  *sample-transition*) echo "SAMPLE_TRANSITION_PASS";;\n'
    '  *sample-inventory*) echo "SAMPLE_INVENTORY_PASS";;\n'
    '  *sample-dialogue-choice*) echo "SAMPLE_DIALOGUE_CHOICE_PASS";;\n'
    '  *sample-dialogue*) echo "SAMPLE_DIALOGUE_PASS";;\n'
    '  *sample-remap*) echo "SAMPLE_REMAP_PASS";;\n'
    '  *sample-audio*) echo "SAMPLE_AUDIO_PASS";;\n'
    '  *sample-export*) echo "SAMPLE_EXPORT_PASS";;\n'
    '  *sample-state*) echo "SAMPLE_STATE_PASS";;\n'
    '  *sample-health*) echo "SAMPLE_HEALTH_PASS";;\n'
    '  *sample-menu*) echo "SAMPLE_MENU_PASS";;\n'
    '  *sample-hud*) echo "SAMPLE_HUD_PASS";;\n'
    '  *sample-mainmenu*) echo "SAMPLE_MAINMENU_PASS";;\n'
    '  *sample-gameover*) echo "SAMPLE_GAMEOVER_PASS";;\n'
    '  *sample-checkpoint*) echo "SAMPLE_CHECKPOINT_PASS";;\n'
    '  *sample-camera*) echo "SAMPLE_CAMERA_PASS";;\n'
    '  *sample-enemy*) echo "SAMPLE_ENEMY_PASS";;\n'
    '  *sample-particles*) echo "SAMPLE_PARTICLES_PASS";;\n'
    '  *sample-tilemap*) echo "SAMPLE_TILEMAP_PASS";;\n'
    '  *sample-pickup*) echo "SAMPLE_PICKUP_PASS";;\n'
    '  *sample-parallax*) echo "SAMPLE_PARALLAX_PASS";;\n'
    '  *sample-cutscene*) echo "SAMPLE_CUTSCENE_PASS";;\n'
    '  *sample-questlog*) echo "SAMPLE_QUESTLOG_PASS";;\n'
    '  *sample-quest*) echo "SAMPLE_QUEST_PASS";;\n'
    '  *sample-minimap*) echo "SAMPLE_MINIMAP_PASS";;\n'
    '  *sample-shop*) echo "SAMPLE_SHOP_PASS";;\n'
    '  *sample-crafting*) echo "SAMPLE_CRAFTING_PASS";;\n'
    '  *sample-daynight*) echo "SAMPLE_DAYNIGHT_PASS";;\n'
    '  *sample-weather-effects*) echo "SAMPLE_WEATHER_EFFECTS_PASS";;\n'
    '  *sample-weather*) echo "SAMPLE_WEATHER_PASS";;\n'
    '  *sample-levelup*) echo "SAMPLE_LEVELUP_PASS";;\n'
    '  *sample-skills*) echo "SAMPLE_SKILLS_PASS";;\n'
    '  *sample-i18n*) echo "SAMPLE_I18N_PASS";;\n'
    '  *sample-access*) echo "SAMPLE_ACCESS_PASS";;\n'
    '  *sample-gamepad*) echo "SAMPLE_GAMEPAD_PASS";;\n'
    '  *sample-touch*) echo "SAMPLE_TOUCH_PASS";;\n'
    '  *sample-tutorial*) echo "SAMPLE_TUTORIAL_PASS";;\n'
    '  *sample-achievements*) echo "SAMPLE_ACHIEVEMENTS_PASS";;\n'
    '  *sample-leaderboard*) echo "SAMPLE_LEADERBOARD_PASS";;\n'
    '  *sample-lobby*) echo "SAMPLE_LOBBY_PASS";;\n'
    '  *sample-chat*) echo "SAMPLE_CHAT_PASS";;\n'
    '  *sample-procgen*) echo "SAMPLE_PROCGEN_PASS";;\n'
    '  *sample-boss*) echo "SAMPLE_BOSS_PASS";;\n'
    '  *sample-stealth*) echo "SAMPLE_STEALTH_PASS";;\n'
    '  *sample-vehicle*) echo "SAMPLE_VEHICLE_PASS";;\n'
    '  *sample-fishing*) echo "SAMPLE_FISHING_PASS";;\n'
    '  *sample-farming*) echo "SAMPLE_FARMING_PASS";;\n'
    '  *sample-cooking*) echo "SAMPLE_COOKING_PASS";;\n'
    '  *sample-housing*) echo "SAMPLE_HOUSING_PASS";;\n'
    '  *sample-pet*) echo "SAMPLE_PET_PASS";;\n'
    '  *sample-rhythm*) echo "SAMPLE_RHYTHM_PASS";;\n'
    '  *sample-pathfind*) echo "SAMPLE_PATHFIND_PASS";;\n'
    '  *sample-buffs*) echo "SAMPLE_BUFFS_PASS";;\n'
    '  *sample-cooldown*) echo "SAMPLE_COOLDOWN_PASS";;\n'
    '  *sample-wave*) echo "SAMPLE_WAVE_PASS";;\n'
    '  *sample-loot*) echo "SAMPLE_LOOT_PASS";;\n'
    '  *) echo "unknown";;\n'
    'esac\nexit 0\n'
)


class TestFindGodot(unittest.TestCase):
    def test_explicit_missing(self):
        self.assertIsNone(run_headless.find_godot("/nonexistent/godot"))

    def test_env_missing(self):
        old = os.environ.get("GODOT")
        os.environ["GODOT"] = "/nonexistent/godot"
        try:
            self.assertIsNone(run_headless.find_godot(None))
        finally:
            if old is None:
                del os.environ["GODOT"]
            else:
                os.environ["GODOT"] = old


class TestRunnerCli(unittest.TestCase):
    def run_cli(self, *args, env=None):
        return subprocess.run(
            [sys.executable, str(RUNNER), *args],
            capture_output=True, text=True, timeout=120,
            env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1",
                 **(env or {})})

    def test_no_engine_skips_exit3(self):
        proc = self.run_cli("--godot", "/nonexistent/godot")
        self.assertEqual(proc.returncode, 3, proc.stdout + proc.stderr)
        self.assertIn("SKIP  sample-save engine", proc.stdout)
        self.assertIn("SKIP  sample-settings engine", proc.stdout)
        self.assertIn("SKIP  sample-coyote engine", proc.stdout)
        self.assertIn("SKIP  sample-pause engine", proc.stdout)
        self.assertIn("SKIP  sample-transition engine", proc.stdout)
        self.assertIn("SKIP  sample-inventory engine", proc.stdout)
        self.assertIn("SKIP  sample-dialogue engine", proc.stdout)
        self.assertIn("SKIP  sample-remap engine", proc.stdout)
        self.assertIn("SKIP  sample-audio engine", proc.stdout)
        self.assertIn("SKIP  sample-export engine", proc.stdout)
        self.assertIn("SKIP  sample-state engine", proc.stdout)
        self.assertIn("SKIP  sample-health engine", proc.stdout)
        self.assertIn("SKIP  sample-menu engine", proc.stdout)
        self.assertIn("SKIP  sample-hud engine", proc.stdout)
        self.assertIn("SKIP  sample-mainmenu engine", proc.stdout)
        self.assertIn("SKIP  sample-gameover engine", proc.stdout)
        self.assertIn("SKIP  sample-checkpoint engine", proc.stdout)
        self.assertIn("SKIP  sample-camera engine", proc.stdout)
        self.assertIn("SKIP  sample-enemy engine", proc.stdout)
        self.assertIn("SKIP  sample-particles engine", proc.stdout)
        self.assertIn("SKIP  sample-tilemap engine", proc.stdout)
        self.assertIn("SKIP  sample-pickup engine", proc.stdout)
        self.assertIn("SKIP  sample-parallax engine", proc.stdout)
        self.assertIn("SKIP  sample-cutscene engine", proc.stdout)
        self.assertIn("SKIP  sample-quest engine", proc.stdout)
        self.assertIn("SKIP  sample-minimap engine", proc.stdout)
        self.assertIn("SKIP  sample-shop engine", proc.stdout)
        self.assertIn("SKIP  sample-crafting engine", proc.stdout)
        self.assertIn("SKIP  sample-questlog engine", proc.stdout)
        self.assertIn("SKIP  sample-daynight engine", proc.stdout)
        self.assertIn("SKIP  sample-weather engine", proc.stdout)
        self.assertIn("SKIP  sample-levelup engine", proc.stdout)
        self.assertIn("SKIP  sample-skills engine", proc.stdout)
        self.assertIn("SKIP  sample-i18n engine", proc.stdout)
        self.assertIn("SKIP  sample-access engine", proc.stdout)
        self.assertIn("SKIP  sample-gamepad engine", proc.stdout)
        self.assertIn("SKIP  sample-touch engine", proc.stdout)
        self.assertIn("SKIP  sample-tutorial engine", proc.stdout)
        self.assertIn("SKIP  sample-achievements engine", proc.stdout)
        self.assertIn("SKIP  sample-leaderboard engine", proc.stdout)
        self.assertIn("SKIP  sample-lobby engine", proc.stdout)
        self.assertIn("SKIP  sample-chat engine", proc.stdout)
        self.assertIn("SKIP  sample-procgen engine", proc.stdout)
        self.assertIn("SKIP  sample-boss engine", proc.stdout)
        self.assertIn("SKIP  sample-stealth engine", proc.stdout)
        self.assertIn("SKIP  sample-vehicle engine", proc.stdout)
        self.assertIn("SKIP  sample-fishing engine", proc.stdout)
        self.assertIn("SKIP  sample-farming engine", proc.stdout)
        self.assertIn("SKIP  sample-cooking engine", proc.stdout)
        self.assertIn("SKIP  sample-housing engine", proc.stdout)
        self.assertIn("SKIP  sample-pet engine", proc.stdout)
        self.assertIn("SKIP  sample-weather-effects engine", proc.stdout)
        self.assertIn("SKIP  sample-dialogue-choice engine", proc.stdout)
        self.assertIn("SKIP  sample-rhythm engine", proc.stdout)
        self.assertIn("SKIP  sample-pathfind engine", proc.stdout)
        self.assertIn("SKIP  sample-buffs engine", proc.stdout)
        self.assertIn("SKIP  sample-cooldown engine", proc.stdout)
        self.assertIn("SKIP  sample-wave engine", proc.stdout)
        self.assertIn("SKIP  sample-loot engine", proc.stdout)
        self.assertIn("OVERALL SKIP", proc.stdout)

    def test_fake_godot_pass_all(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub))
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("PASS  sample-save engine", proc.stdout)
        self.assertIn("PASS  sample-settings engine", proc.stdout)
        self.assertIn("PASS  sample-coyote engine", proc.stdout)
        self.assertIn("PASS  sample-pause engine", proc.stdout)
        self.assertIn("PASS  sample-transition engine", proc.stdout)
        self.assertIn("PASS  sample-inventory engine", proc.stdout)
        self.assertIn("PASS  sample-dialogue engine", proc.stdout)
        self.assertIn("PASS  sample-remap engine", proc.stdout)
        self.assertIn("PASS  sample-audio engine", proc.stdout)
        self.assertIn("PASS  sample-export engine", proc.stdout)
        self.assertIn("PASS  sample-state engine", proc.stdout)
        self.assertIn("PASS  sample-health engine", proc.stdout)
        self.assertIn("PASS  sample-menu engine", proc.stdout)
        self.assertIn("PASS  sample-hud engine", proc.stdout)
        self.assertIn("PASS  sample-mainmenu engine", proc.stdout)
        self.assertIn("PASS  sample-gameover engine", proc.stdout)
        self.assertIn("PASS  sample-checkpoint engine", proc.stdout)
        self.assertIn("PASS  sample-camera engine", proc.stdout)
        self.assertIn("PASS  sample-enemy engine", proc.stdout)
        self.assertIn("PASS  sample-particles engine", proc.stdout)
        self.assertIn("PASS  sample-tilemap engine", proc.stdout)
        self.assertIn("PASS  sample-pickup engine", proc.stdout)
        self.assertIn("PASS  sample-parallax engine", proc.stdout)
        self.assertIn("PASS  sample-cutscene engine", proc.stdout)
        self.assertIn("PASS  sample-quest engine", proc.stdout)
        self.assertIn("PASS  sample-minimap engine", proc.stdout)
        self.assertIn("PASS  sample-shop engine", proc.stdout)
        self.assertIn("PASS  sample-crafting engine", proc.stdout)
        self.assertIn("PASS  sample-questlog engine", proc.stdout)
        self.assertIn("PASS  sample-daynight engine", proc.stdout)
        self.assertIn("PASS  sample-weather engine", proc.stdout)
        self.assertIn("PASS  sample-levelup engine", proc.stdout)
        self.assertIn("PASS  sample-skills engine", proc.stdout)
        self.assertIn("PASS  sample-i18n engine", proc.stdout)
        self.assertIn("PASS  sample-access engine", proc.stdout)
        self.assertIn("PASS  sample-gamepad engine", proc.stdout)
        self.assertIn("PASS  sample-touch engine", proc.stdout)
        self.assertIn("PASS  sample-tutorial engine", proc.stdout)
        self.assertIn("PASS  sample-achievements engine", proc.stdout)
        self.assertIn("PASS  sample-leaderboard engine", proc.stdout)
        self.assertIn("PASS  sample-lobby engine", proc.stdout)
        self.assertIn("PASS  sample-chat engine", proc.stdout)
        self.assertIn("PASS  sample-procgen engine", proc.stdout)
        self.assertIn("PASS  sample-boss engine", proc.stdout)
        self.assertIn("PASS  sample-stealth engine", proc.stdout)
        self.assertIn("PASS  sample-vehicle engine", proc.stdout)
        self.assertIn("PASS  sample-fishing engine", proc.stdout)
        self.assertIn("PASS  sample-farming engine", proc.stdout)
        self.assertIn("PASS  sample-cooking engine", proc.stdout)
        self.assertIn("PASS  sample-housing engine", proc.stdout)
        self.assertIn("PASS  sample-pet engine", proc.stdout)
        self.assertIn("PASS  sample-weather-effects engine", proc.stdout)
        self.assertIn("PASS  sample-dialogue-choice engine", proc.stdout)
        self.assertIn("PASS  sample-rhythm engine", proc.stdout)
        self.assertIn("PASS  sample-pathfind engine", proc.stdout)
        self.assertIn("PASS  sample-buffs engine", proc.stdout)
        self.assertIn("PASS  sample-cooldown engine", proc.stdout)
        self.assertIn("PASS  sample-wave engine", proc.stdout)
        self.assertIn("PASS  sample-loot engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_fake_godot_coyote_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-coyote")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_COYOTE_PASS", proc.stdout)
        self.assertIn("PASS  sample-coyote engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_coyote_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_COYOTE_PASS"\n'
                'echo "SAMPLE_COYOTE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-coyote")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-coyote engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_coyote_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-coyote")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_COYOTE_PASS missing",
                      proc.stdout)

    def test_fake_godot_pause_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-pause")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PAUSE_PASS", proc.stdout)
        self.assertIn("PASS  sample-pause engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_pause_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PAUSE_PASS"\n'
                'echo "SAMPLE_PAUSE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pause")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-pause engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_pause_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pause")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PAUSE_PASS missing",
                      proc.stdout)

    def test_fake_godot_transition_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-transition")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_TRANSITION_PASS", proc.stdout)
        self.assertIn("PASS  sample-transition engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_transition_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_TRANSITION_PASS"\n'
                'echo "SAMPLE_TRANSITION_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-transition")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-transition engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_transition_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-transition")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_TRANSITION_PASS missing",
                      proc.stdout)

    def test_fake_godot_inventory_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-inventory")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_INVENTORY_PASS", proc.stdout)
        self.assertIn("PASS  sample-inventory engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_inventory_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_INVENTORY_PASS"\n'
                'echo "SAMPLE_INVENTORY_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-inventory")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-inventory engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_inventory_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-inventory")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_INVENTORY_PASS missing",
                      proc.stdout)

    def test_fake_godot_dialogue_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-dialogue")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_DIALOGUE_PASS", proc.stdout)
        self.assertIn("PASS  sample-dialogue engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_dialogue_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_DIALOGUE_PASS"\n'
                'echo "SAMPLE_DIALOGUE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-dialogue")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-dialogue engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_dialogue_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-dialogue")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_DIALOGUE_PASS missing",
                      proc.stdout)

    def test_fake_godot_remap_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-remap")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_REMAP_PASS", proc.stdout)
        self.assertIn("PASS  sample-remap engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_remap_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_REMAP_PASS"\n'
                'echo "SAMPLE_REMAP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-remap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-remap engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_remap_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-remap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_REMAP_PASS missing",
                      proc.stdout)

    def test_fake_godot_audio_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-audio")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_AUDIO_PASS", proc.stdout)
        self.assertIn("PASS  sample-audio engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_audio_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_AUDIO_PASS"\n'
                'echo "SAMPLE_AUDIO_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-audio")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-audio engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_audio_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-audio")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_AUDIO_PASS missing",
                      proc.stdout)

    def test_fake_godot_export_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-export")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_EXPORT_PASS", proc.stdout)
        self.assertIn("PASS  sample-export engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_export_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_EXPORT_PASS"\n'
                'echo "SAMPLE_EXPORT_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-export")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-export engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_export_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-export")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_EXPORT_PASS missing",
                      proc.stdout)

    def test_fake_godot_state_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-state")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_STATE_PASS", proc.stdout)
        self.assertIn("PASS  sample-state engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_state_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_STATE_PASS"\n'
                'echo "SAMPLE_STATE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-state")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-state engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_state_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-state")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_STATE_PASS missing",
                      proc.stdout)

    def test_fake_godot_health_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-health")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_HEALTH_PASS", proc.stdout)
        self.assertIn("PASS  sample-health engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_health_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_HEALTH_PASS"\n'
                'echo "SAMPLE_HEALTH_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-health")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-health engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_health_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-health")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_HEALTH_PASS missing",
                      proc.stdout)

    def test_fake_godot_menu_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-menu")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_MENU_PASS", proc.stdout)
        self.assertIn("PASS  sample-menu engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_menu_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_MENU_PASS"\n'
                'echo "SAMPLE_MENU_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-menu")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-menu engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_menu_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-menu")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_MENU_PASS missing",
                      proc.stdout)

    def test_fake_godot_hud_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-hud")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_HUD_PASS", proc.stdout)
        self.assertIn("PASS  sample-hud engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_hud_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_HUD_PASS"\n'
                'echo "SAMPLE_HUD_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-hud")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-hud engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_hud_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-hud")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_HUD_PASS missing",
                      proc.stdout)

    def test_fake_godot_mainmenu_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-mainmenu")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_MAINMENU_PASS", proc.stdout)
        self.assertIn("PASS  sample-mainmenu engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_mainmenu_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_MAINMENU_PASS"\n'
                'echo "SAMPLE_MAINMENU_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-mainmenu")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-mainmenu engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_mainmenu_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-mainmenu")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_MAINMENU_PASS missing",
                      proc.stdout)


    def test_fake_godot_gameover_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-gameover")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_GAMEOVER_PASS", proc.stdout)
        self.assertIn("PASS  sample-gameover engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_gameover_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_GAMEOVER_PASS"\n'
                'echo "SAMPLE_GAMEOVER_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-gameover")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-gameover engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_gameover_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-gameover")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_GAMEOVER_PASS missing",
                      proc.stdout)

    def test_fake_godot_checkpoint_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-checkpoint")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_CHECKPOINT_PASS", proc.stdout)
        self.assertIn("PASS  sample-checkpoint engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_checkpoint_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_CHECKPOINT_PASS"\n'
                'echo "SAMPLE_CHECKPOINT_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-checkpoint")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-checkpoint engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_checkpoint_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-checkpoint")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_CHECKPOINT_PASS missing",
                      proc.stdout)

    def test_fake_godot_camera_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-camera")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_CAMERA_PASS", proc.stdout)
        self.assertIn("PASS  sample-camera engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_camera_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_CAMERA_PASS"\n'
                'echo "SAMPLE_CAMERA_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-camera")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-camera engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_camera_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-camera")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_CAMERA_PASS missing",
                      proc.stdout)

    def test_fake_godot_enemy_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-enemy")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_ENEMY_PASS", proc.stdout)
        self.assertIn("PASS  sample-enemy engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_enemy_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_ENEMY_PASS"\n'
                'echo "SAMPLE_ENEMY_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-enemy")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-enemy engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_enemy_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-enemy")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_ENEMY_PASS missing",
                      proc.stdout)

    def test_fake_godot_particles_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-particles")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PARTICLES_PASS", proc.stdout)
        self.assertIn("PASS  sample-particles engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_particles_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PARTICLES_PASS"\n'
                'echo "SAMPLE_PARTICLES_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-particles")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-particles engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_particles_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-particles")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PARTICLES_PASS missing",
                      proc.stdout)

    def test_fake_godot_tilemap_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-tilemap")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_TILEMAP_PASS", proc.stdout)
        self.assertIn("PASS  sample-tilemap engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_tilemap_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_TILEMAP_PASS"\n'
                'echo "SAMPLE_TILEMAP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-tilemap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-tilemap engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_tilemap_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-tilemap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_TILEMAP_PASS missing",
                      proc.stdout)

    def test_fake_godot_pickup_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-pickup")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PICKUP_PASS", proc.stdout)
        self.assertIn("PASS  sample-pickup engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_pickup_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PICKUP_PASS"\n'
                'echo "SAMPLE_PICKUP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pickup")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-pickup engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_pickup_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pickup")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PICKUP_PASS missing",
                      proc.stdout)

    def test_fake_godot_parallax_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-parallax")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PARALLAX_PASS", proc.stdout)
        self.assertIn("PASS  sample-parallax engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_parallax_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PARALLAX_PASS"\n'
                'echo "SAMPLE_PARALLAX_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-parallax")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-parallax engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_parallax_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-parallax")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PARALLAX_PASS missing",
                      proc.stdout)

    def test_fake_godot_cutscene_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-cutscene")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_CUTSCENE_PASS", proc.stdout)
        self.assertIn("PASS  sample-cutscene engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_cutscene_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_CUTSCENE_PASS"\n'
                'echo "SAMPLE_CUTSCENE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-cutscene")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-cutscene engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_cutscene_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-cutscene")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_CUTSCENE_PASS missing",
                      proc.stdout)

    def test_fake_godot_quest_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-quest")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_QUEST_PASS", proc.stdout)
        self.assertIn("PASS  sample-quest engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_quest_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_QUEST_PASS"\n'
                'echo "SAMPLE_QUEST_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-quest")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-quest engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_quest_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-quest")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_QUEST_PASS missing",
                      proc.stdout)

    def test_fake_godot_minimap_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-minimap")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_MINIMAP_PASS", proc.stdout)
        self.assertIn("PASS  sample-minimap engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_minimap_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_MINIMAP_PASS"\n'
                'echo "SAMPLE_MINIMAP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-minimap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-minimap engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_minimap_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-minimap")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_MINIMAP_PASS missing",
                      proc.stdout)

    def test_fake_godot_shop_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-shop")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_SHOP_PASS", proc.stdout)
        self.assertIn("PASS  sample-shop engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_shop_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_SHOP_PASS"\n'
                'echo "SAMPLE_SHOP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-shop")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-shop engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_shop_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-shop")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_SHOP_PASS missing",
                      proc.stdout)

    def test_fake_godot_crafting_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-crafting")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_CRAFTING_PASS", proc.stdout)
        self.assertIn("PASS  sample-crafting engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_crafting_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_CRAFTING_PASS"\n'
                'echo "SAMPLE_CRAFTING_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-crafting")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-crafting engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_crafting_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-crafting")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_CRAFTING_PASS missing",
                      proc.stdout)

    def test_fake_godot_questlog_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-questlog")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_QUESTLOG_PASS", proc.stdout)
        self.assertIn("PASS  sample-questlog engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_questlog_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_QUESTLOG_PASS"\n'
                'echo "SAMPLE_QUESTLOG_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-questlog")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-questlog engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_questlog_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-questlog")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_QUESTLOG_PASS missing",
                      proc.stdout)

    def test_fake_godot_daynight_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-daynight")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_DAYNIGHT_PASS", proc.stdout)
        self.assertIn("PASS  sample-daynight engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_daynight_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_DAYNIGHT_PASS"\n'
                'echo "SAMPLE_DAYNIGHT_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-daynight")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-daynight engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_daynight_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-daynight")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_DAYNIGHT_PASS missing",
                      proc.stdout)

    def test_fake_godot_weather_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-weather")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_WEATHER_PASS", proc.stdout)
        self.assertIn("PASS  sample-weather engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_weather_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_WEATHER_PASS"\n'
                'echo "SAMPLE_WEATHER_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-weather")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-weather engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_weather_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-weather")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_WEATHER_PASS missing",
                      proc.stdout)

    def test_fake_godot_levelup_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-levelup")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_LEVELUP_PASS", proc.stdout)
        self.assertIn("PASS  sample-levelup engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_levelup_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_LEVELUP_PASS"\n'
                'echo "SAMPLE_LEVELUP_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-levelup")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-levelup engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_levelup_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-levelup")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_LEVELUP_PASS missing",
                      proc.stdout)

    def test_fake_godot_skills_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-skills")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_SKILLS_PASS", proc.stdout)
        self.assertIn("PASS  sample-skills engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_skills_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_SKILLS_PASS"\n'
                'echo "SAMPLE_SKILLS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-skills")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-skills engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_skills_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-skills")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_SKILLS_PASS missing",
                      proc.stdout)

    def test_fake_godot_i18n_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-i18n")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_I18N_PASS", proc.stdout)
        self.assertIn("PASS  sample-i18n engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_i18n_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_I18N_PASS"\n'
                'echo "SAMPLE_I18N_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-i18n")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-i18n engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_i18n_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-i18n")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_I18N_PASS missing",
                      proc.stdout)

    def test_fake_godot_access_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-access")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_ACCESS_PASS", proc.stdout)
        self.assertIn("PASS  sample-access engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_access_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_ACCESS_PASS"\n'
                'echo "SAMPLE_ACCESS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-access")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-access engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_access_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-access")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_ACCESS_PASS missing",
                      proc.stdout)

    def test_fake_godot_gamepad_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-gamepad")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_GAMEPAD_PASS", proc.stdout)
        self.assertIn("PASS  sample-gamepad engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_gamepad_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_GAMEPAD_PASS"\n'
                'echo "SAMPLE_GAMEPAD_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-gamepad")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-gamepad engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_gamepad_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-gamepad")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_GAMEPAD_PASS missing",
                      proc.stdout)

    def test_fake_godot_touch_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-touch")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_TOUCH_PASS", proc.stdout)
        self.assertIn("PASS  sample-touch engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_touch_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_TOUCH_PASS"\n'
                'echo "SAMPLE_TOUCH_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-touch")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-touch engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_touch_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-touch")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_TOUCH_PASS missing",
                      proc.stdout)

    def test_fake_godot_tutorial_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-tutorial")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_TUTORIAL_PASS", proc.stdout)
        self.assertIn("PASS  sample-tutorial engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_tutorial_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_TUTORIAL_PASS"\n'
                'echo "SAMPLE_TUTORIAL_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-tutorial")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-tutorial engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_tutorial_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-tutorial")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_TUTORIAL_PASS missing",
                      proc.stdout)

    def test_fake_godot_achievements_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-achievements")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_ACHIEVEMENTS_PASS", proc.stdout)
        self.assertIn("PASS  sample-achievements engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_achievements_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_ACHIEVEMENTS_PASS"\n'
                'echo "SAMPLE_ACHIEVEMENTS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-achievements")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-achievements engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_achievements_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-achievements")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_ACHIEVEMENTS_PASS missing",
                      proc.stdout)

    def test_fake_godot_leaderboard_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-leaderboard")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_LEADERBOARD_PASS", proc.stdout)
        self.assertIn("PASS  sample-leaderboard engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_leaderboard_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_LEADERBOARD_PASS"\n'
                'echo "SAMPLE_LEADERBOARD_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-leaderboard")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-leaderboard engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_leaderboard_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-leaderboard")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_LEADERBOARD_PASS missing",
                      proc.stdout)

    def test_fake_godot_lobby_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-lobby")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_LOBBY_PASS", proc.stdout)
        self.assertIn("PASS  sample-lobby engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_lobby_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_LOBBY_PASS"\n'
                'echo "SAMPLE_LOBBY_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-lobby")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-lobby engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_lobby_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-lobby")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_LOBBY_PASS missing",
                      proc.stdout)

    def test_fake_godot_chat_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-chat")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_CHAT_PASS", proc.stdout)
        self.assertIn("PASS  sample-chat engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_chat_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_CHAT_PASS"\n'
                'echo "SAMPLE_CHAT_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-chat")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-chat engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_chat_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-chat")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_CHAT_PASS missing",
                      proc.stdout)

    def test_fake_godot_procgen_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-procgen")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PROCGEN_PASS", proc.stdout)
        self.assertIn("PASS  sample-procgen engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_procgen_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PROCGEN_PASS"\n'
                'echo "SAMPLE_PROCGEN_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-procgen")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-procgen engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_procgen_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-procgen")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PROCGEN_PASS missing",
                      proc.stdout)

    def test_fake_godot_boss_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-boss")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_BOSS_PASS", proc.stdout)
        self.assertIn("PASS  sample-boss engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_boss_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_BOSS_PASS"\n'
                'echo "SAMPLE_BOSS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-boss")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-boss engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_boss_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-boss")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_BOSS_PASS missing",
                      proc.stdout)

    def test_fake_godot_stealth_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-stealth")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_STEALTH_PASS", proc.stdout)
        self.assertIn("PASS  sample-stealth engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_stealth_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_STEALTH_PASS"\n'
                'echo "SAMPLE_STEALTH_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-stealth")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-stealth engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_stealth_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-stealth")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_STEALTH_PASS missing",
                      proc.stdout)

    def test_fake_godot_vehicle_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-vehicle")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_VEHICLE_PASS", proc.stdout)
        self.assertIn("PASS  sample-vehicle engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_vehicle_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_VEHICLE_PASS"\n'
                'echo "SAMPLE_VEHICLE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-vehicle")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-vehicle engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_vehicle_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-vehicle")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_VEHICLE_PASS missing",
                      proc.stdout)

    def test_fake_godot_fishing_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-fishing")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_FISHING_PASS", proc.stdout)
        self.assertIn("PASS  sample-fishing engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_fishing_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_FISHING_PASS"\n'
                'echo "SAMPLE_FISHING_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-fishing")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-fishing engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_fishing_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-fishing")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_FISHING_PASS missing",
                      proc.stdout)

    def test_fake_godot_farming_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-farming")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_FARMING_PASS", proc.stdout)
        self.assertIn("PASS  sample-farming engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_farming_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_FARMING_PASS"\n'
                'echo "SAMPLE_FARMING_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-farming")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-farming engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_farming_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-farming")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_FARMING_PASS missing",
                      proc.stdout)

    def test_fake_godot_cooking_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-cooking")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_COOKING_PASS", proc.stdout)
        self.assertIn("PASS  sample-cooking engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_cooking_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_COOKING_PASS"\n'
                'echo "SAMPLE_COOKING_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-cooking")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-cooking engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_cooking_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-cooking")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_COOKING_PASS missing",
                      proc.stdout)

    def test_fake_godot_housing_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-housing")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_HOUSING_PASS", proc.stdout)
        self.assertIn("PASS  sample-housing engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_housing_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_HOUSING_PASS"\n'
                'echo "SAMPLE_HOUSING_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-housing")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-housing engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_housing_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-housing")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_HOUSING_PASS missing",
                      proc.stdout)

    def test_fake_godot_pet_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub), "sample-pet")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PET_PASS", proc.stdout)
        self.assertIn("PASS  sample-pet engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_pet_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PET_PASS"\n'
                'echo "SAMPLE_PET_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pet")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-pet engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_pet_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-pet")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PET_PASS missing",
                      proc.stdout)

    def test_fake_godot_weather_effects_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-weather-effects")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_WEATHER_EFFECTS_PASS", proc.stdout)
        self.assertIn("PASS  sample-weather-effects engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_weather_effects_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_WEATHER_EFFECTS_PASS"\n'
                'echo "SAMPLE_WEATHER_EFFECTS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-weather-effects")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-weather-effects engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_weather_effects_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-weather-effects")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_WEATHER_EFFECTS_PASS missing",
                      proc.stdout)

    def test_fake_godot_dialogue_choice_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-dialogue-choice")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_DIALOGUE_CHOICE_PASS", proc.stdout)
        self.assertIn("PASS  sample-dialogue-choice engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_dialogue_choice_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_DIALOGUE_CHOICE_PASS"\n'
                'echo "SAMPLE_DIALOGUE_CHOICE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-dialogue-choice")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-dialogue-choice engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_dialogue_choice_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-dialogue-choice")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_DIALOGUE_CHOICE_PASS missing",
                      proc.stdout)

    def test_fake_godot_rhythm_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-rhythm")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_RHYTHM_PASS", proc.stdout)
        self.assertIn("PASS  sample-rhythm engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_rhythm_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_RHYTHM_PASS"\n'
                'echo "SAMPLE_RHYTHM_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-rhythm")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-rhythm engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_rhythm_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-rhythm")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_RHYTHM_PASS missing",
                      proc.stdout)

    def test_fake_godot_pathfind_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-pathfind")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_PATHFIND_PASS", proc.stdout)
        self.assertIn("PASS  sample-pathfind engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_pathfind_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_PATHFIND_PASS"\n'
                'echo "SAMPLE_PATHFIND_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-pathfind")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-pathfind engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_pathfind_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-pathfind")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_PATHFIND_PASS missing",
                      proc.stdout)

    def test_fake_godot_buffs_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-buffs")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_BUFFS_PASS", proc.stdout)
        self.assertIn("PASS  sample-buffs engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_buffs_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_BUFFS_PASS"\n'
                'echo "SAMPLE_BUFFS_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-buffs")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-buffs engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_buffs_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-buffs")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_BUFFS_PASS missing",
                      proc.stdout)

    def test_fake_godot_cooldown_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-cooldown")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_COOLDOWN_PASS", proc.stdout)
        self.assertIn("PASS  sample-cooldown engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_cooldown_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_COOLDOWN_PASS"\n'
                'echo "SAMPLE_COOLDOWN_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-cooldown")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-cooldown engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_cooldown_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-cooldown")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_COOLDOWN_PASS missing",
                      proc.stdout)

    def test_fake_godot_wave_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-wave")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_WAVE_PASS", proc.stdout)
        self.assertIn("PASS  sample-wave engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_wave_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_WAVE_PASS"\n'
                'echo "SAMPLE_WAVE_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-wave")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-wave engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_wave_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-wave")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_WAVE_PASS missing",
                      proc.stdout)

    def test_fake_godot_loot_pass_marker(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), PASS_STUB)
            proc = self.run_cli("--godot", str(stub),
                                "sample-loot")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("SAMPLE_LOOT_PASS", proc.stdout)
        self.assertIn("PASS  sample-loot engine", proc.stdout)
        self.assertIn("OVERALL PASS", proc.stdout)

    def test_loot_fail_marker_exit0_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(
                Path(td),
                'echo "SAMPLE_LOOT_PASS"\n'
                'echo "SAMPLE_LOOT_FAIL boom"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-loot")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-loot engine", proc.stdout)
        self.assertIn("(FAIL marker present)", proc.stdout)

    def test_loot_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub),
                                "sample-loot")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_LOOT_PASS missing",
                      proc.stdout)

    def test_fake_godot_fail_exit(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td),
                             'echo "SAMPLE_SAVE_FAIL boom"\nexit 1\n')
            proc = self.run_cli("--godot", str(stub), "sample-save")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("FAIL  sample-save engine", proc.stdout)
        self.assertIn("SAMPLE_SAVE_FAIL boom", proc.stdout)

    def test_exit0_without_marker_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), 'echo "Godot Engine v4"\nexit 0\n')
            proc = self.run_cli("--godot", str(stub), "sample-settings")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("PASS marker SAMPLE_SETTINGS_PASS missing",
                      proc.stdout)

    def test_timeout_is_fail(self):
        with tempfile.TemporaryDirectory() as td:
            stub = make_stub(Path(td), "sleep 5\n")
            proc = self.run_cli("--godot", str(stub), "--timeout", "0.2",
                                "sample-save")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("timeout", proc.stdout)

    def test_static_tests_pass(self):
        proc = self.run_cli("--godot", "/nonexistent/godot", "--static")
        # Static PASS, engine SKIP -> overall 3.
        self.assertEqual(proc.returncode, 3, proc.stdout + proc.stderr)
        self.assertIn("PASS  sample-save static", proc.stdout)
        self.assertIn("PASS  sample-settings static", proc.stdout)
        self.assertIn("PASS  sample-coyote static", proc.stdout)
        self.assertIn("PASS  sample-pause static", proc.stdout)
        self.assertIn("PASS  sample-transition static", proc.stdout)
        self.assertIn("PASS  sample-inventory static", proc.stdout)
        self.assertIn("PASS  sample-dialogue static", proc.stdout)
        self.assertIn("PASS  sample-remap static", proc.stdout)
        self.assertIn("PASS  sample-audio static", proc.stdout)
        self.assertIn("PASS  sample-export static", proc.stdout)
        self.assertIn("PASS  sample-state static", proc.stdout)
        self.assertIn("PASS  sample-health static", proc.stdout)
        self.assertIn("PASS  sample-menu static", proc.stdout)
        self.assertIn("PASS  sample-hud static", proc.stdout)
        self.assertIn("PASS  sample-mainmenu static", proc.stdout)
        self.assertIn("PASS  sample-gameover static", proc.stdout)
        self.assertIn("PASS  sample-checkpoint static", proc.stdout)
        self.assertIn("PASS  sample-camera static", proc.stdout)
        self.assertIn("PASS  sample-enemy static", proc.stdout)
        self.assertIn("PASS  sample-particles static", proc.stdout)
        self.assertIn("PASS  sample-tilemap static", proc.stdout)
        self.assertIn("PASS  sample-pickup static", proc.stdout)
        self.assertIn("PASS  sample-parallax static", proc.stdout)
        self.assertIn("PASS  sample-cutscene static", proc.stdout)
        self.assertIn("PASS  sample-quest static", proc.stdout)
        self.assertIn("PASS  sample-minimap static", proc.stdout)
        self.assertIn("PASS  sample-shop static", proc.stdout)
        self.assertIn("PASS  sample-crafting static", proc.stdout)
        self.assertIn("PASS  sample-questlog static", proc.stdout)
        self.assertIn("PASS  sample-daynight static", proc.stdout)
        self.assertIn("PASS  sample-weather static", proc.stdout)
        self.assertIn("PASS  sample-levelup static", proc.stdout)
        self.assertIn("PASS  sample-skills static", proc.stdout)
        self.assertIn("PASS  sample-i18n static", proc.stdout)
        self.assertIn("PASS  sample-access static", proc.stdout)
        self.assertIn("PASS  sample-gamepad static", proc.stdout)
        self.assertIn("PASS  sample-touch static", proc.stdout)
        self.assertIn("PASS  sample-tutorial static", proc.stdout)
        self.assertIn("PASS  sample-achievements static", proc.stdout)
        self.assertIn("PASS  sample-leaderboard static", proc.stdout)
        self.assertIn("PASS  sample-lobby static", proc.stdout)
        self.assertIn("PASS  sample-chat static", proc.stdout)
        self.assertIn("PASS  sample-procgen static", proc.stdout)
        self.assertIn("PASS  sample-boss static", proc.stdout)
        self.assertIn("PASS  sample-stealth static", proc.stdout)
        self.assertIn("PASS  sample-vehicle static", proc.stdout)
        self.assertIn("PASS  sample-fishing static", proc.stdout)
        self.assertIn("PASS  sample-farming static", proc.stdout)
        self.assertIn("PASS  sample-cooking static", proc.stdout)
        self.assertIn("PASS  sample-housing static", proc.stdout)
        self.assertIn("PASS  sample-pet static", proc.stdout)
        self.assertIn("PASS  sample-weather-effects static", proc.stdout)
        self.assertIn("PASS  sample-dialogue-choice static", proc.stdout)
        self.assertIn("PASS  sample-rhythm static", proc.stdout)
        self.assertIn("PASS  sample-pathfind static", proc.stdout)
        self.assertIn("PASS  sample-buffs static", proc.stdout)
        self.assertIn("PASS  sample-cooldown static", proc.stdout)
        self.assertIn("PASS  sample-wave static", proc.stdout)
        self.assertIn("PASS  sample-loot static", proc.stdout)


class TestPycacheExclusion(unittest.TestCase):
    def test_engine_copy_excludes_pycache_and_pyc(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            tpl = root / "sample-save" / "tests"
            (tpl / "__pycache__").mkdir(parents=True)
            (tpl / "engine_test.gd").write_text("extends SceneTree\n")
            (tpl / "__pycache__" / "test_x.cpython-312.pyc").write_bytes(b"x")
            (root / "sample-save" / "stray.pyc").write_bytes(b"x")
            (root / "sample-save" / ".godot").mkdir()
            (root / "sample-save" / ".godot" / "uid_cache.bin").write_bytes(b"x")
            stub = make_stub(
                root,
                'find "$3" -type f | sort\n'
                'echo "SAMPLE_SAVE_PASS"\n')
            old = run_headless.BUSKER
            run_headless.BUSKER = root
            try:
                verdict, detail = run_headless.run_engine_test(
                    str(stub), "sample-save", 30, keep=False)
            finally:
                run_headless.BUSKER = old
            self.assertEqual(verdict, "PASS", detail)
            self.assertNotIn("__pycache__", detail)
            self.assertNotIn(".pyc", detail)
            self.assertNotIn(".godot", detail)
            self.assertIn("engine_test.gd", detail)


if __name__ == "__main__":
    unittest.main()
