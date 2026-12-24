// DATA device/dashboard models (nordicnode0011@gmail.com).
// Selective repo-native landing: peer reported device 60/60,
// dashboard 53/53, but no exact source was available HAL-side
// (shared Space snapshot predates these groups, as with data-ops
// PR #87 and daily/cost/campaign PR #117); this is not verbatim.
// Pure and inert: coarse aggregate counts only, never device ids
// or identity/prompt/code/path content, exact-shape allowlists,
// junk fails closed (null, never a healthy verdict). Nothing
// here tracks devices, writes rollups, alerts, or authorises
// publication; serving stays disabled and the pool stays $0
// fail-closed.

type Obj = Record<string, unknown>;

function snap(input: unknown, keys: string[]): Obj | null {
  try {
    const v = JSON.parse(JSON.stringify(input)) as unknown;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const o = v as Obj;
    const ks = Object.keys(o);
    if (ks.length !== keys.length || !keys.every((k) => k in o)) return null;
    return o;
  } catch {
    return null;
  }
}
function int(v: unknown, lo = 0): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= lo ? v : null;
}

const PLATFORMS = ["linux", "macos", "windows", "other", "unknown"] as const;
// Cells below this many devices are small enough to single out a
// cohort; they are suppressed (count withheld), never published.
const SMALL_CELL = 5;

/** Device aggregate by coarse platform class only: platform rows
 * are a closed set with no duplicates, device counts must sum
 * exactly to the stated total, and sessions cannot be fewer than
 * the active devices that produced them. Small cells are
 * suppressed rather than reported. */
export function deviceAggregate(input: unknown) {
  const o = snap(input, ["total_devices", "platforms"]);
  if (!o || !Array.isArray(o.platforms) || o.platforms.length === 0 ||
      o.platforms.length > PLATFORMS.length) return null;
  const total = int(o.total_devices);
  if (total === null) return null;
  const seen = new Set<string>();
  let devices = 0, sessions = 0, suppressed = 0;
  const cells: { platform: string; devices: number | null;
    share_bps: number | null; suppressed: boolean }[] = [];
  for (const row of o.platforms) {
    const r = snap(row, ["platform", "devices", "sessions"]);
    if (!r || typeof r.platform !== "string" ||
        !(PLATFORMS as readonly string[]).includes(r.platform) ||
        seen.has(r.platform)) return null;
    seen.add(r.platform);
    const dev = int(r.devices), ses = int(r.sessions);
    if (dev === null || ses === null || ses < dev) return null;
    devices += dev; sessions += ses;
    if (!Number.isSafeInteger(devices + sessions)) return null;
    const small = dev > 0 && dev < SMALL_CELL;
    if (small) suppressed += 1;
    cells.push({
      platform: r.platform,
      devices: small ? null : dev,
      share_bps: small || total === 0 ? null
        : Math.floor(dev * 10000 / total),
      suppressed: small,
    });
  }
  if (devices !== total) return null;
  // Complementary (secondary) suppression: total_devices is
  // published, so a single withheld cell equals total minus the
  // published cells and the suppression hid nothing (bug hunt
  // a3fc477..77274be). With exactly one small cell, also withhold
  // the smallest other non-zero cell; when no such cell exists the
  // small cell IS the total, so the totals are withheld instead.
  let totalsWithheld = false;
  if (suppressed === 1) {
    let partner = -1;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i]!;
      if (c.suppressed || c.devices === null || c.devices === 0) continue;
      if (partner === -1 || c.devices < (cells[partner]!.devices as number)) {
        partner = i;
      }
    }
    if (partner === -1) {
      totalsWithheld = true;
    } else {
      const c = cells[partner]!;
      cells[partner] = { platform: c.platform, devices: null,
        share_bps: null, suppressed: true };
      suppressed += 1;
    }
  }
  return {
    total_devices: totalsWithheld ? null : total,
    total_sessions: totalsWithheld ? null : sessions,
    sessions_per_device_bps: totalsWithheld || total === 0 ? null
      : Math.floor(sessions * 10000 / total),
    cells,
    suppressed_cells: suppressed,
    publish_authorized: false as const,
  };
}

const PANELS = ["traffic", "cost", "campaign", "device"] as const;
const MAX_AGE_CAP_MS = 7 * 86_400_000;

/** Dashboard freshness snapshot: the required panels must all be
 * present exactly once, no panel may be timestamped in the
 * future, and a panel older than the stated max age is stale.
 * The dashboard is fresh only when every panel is; stale data is
 * reported stale, never presented as live. */
export function dashboardSnapshot(input: unknown) {
  const o = snap(input, ["now_ms", "max_age_ms", "panels"]);
  if (!o || !Array.isArray(o.panels) ||
      o.panels.length !== PANELS.length) return null;
  const now = int(o.now_ms), maxAge = int(o.max_age_ms, 1);
  if (now === null || maxAge === null || maxAge > MAX_AGE_CAP_MS) return null;
  const seen = new Set<string>();
  const panels: { panel: string; age_ms: number; rows: number;
    stale: boolean }[] = [];
  for (const row of o.panels) {
    const r = snap(row, ["panel", "updated_ms", "rows"]);
    if (!r || typeof r.panel !== "string" ||
        !(PANELS as readonly string[]).includes(r.panel) ||
        seen.has(r.panel)) return null;
    seen.add(r.panel);
    const updated = int(r.updated_ms), rows = int(r.rows);
    if (updated === null || rows === null || updated > now) return null;
    const age = now - updated;
    panels.push({ panel: r.panel, age_ms: age, rows,
      stale: age > maxAge });
  }
  const stale = panels.filter((p) => p.stale).map((p) => p.panel);
  return {
    fresh: stale.length === 0,
    stale_panels: stale,
    oldest_age_ms: Math.max(...panels.map((p) => p.age_ms)),
    panels,
    publish_authorized: false as const,
    alert_authorized: false as const,
  };
}
