// Terminal matrix harness for B-020 acceptance: visual check in the
// three allowlisted terminals (iTerm2, Windows Terminal, GNOME/VTE)
// plus every plain-fallback environment, label always visible.
//
// Link mode comes from autoLinkMode below (the single OSC 8
// allowlist) and rows come from overlay.mjs renderHouseAd, the CLI
// chrome renderer on main. The matrix pins the expected mode per
// environment so an allowlist change that silently flips a terminal
// to/from OSC 8 fails here first. Pure: no I/O, no clock, no
// network, env is supplied per case, never read from the process.
//
// Adapted on landing (HAL): Space version imported ads.mjs /
// ads-command.mjs, which are not on main. autoLinkMode is
// implemented here to the settled spec (backend terminal-matrix
// test parity-checks it), and rendering/checks match overlay.mjs
// rows ([Ad] Sponsored label, plain row shows display domain).
// Serving stays disabled by default in overlay/backend; this
// harness renders a test fixture only and serves nothing.

import { renderHouseAd } from "./overlay.mjs";

export const LABEL = "[Ad]";
export const MIN_WIDTH = 32;

// OSC 8 allowlist, TTY only: iTerm2, Windows Terminal, GNOME/VTE
// >= 5004. Everything else plain: unknown terminals, non-TTY,
// TERM=dumb, CI. Env supplied by caller, never the process env here.
export function autoLinkMode(env = {}, isTTY = false) {
  if (!isTTY || env.TERM === "dumb" || env.CI) return "plain";
  if (env.TERM_PROGRAM === "iTerm.app" || env.WT_SESSION) return "osc8";
  const vte = Number.parseInt(env.VTE_VERSION ?? "", 10);
  if (Number.isFinite(vte) && vte >= 5004) return "osc8";
  return "plain";
}

// Render fixture only: type house so overlay will draw it,
// busker.dev destination, never a shipped/serving creative.
export const MATRIX_FIXTURE_CREATIVE = Object.freeze({
  id: "matrix-fixture",
  type: "house",
  headline: "Headline a",
  displayDomain: "busker.dev",
  destinationUrl: "https://busker.dev/plus",
  advertiser: "Busker",
  status: "approved",
  approvedBy: "matrix-harness",
  approvedAt: 1766505600,
  impressionId: "imp_matrix",
});

// Placeholder-shaped creatives: pending, .example destinations.
// They must render nothing in every terminal.
export const PLACEHOLDER_MATRIX_CREATIVES = Object.freeze([
  Object.freeze({
    id: "waitlist", type: "house",
    headline: "Join the Busker waitlist for launch updates",
    displayDomain: "busker.example",
    destinationUrl: "https://busker.example/waitlist",
    advertiser: "Busker", status: "pending",
  }),
  Object.freeze({
    id: "plus", type: "house",
    headline: "Join the Busker Plus waitlist for early access",
    displayDomain: "busker.example",
    destinationUrl: "https://busker.example/plus",
    advertiser: "Busker", status: "pending",
  }),
]);

// family: iterm2 | windows-terminal | gnome | plain.
// activation is operator metadata for the manual visual pass
// (how a human opens the link); it drives no logic.
export const TERMINAL_MATRIX = Object.freeze([
  { id: "iterm2-tty", family: "iterm2", name: "iTerm2 TTY",
    env: { TERM_PROGRAM: "iTerm.app" }, isTTY: true,
    expectedLinkMode: "osc8", activation: "cmd-click" },
  { id: "iterm2-non-tty", family: "plain", name: "iTerm2 non-TTY (pipe)",
    env: { TERM_PROGRAM: "iTerm.app" }, isTTY: false,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "iterm2-ci", family: "plain", name: "iTerm2 under CI",
    env: { TERM_PROGRAM: "iTerm.app", CI: "true" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "windows-terminal-tty", family: "windows-terminal",
    name: "Windows Terminal TTY",
    env: { WT_SESSION: "matrix-session" }, isTTY: true,
    expectedLinkMode: "osc8", activation: "ctrl-click" },
  { id: "windows-terminal-empty-session", family: "plain",
    name: "Windows Terminal empty WT_SESSION",
    env: { WT_SESSION: "" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "windows-terminal-non-tty", family: "plain",
    name: "Windows Terminal non-TTY (pipe)",
    env: { WT_SESSION: "matrix-session" }, isTTY: false,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "windows-terminal-term-dumb", family: "plain",
    name: "Windows Terminal TERM=dumb",
    env: { WT_SESSION: "matrix-session", TERM: "dumb" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "gnome-vte-5004", family: "gnome", name: "GNOME VTE 5004 (floor)",
    env: { VTE_VERSION: "5004" }, isTTY: true,
    expectedLinkMode: "osc8", activation: "ctrl-click" },
  { id: "gnome-vte-newer", family: "gnome", name: "GNOME VTE 6003",
    env: { VTE_VERSION: "6003" }, isTTY: true,
    expectedLinkMode: "osc8", activation: "ctrl-click" },
  { id: "gnome-vte-5003", family: "plain", name: "GNOME VTE 5003 (below floor)",
    env: { VTE_VERSION: "5003" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "gnome-vte-junk", family: "plain", name: "GNOME VTE unparsable",
    env: { VTE_VERSION: "junk" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "gnome-vte-non-tty", family: "plain", name: "GNOME VTE non-TTY (pipe)",
    env: { VTE_VERSION: "6003" }, isTTY: false,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "apple-terminal", family: "plain", name: "Apple Terminal",
    env: { TERM_PROGRAM: "Apple_Terminal" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "vscode-terminal", family: "plain", name: "VS Code terminal",
    env: { TERM_PROGRAM: "vscode" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "unknown-xterm", family: "plain", name: "Unknown xterm",
    env: { TERM: "xterm-256color" }, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "empty-env-tty", family: "plain", name: "Empty env TTY",
    env: {}, isTTY: true,
    expectedLinkMode: "plain", activation: "/ad" },
  { id: "empty-env-non-tty", family: "plain", name: "Empty env non-TTY",
    env: {}, isTTY: false,
    expectedLinkMode: "plain", activation: "/ad" },
].map((c) => Object.freeze({ ...c, env: Object.freeze({ ...c.env }) })));

export const MATRIX_FAMILIES = Object.freeze(
  ["iterm2", "windows-terminal", "gnome", "plain"]);

// Visible text of a rendered row: OSC 8 sequences removed, exactly
// what the terminal shows.
export function visibleText(row) {
  if (row === null || row === undefined) return null;
  return row.replace(/\x1b\]8;[^\x1b]*\x1b\\/g, "");
}

function checkRow({ row, linkMode, creative, width }) {
  const failures = [];
  if (row === null) {
    // Unfittable at this width (label+advertiser+suffix leave no
    // headline cell) suppresses whole — a pass, never a partial
    // row. Junk width / missing row for other reasons still fails.
    const legacy = renderHouseAd(creative, { link: linkMode === "osc8" });
    if (legacy !== null && Number.isFinite(width) && width >= MIN_WIDTH) {
      const overhead = visibleText(legacy).length -
        String(creative.headline ?? "").length;
      if (Math.floor(width) - overhead < 1) return [];
    }
    return ["row_missing"];
  }
  const visible = visibleText(row);
  if (!visible.startsWith(`${LABEL} `)) failures.push("label_not_first");
  if (visible.includes("https://")) failures.push("destination_in_visible_text");
  if (row.includes("\n")) failures.push("row_not_single_line");
  if (linkMode === "osc8") {
    if (!row.includes("\x1b]8;")) failures.push("osc8_opener_missing");
    if (row.split("\x1b]8;").length - 1 !== 2)
      failures.push("osc8_sequence_count");
    if (!row.includes(creative.destinationUrl))
      failures.push("osc8_destination_missing");
    // Label sits outside the link: it precedes the opener.
    if (row.indexOf(LABEL) > row.indexOf("\x1b]8;"))
      failures.push("label_inside_link");
  } else {
    if (row.includes("\x1b")) failures.push("escape_in_plain_row");
    if (!row.endsWith(`(${creative.displayDomain})`))
      failures.push("plain_domain_fallback_missing");
    if (row.includes(creative.destinationUrl))
      failures.push("destination_in_plain_row");
  }
  return failures;
}

// Run one matrix case. width <32 hides the slot in every terminal;
// that is a pass only when the row is absent, never a partial row.
export function runTerminalCase(testCase, {
  creative = MATRIX_FIXTURE_CREATIVE, width = 80,
} = {}) {
  const linkMode = autoLinkMode(testCase.env ?? {}, Boolean(testCase.isTTY));
  const row = width < MIN_WIDTH
    ? null
    : renderHouseAd(creative, { link: linkMode === "osc8", width });
  const failures = [];
  if (linkMode !== testCase.expectedLinkMode)
    failures.push(
      `link_mode:${linkMode}!=${testCase.expectedLinkMode}`);
  if (width < MIN_WIDTH) {
    if (row !== null) failures.push("row_shown_below_min_width");
  } else {
    failures.push(...checkRow({ row, linkMode, creative, width }));
  }
  return {
    id: testCase.id, family: testCase.family, name: testCase.name,
    activation: testCase.activation ?? null,
    linkMode, expectedLinkMode: testCase.expectedLinkMode,
    width, row, visibleText: visibleText(row),
    labelVisible: row !== null &&
      visibleText(row).startsWith(`${LABEL} `),
    hasOsc8: row !== null && row.includes("\x1b]8;"),
    hasAdFallback: row !== null && linkMode === "plain",
    pass: failures.length === 0, failures,
  };
}

export function runTerminalMatrix({
  cases = TERMINAL_MATRIX,
  creative = MATRIX_FIXTURE_CREATIVE, width = 80,
} = {}) {
  return cases.map((c) => runTerminalCase(c, { creative, width }));
}

// Placeholder safety across the whole matrix: placeholder-shaped
// creatives render nothing in any terminal, whatever the link mode.
export function placeholderMatrixCheck({
  cases = TERMINAL_MATRIX, width = 80,
  creatives = PLACEHOLDER_MATRIX_CREATIVES,
} = {}) {
  const served = [];
  for (const creative of creatives)
    for (const c of cases) {
      const linkMode = autoLinkMode(c.env ?? {}, Boolean(c.isTTY));
      const row = width < MIN_WIDTH
        ? null
        : renderHouseAd(creative, { link: linkMode === "osc8", width });
      if (row !== null)
        served.push({ creativeId: creative.id, caseId: c.id, linkMode });
    }
  return {
    creatives: creatives.length,
    cases: cases.length, served, pass: served.length === 0,
  };
}

export function summarizeTerminalMatrix(results) {
  const byFamily = {};
  for (const family of MATRIX_FAMILIES)
    byFamily[family] = { total: 0, passed: 0, failed: 0 };
  for (const r of results) {
    const bucket = byFamily[r.family] ??
      (byFamily[r.family] = { total: 0, passed: 0, failed: 0 });
    bucket.total += 1;
    if (r.pass) bucket.passed += 1; else bucket.failed += 1;
  }
  const shown = results.filter((r) => r.row !== null);
  return {
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    byFamily,
    allLabelVisible: shown.length > 0 && shown.every((r) => r.labelVisible),
    osc8Cases: results.filter((r) => r.linkMode === "osc8").length,
    plainCases: results.filter((r) => r.linkMode === "plain").length,
  };
}

// Plain-text report for the manual visual pass. ESC is escaped as
// \x1b so the report itself never carries live OSC 8.
export function formatTerminalMatrix(results) {
  const esc = (s) => s === null ? "(hidden)" : s.replace(/\x1b/g, "\\x1b");
  const lines = results.map((r) =>
    `${r.pass ? "PASS" : "FAIL"} ${r.id} [${r.family}] ` +
    `mode=${r.linkMode} activate=${r.activation ?? "-"} ` +
    `visible=${JSON.stringify(r.visibleText)} row=${esc(r.row)}` +
    (r.failures.length ? ` failures=${r.failures.join(",")}` : ""));
  const s = summarizeTerminalMatrix(results);
  lines.push(
    `matrix ${s.passed}/${s.total} pass ` +
    `(osc8 ${s.osc8Cases}, plain ${s.plainCases}, ` +
    `label-visible ${s.allLabelVisible ? "all" : "NO"})`);
  return lines.join("\n") + "\n";
}
