// Terminal matrix harness (B-020 acceptance shape, backend side).
//
// The backend never detects terminals: GET /v1/ads/next returns the ad
// as data and the CLI host picks the link mode. This harness pins the
// settled matrix the host must implement and proves the backend
// pieces behave identically under every profile:
//
//   OSC 8 allowlist, TTY only: iTerm2 (TERM_PROGRAM=iTerm.app),
//   Windows Terminal (WT_SESSION set), GNOME/VTE (VTE_VERSION>=5004).
//   Everything else plain + " (/ad)": unknown terminals, Terminal.app,
//   VS Code, VTE<5004/junk, tmux, non-TTY, TERM=dumb, CI.
//
// Rendering is the backend port of the CLI renderer (house.mjs
// renderSlot); the sibling CLI autoLinkMode (terminal-matrix.mjs) is
// parity-checked against every profile, and the suite still passes
// standalone if backend lands alone.
//
// Placeholder creatives (.example, pending) serve/render nothing in
// every terminal; the approved creative below is test-only.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  LABEL,
  MIN_WIDTH,
  PLACEHOLDER_HOUSE_CREATIVES,
  PLAIN_SUFFIX,
  renderSlot,
} from "../src/ads/house.mjs";
import { adsNext } from "../src/ads/next.mjs";

// Spec reference for the host-side detection (mirrors CLI
// terminal-matrix.mjs autoLinkMode; parity-checked below when present).
function specLinkMode(env = {}, isTTY = false) {
  if (!isTTY || env.TERM === "dumb" || env.CI) return "plain";
  if (env.TERM_PROGRAM === "iTerm.app" || env.WT_SESSION) return "osc8";
  const vte = Number.parseInt(env.VTE_VERSION ?? "", 10);
  if (Number.isFinite(vte) && vte >= 5004) return "osc8";
  return "plain";
}

let cliAutoLinkMode = null;
try {
  ({ autoLinkMode: cliAutoLinkMode } = await import(
    "../../cli/src/busker/terminal-matrix.mjs"
  ));
} catch {
  cliAutoLinkMode = null; // backend landed alone: spec harness only
}

// [name, env, isTTY, expected]
const MATRIX = [
  ["iTerm2", { TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" }, true, "osc8"],
  ["iTerm2 minimal env", { TERM_PROGRAM: "iTerm.app" }, true, "osc8"],
  ["Windows Terminal", { WT_SESSION: "0f6f8f2a-guid", TERM: "xterm-256color" }, true, "osc8"],
  ["GNOME VTE 5004 (floor)", { VTE_VERSION: "5004", TERM: "xterm-256color" }, true, "osc8"],
  ["GNOME VTE 6003", { VTE_VERSION: "6003", TERM: "xterm-256color" }, true, "osc8"],
  ["VTE with TERM_PROGRAM=gnome-terminal", { TERM_PROGRAM: "gnome-terminal", VTE_VERSION: "5600" }, true, "osc8"],
  ["Apple Terminal.app", { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }, true, "plain"],
  ["VS Code terminal", { TERM_PROGRAM: "vscode", TERM: "xterm-256color" }, true, "plain"],
  ["unknown xterm", { TERM: "xterm-256color" }, true, "plain"],
  ["empty env", {}, true, "plain"],
  ["tmux", { TERM: "screen-256color", TMUX: "/tmp/tmux-501/default,1,0" }, true, "plain"],
  ["tmux inside iTerm2 (no TERM_PROGRAM passthrough)", { TERM: "tmux-256color", TMUX: "x" }, true, "plain"],
  ["SSH session", { TERM: "xterm-256color", SSH_TTY: "/dev/pts/0" }, true, "plain"],
  ["VTE 5003 (below floor)", { VTE_VERSION: "5003" }, true, "plain"],
  ["VTE 5000 crash-era", { VTE_VERSION: "5000" }, true, "plain"],
  ["VTE junk", { VTE_VERSION: "abc" }, true, "plain"],
  ["VTE empty", { VTE_VERSION: "" }, true, "plain"],
  ["WT_SESSION empty", { WT_SESSION: "" }, true, "plain"],
  ["TERM_PROGRAM lookalike", { TERM_PROGRAM: "iTerm.app.evil" }, true, "plain"],
  ["TERM_PROGRAM wrong case", { TERM_PROGRAM: "iterm.app" }, true, "plain"],
  ["iTerm2 non-TTY (piped)", { TERM_PROGRAM: "iTerm.app" }, false, "plain"],
  ["Windows Terminal non-TTY", { WT_SESSION: "guid" }, false, "plain"],
  ["GNOME non-TTY", { VTE_VERSION: "6003" }, false, "plain"],
  ["iTerm2 TERM=dumb", { TERM_PROGRAM: "iTerm.app", TERM: "dumb" }, true, "plain"],
  ["WT TERM=dumb", { WT_SESSION: "guid", TERM: "dumb" }, true, "plain"],
  ["iTerm2 CI", { TERM_PROGRAM: "iTerm.app", CI: "true" }, true, "plain"],
  ["GNOME CI", { VTE_VERSION: "6003", CI: "1" }, true, "plain"],
];

const approved = (over = {}) => ({
  id: "plus",
  type: "house",
  headline: "Join the Busker Plus waitlist for early access",
  displayDomain: "busker.example",
  destinationUrl: "https://busker.example/plus",
  advertiser: "Busker",
  status: "approved",
  approvedBy: "test-approver",
  approvedAt: "2026-12-23T00:00:00Z",
  impressionId: null,
  ...over,
});
const PLAIN_ROW =
  "[Ad] Busker: Join the Busker Plus waitlist for early access (/ad)";
const OSC8_ROW =
  "[Ad] Busker: \x1b]8;;https://busker.example/plus\x1b\\" +
  "Join the Busker Plus waitlist for early access\x1b]8;;\x1b\\";

describe("terminal matrix: link-mode detection spec", () => {
  test("every profile resolves to its settled mode", () => {
    for (const [name, env, isTTY, expected] of MATRIX)
      assert.equal(specLinkMode(env, isTTY), expected, name);
    assert.equal(MATRIX.filter(([, , , m]) => m === "osc8").length, 6);
    assert.equal(MATRIX.filter(([, , , m]) => m === "plain").length, 21);
  });

  test("CLI autoLinkMode parity across the whole matrix", (t) => {
    if (!cliAutoLinkMode) return t.skip("cli package not present");
    for (const [name, env, isTTY, expected] of MATRIX)
      assert.equal(cliAutoLinkMode(env, isTTY), expected, name);
  });
});

describe("terminal matrix: rendering per profile", () => {
  test("exact row per profile; label always first and visible", () => {
    for (const [name, env, isTTY, mode] of MATRIX) {
      const row = renderSlot(approved(), {
        width: 120,
        linkMode: specLinkMode(env, isTTY),
      });
      assert.equal(row, mode === "osc8" ? OSC8_ROW : PLAIN_ROW, name);
      assert.ok(row.startsWith(`${LABEL} Busker: `), name);
      if (mode === "plain") {
        assert.ok(row.endsWith(PLAIN_SUFFIX), name);
        assert.ok(!row.includes("\x1b"), name);
        assert.ok(!row.includes("busker.example"), name);
      } else {
        assert.ok(!row.includes(PLAIN_SUFFIX), name);
        assert.ok(row.indexOf("\x1b]8;") > row.indexOf("Busker: "), name);
        assert.equal(row.split("\x1b]8;").length - 1, 2, name);
      }
    }
  });

  test("OSC 8 carries impression id when present, empty params when not", () => {
    const withId = renderSlot(approved({ impressionId: "imp-1" }), {
      width: 120, linkMode: "osc8",
    });
    assert.ok(withId.includes("\x1b]8;id=imp-1;https://busker.example/plus\x1b\\"));
    assert.ok(OSC8_ROW.includes("\x1b]8;;https://"));
  });

  test("width matrix: <32 hides in every terminal, 32 keeps label+suffix", () => {
    for (const [name, env, isTTY] of MATRIX) {
      const mode = specLinkMode(env, isTTY);
      for (const width of [0, 20, MIN_WIDTH - 1])
        assert.equal(renderSlot(approved(), { width, linkMode: mode }), null,
          `${name} width ${width}`);
      const row32 = renderSlot(approved(), { width: MIN_WIDTH, linkMode: mode });
      assert.ok(row32.startsWith(`${LABEL} Busker: `), name);
      if (mode === "plain") assert.ok(row32.endsWith(`…${PLAIN_SUFFIX}`), name);
      else assert.ok(row32.includes("…\x1b]8;;\x1b\\"), name);
    }
  });

  test("unknown link mode throws, never silently falls back", () => {
    for (const bad of ["auto", "OSC8", "", "hyperlink"])
      assert.throws(
        () => renderSlot(approved(), { width: 120, linkMode: bad }),
        /unknown link_mode/,
      );
  });
});

describe("terminal matrix: placeholder + backend decision invariance", () => {
  test("placeholders render nothing in any terminal at any width", () => {
    for (const [name, env, isTTY] of MATRIX)
      for (const creative of PLACEHOLDER_HOUSE_CREATIVES)
        for (const width of [MIN_WIDTH, 80, 200])
          assert.equal(
            renderSlot(creative, { width, linkMode: specLinkMode(env, isTTY) }),
            null, `${name}/${creative.id}/${width}`,
          );
  });

  test("backend decision is terminal-independent; placeholder serves nothing", () => {
    const base = {
      enabled: true, plan: "guest", turnCount: 4, viewableTodayHouseTotal: 0,
    };
    const decisions = MATRIX.map(() => adsNext({ ...base }));
    for (const d of decisions) {
      assert.deepEqual(d, decisions[0]);
      assert.equal(d.ad, null);
      assert.equal(d.reason, "no_approved_creative");
      assert.ok(!JSON.stringify(d).includes("busker.example"));
    }
    const d = adsNext({ ...base, creatives: [approved()] });
    assert.equal(d.ad.label, LABEL);
    assert.equal(d.ad.id, "plus");
    for (const [, env, isTTY] of MATRIX) {
      const row = renderSlot(
        { ...approved(), impressionId: d.ad.impressionId },
        { width: 120, linkMode: specLinkMode(env, isTTY) },
      );
      assert.ok(row.startsWith(`${LABEL} `));
    }
  });

  test("eligibility identical across terminals: Plus/BYOK/first-3/cap hide", () => {
    const base = { enabled: true, creatives: [approved()] };
    for (const over of [
      { plan: "plus", turnCount: 9, viewableTodayHouseTotal: 0 },
      { plan: "byok", turnCount: 9, viewableTodayHouseTotal: 0 },
      { plan: "guest", turnCount: 3, viewableTodayHouseTotal: 0 },
      { plan: "guest", turnCount: 9, viewableTodayHouseTotal: 6 },
    ])
      assert.equal(adsNext({ ...base, ...over }).ad, null, JSON.stringify(over));
  });
});
