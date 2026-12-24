// `/ad` command — plain-terminal fallback for the house-ad slot.
//
// When OSC 8 links are unavailable the slot renders
// `[Ad] Busker: <headline> (/ad)`; typing `/ad` opens the destination
// of the creative currently stored by the overlay host. Security
// contract: the destination comes ONLY from that stored creative —
// never from user input, arguments, or the network — and only after
// validateCreative passes (approved + approver, https destination
// matching the display domain, no controls). Placeholder creatives
// are pending/.example and therefore never open. One open per stored
// impression: repeat `/ad` is a deduped no-op until the host stores
// a new creative. Opening itself is an injected stub: this module
// performs no network I/O and launches nothing by default; the host
// supplies the real platform opener on landing.

import {
  LABEL, creativeExpiryReason, normalizeCreative, validateCreative,
} from "./house.mjs";

export const AD_COMMAND = "/ad";

export const AD_USAGE = `usage: /ad

Open the destination of the house ad currently shown above the input.
No arguments; the destination is the stored creative's, never typed.
Placeholder creatives never open. No network.
`;

// Exact slash command only: "/ad" with optional surrounding space.
// "/ad <anything>" is not this command (no user-supplied destination).
export function parseAdCommand(input) {
  if (typeof input !== "string") return { matched: false };
  const text = input.trim();
  if (text === AD_COMMAND) return { matched: true };
  if (text === "/ad --help" || text === "/ad -h")
    return { matched: true, help: true };
  if (text.startsWith("/ad ") || text.startsWith("/ad\t"))
    return { matched: true, error: "/ad takes no arguments" };
  return { matched: false };
}

export const isAdCommand = (input) => parseAdCommand(input).matched;

// Pure resolution: may this stored creative open, and to where?
// `now`/`expiresAt` (epoch ms) are host-supplied; an expired stored
// creative no longer opens.
export function resolveAdOpen(stored, { now = null } = {}) {
  if (!stored)
    return { ok: false, reasons: ["no_stored_creative"],
             creativeId: null, destinationUrl: null };
  const creative = normalizeCreative(stored);
  const errors = validateCreative(creative);
  if (errors.length)
    return { ok: false, reasons: errors,
             creativeId: creative.id || null, destinationUrl: null };
  // Expiry remainder: junk expiry, an ISO expiry, or an expiry
  // with no host clock to prove it unexpired never opens (the
  // old numeric-only check opened all three).
  const expiry = creativeExpiryReason(stored, now);
  if (expiry)
    return { ok: false,
             reasons: [expiry === "creative_expired"
               ? "stored_creative_expired" : expiry],
             creativeId: creative.id, destinationUrl: null };
  return {
    ok: true,
    reasons: [],
    creativeId: creative.id,
    impressionId: creative.impressionId,
    advertiser: creative.advertiser,
    displayDomain: creative.displayDomain,
    destinationUrl: creative.destinationUrl,
  };
}

// Stub opener: records instead of launching/fetching anything.
export function createStubOpener() {
  const calls = [];
  return Object.freeze({
    calls,
    open(destinationUrl) {
      calls.push(destinationUrl);
      return { opened: true, stub: true, destinationUrl };
    },
  });
}

// Stateful handler the overlay host owns: remember() the creative it
// rendered, invoke() on `/ad`. `open(url)` and `onClick(event)` are
// host-injected; defaults are the recording stub and a no-op.
export function createAdCommand({ open, onClick } = {}) {
  const opener = open ?? createStubOpener().open;
  let stored = null;
  let openedKey = null; // dedupe: one open per stored impression

  const keyOf = (resolved) =>
    resolved.impressionId ?? `creative:${resolved.creativeId}`;

  return Object.freeze({
    remember(creative) {
      stored = creative ?? null;
      openedKey = null;
      return stored;
    },
    clear() { stored = null; openedKey = null; },
    current: () => stored,
    invoke(input = AD_COMMAND, { now = null } = {}) {
      const parsed = parseAdCommand(input);
      if (!parsed.matched)
        return { handled: false, opened: false, reasons: ["not_ad_command"] };
      if (parsed.help)
        return { handled: true, opened: false, help: AD_USAGE, reasons: [] };
      if (parsed.error)
        return { handled: true, opened: false, reasons: [parsed.error] };
      const resolved = resolveAdOpen(stored, { now });
      if (!resolved.ok)
        return { handled: true, opened: false, ...resolved };
      if (openedKey === keyOf(resolved))
        return { handled: true, opened: false, duplicate: true, ...resolved };
      const result = opener(resolved.destinationUrl);
      openedKey = keyOf(resolved);
      onClick?.({
        type: "clicked",
        creativeId: resolved.creativeId,
        impressionId: resolved.impressionId,
      });
      return { handled: true, opened: true, duplicate: false,
               ...resolved, openerResult: result ?? null };
    },
  });
}

// One-shot CLI-shaped runner (host/tests): stored creative and opener
// are injected deps; argv may only be [] or --help, never a URL.
// Exit 0 handled (opened or cleanly refused), 2 bad usage.
export function runAdCommand(argv = [], {
  stored = null,
  open,
  onClick,
  now = null,
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
} = {}) {
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    stdout(AD_USAGE);
    return 0;
  }
  if (argv.length) {
    stderr(`busker /ad: takes no arguments\n${AD_USAGE}`);
    return 2;
  }
  const command = createAdCommand({ open, onClick });
  command.remember(stored);
  const result = command.invoke(AD_COMMAND, { now });
  if (result.opened)
    stdout(`Opening ${LABEL} ${result.advertiser}: ${result.destinationUrl}\n`);
  else
    stdout(`No ad to open (${result.reasons.join(", ")})\n`);
  return 0;
}
