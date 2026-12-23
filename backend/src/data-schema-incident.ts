// DATA schema/incident decision models (nordicnode0011@gmail.com:
// schema 45/45, incident 49/49 reported). Selective repo-native
// landing: no exact source was available HAL-side (shared Space
// snapshot predates these groups, as with data-ops), so this is
// not verbatim. Pure and inert: slug metadata and aggregate
// minutes only, never SQL, identity, prompt/code/path content,
// exact-shape allowlists, junk fails closed (null, never a
// healthy/resolved verdict). Nothing here applies a migration,
// opens/closes a real incident, or sends a notification; serving
// stays disabled and the pool stays $0 fail-closed.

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
const SLUG = /^[a-z][a-z0-9_]{1,63}$/;
const TYPES = new Set(["integer", "real", "text", "blob", "boolean"]);

type Column = { name: string; type: string; nullable: boolean };
type Table = { name: string; columns: Map<string, Column> };

function parseSchema(input: unknown): { version: number;
  tables: Map<string, Table> } | null {
  const o = snap(input, ["version", "tables"]);
  if (!o || !Array.isArray(o.tables) || o.tables.length === 0 ||
      o.tables.length > 1000) return null;
  const version = int(o.version, 1);
  if (version === null) return null;
  const tables = new Map<string, Table>();
  for (const raw of o.tables) {
    const t = snap(raw, ["name", "columns"]);
    if (!t || typeof t.name !== "string" || !SLUG.test(t.name) ||
        tables.has(t.name) || !Array.isArray(t.columns) ||
        t.columns.length === 0 || t.columns.length > 1000) return null;
    const columns = new Map<string, Column>();
    for (const craw of t.columns) {
      const c = snap(craw, ["name", "type", "nullable"]);
      if (!c || typeof c.name !== "string" || !SLUG.test(c.name) ||
          columns.has(c.name) || typeof c.type !== "string" ||
          !TYPES.has(c.type) || typeof c.nullable !== "boolean")
        return null;
      columns.set(c.name,
        { name: c.name, type: c.type, nullable: c.nullable });
    }
    tables.set(t.name, { name: t.name, columns });
  }
  return { version, tables };
}

/** Schema drift: expected vs observed slug metadata. Missing or
 * extra tables/columns and type/nullability mismatches are drift;
 * a version going backwards, or any removal, is destructive and
 * requires approval. The verdict never applies a migration. */
export function schemaDrift(expected: unknown, observed: unknown) {
  const e = parseSchema(expected);
  const o = parseSchema(observed);
  if (!e || !o) return null;
  const missing_tables: string[] = [];
  const extra_tables: string[] = [];
  const missing_columns: string[] = [];
  const extra_columns: string[] = [];
  const mismatched_columns: string[] = [];
  for (const [name, table] of e.tables) {
    const seen = o.tables.get(name);
    if (!seen) { missing_tables.push(name); continue; }
    for (const [cname, col] of table.columns) {
      const scol = seen.columns.get(cname);
      if (!scol) missing_columns.push(`${name}.${cname}`);
      else if (scol.type !== col.type || scol.nullable !== col.nullable)
        mismatched_columns.push(`${name}.${cname}`);
    }
    for (const cname of seen.columns.keys())
      if (!table.columns.has(cname)) extra_columns.push(`${name}.${cname}`);
  }
  for (const name of o.tables.keys())
    if (!e.tables.has(name)) extra_tables.push(name);
  for (const list of [missing_tables, extra_tables, missing_columns,
    extra_columns, mismatched_columns]) list.sort();
  const drift_count = missing_tables.length + extra_tables.length +
    missing_columns.length + extra_columns.length +
    mismatched_columns.length;
  const destructive = o.version < e.version ||
    missing_tables.length > 0 || missing_columns.length > 0;
  return {
    status: drift_count === 0 && o.version === e.version
      ? "ok" as const : "drift" as const,
    expected_version: e.version, observed_version: o.version,
    missing_tables, extra_tables, missing_columns, extra_columns,
    mismatched_columns, drift_count,
    requires_approval: destructive || drift_count > 0,
    apply_authorized: false as const,
  };
}

const STATES = ["opened", "acknowledged", "mitigated", "resolved"] as const;
type State = typeof STATES[number];
const NEXT: Record<string, State[]> = {
  start: ["opened"],
  opened: ["acknowledged", "mitigated", "resolved"],
  acknowledged: ["mitigated", "resolved"],
  mitigated: ["resolved", "opened"], // reopen after mitigation
  resolved: ["opened"], // reopen
};

/** Incident lifecycle over slug metadata and minute stamps.
 * Transitions must follow opened -> acknowledged -> mitigated ->
 * resolved (reopen allowed from mitigated/resolved); rewound or
 * out-of-order stamps and junk refuse the whole verdict. An
 * unacknowledged critical older than escalate_after_minutes
 * escalates. This never notifies anyone. */
export function incidentLifecycle(input: unknown) {
  const o = snap(input, ["kind", "source", "severity", "events",
    "now_minute", "escalate_after_minutes"]);
  if (!o || typeof o.kind !== "string" || !SLUG.test(o.kind) ||
      typeof o.source !== "string" || !SLUG.test(o.source) ||
      (o.severity !== "warning" && o.severity !== "critical") ||
      !Array.isArray(o.events) || o.events.length === 0 ||
      o.events.length > 1000) return null;
  const now = int(o.now_minute);
  const escalateAfter = int(o.escalate_after_minutes, 1);
  if (now === null || escalateAfter === null) return null;
  let state = "start";
  let prev = -1;
  let openedAt: number | null = null;
  let ackAt: number | null = null;
  let resolvedAt: number | null = null;
  let reopens = 0;
  for (const raw of o.events) {
    const e = snap(raw, ["state", "at_minute"]);
    if (!e || typeof e.state !== "string" ||
        !(STATES as readonly string[]).includes(e.state)) return null;
    const at = int(e.at_minute);
    if (at === null || at < prev || at > now) return null;
    if (!NEXT[state]?.includes(e.state as State)) return null;
    if (e.state === "opened") {
      if (state !== "start") reopens++;
      openedAt = at; ackAt = null; resolvedAt = null;
    } else if (e.state === "acknowledged") ackAt = at;
    else if (e.state === "resolved") resolvedAt = at;
    state = e.state;
    prev = at;
  }
  if (openedAt === null) return null;
  const open = state !== "resolved";
  const age = (resolvedAt ?? now) - openedAt;
  const escalate = open && o.severity === "critical" &&
    ackAt === null && now - openedAt >= escalateAfter;
  return {
    kind: o.kind, source: o.source, severity: o.severity,
    status: state as State, open, reopens,
    age_minutes: age,
    time_to_ack_minutes: ackAt === null ? null : ackAt - openedAt,
    time_to_resolve_minutes:
      resolvedAt === null ? null : resolvedAt - openedAt,
    escalate, notification_authorized: false as const,
  };
}
