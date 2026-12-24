// Accessibility gate for terminal output: colour is never the
// only carrier of meaning, NO_COLOR always wins, no flashing.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// accessibility module (2026-12-23, reported 7,945 B sha256
// 87a73671..., ok43; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes — precedent
// PR #34/#37/#53).
//
// Contract: status must carry a text label (colour/icon alone is
// refused), foreground/background pairs must meet WCAG AA
// contrast for normal text (4.5:1), blinking/flashing above
// 3 per second is banned outright, reduced-motion disables
// animation, and a plain/screen-reader rendering strips ANSI
// escapes and box-drawing decoration while keeping the words.
// Junk input fails closed. Policy enforcement only, not legal
// clearance; no licence assumed or granted, ship stays NO-GO.

export const MIN_CONTRAST_RATIO = 4.5;
export const MAX_FLASHES_PER_SECOND = 3;

const refuse = (reason) => Object.freeze({ ok: false, reason });
const HEX = /^#([0-9a-fA-F]{6})$/;
// ANSI CSI/OSC escapes and C0 controls except tab/newline.
const ANSI = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const BOX = /[─-╿▀-▟]/g;

function luminance(hex) {
  const m = HEX.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const chan = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * chan((n >> 16) & 255) +
    0.7152 * chan((n >> 8) & 255) +
    0.0722 * chan(n & 255)
  );
}

/** WCAG contrast ratio between two #rrggbb colours, or null. */
export function contrastRatio(foreground, background) {
  if (typeof foreground !== "string" || typeof background !== "string")
    return null;
  const a = luminance(foreground);
  const b = luminance(background);
  if (a === null || b === null) return null;
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A status indicator is accessible only with a non-empty text
 * label; colour or icon alone never suffices.
 */
export function assessStatusIndicator(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const label = input.label;
    if (typeof label !== "string" || label.trim().length === 0)
      return refuse("label_required");
    if (label.length > 80 || /[\x00-\x1f\x7f]/.test(label))
      return refuse("label_invalid");
    return Object.freeze({ ok: true, label: label.trim() });
  } catch {
    return refuse("unreadable_input");
  }
}

/**
 * Assess a terminal presentation config. NO_COLOR (any presence,
 * per the spec) and reduced motion are honoured unconditionally;
 * colour pairs, flashing, and animation are gated.
 */
export function assessTerminalAccessibility(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const noColor = input.noColorPresent === true;
    const reducedMotion = input.reducedMotion === true;
    const flashes = input.flashesPerSecond ?? 0;
    if (
      typeof flashes !== "number" ||
      !Number.isFinite(flashes) ||
      flashes < 0 ||
      flashes > MAX_FLASHES_PER_SECOND
    )
      return refuse("flashing_banned");
    if (input.blink === true) return refuse("flashing_banned");
    const animated = input.animated === true && !reducedMotion;
    const pairs = input.colorPairs ?? [];
    if (!Array.isArray(pairs) || pairs.length > 64)
      return refuse("color_pairs_invalid");
    if (!noColor) {
      for (const pair of pairs) {
        if (!pair || typeof pair !== "object") return refuse("color_pair_invalid");
        const ratio = contrastRatio(pair.foreground, pair.background);
        if (ratio === null) return refuse("color_pair_invalid");
        if (ratio < MIN_CONTRAST_RATIO) return refuse("contrast_too_low");
      }
    }
    return Object.freeze({
      ok: true,
      colorEnabled: !noColor,
      animated,
      plainTextAvailable: true,
    });
  } catch {
    return refuse("unreadable_input");
  }
}

/**
 * Plain rendering for screen readers / NO_COLOR: strips ANSI
 * escapes, box-drawing decoration, and stray controls, keeping
 * the words and line structure. Non-strings render empty.
 */
export function renderPlainText(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(ANSI, "")
    .replace(BOX, " ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/[ \t]+$/gm, "");
}
