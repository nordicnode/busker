// Free + stealth model catalog for the CLI (ADR-0010).
//
// The catalog lists free, tool-calling models on OpenRouter and
// NVIDIA NIM. It is built nightly in CI (cli/scripts/build-free-models.mjs)
// and published to the `catalog` branch. Busker pays for none of it:
// every model runs on the user's own OpenRouter / NVIDIA key, direct
// from their machine to the provider (BYOK, ADR-0007). The catalog
// fetch itself carries no user data, key, prompt or path.
//
// Resolution order (never blocks a run on the network for long):
//   1. cache in the user's cache dir, fresh for 6 hours
//   2. refresh from the catalog URL (short timeout) when stale, when
//      the fork reported a vanished model, or when no cache exists
//   3. last good cache, however old
//   4. snapshot bundled with the CLI (free-models.snapshot.json)
//
// The remote file is untrusted input: only the two known provider
// ids are read, their base URLs and key env names come from this
// module (a catalog can never repoint a user's key), and every id,
// name and number is validated before it reaches the fork config.
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { egressDecision } from "./egress.mjs";
import { prewarmMarkerPath } from "./fork-light.mjs";
import { atomicWritePrivateFile } from "./user-config.mjs";

export const DEFAULT_CATALOG_URL =
  "https://raw.githubusercontent.com/nordicnode/busker/catalog/free-models.json";
export const CATALOG_SCHEMA = 1;
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 2500;
export const MAX_CATALOG_BYTES = 512 * 1024;
// Bound on models injected per provider: keeps the fork config small
// and inside validateForkConfigContent's node budget.
export const MAX_INJECTED_PER_PROVIDER = 30;

// Pinned locally, never taken from the remote catalog.
export const FREE_PROVIDERS = Object.freeze({
  "openrouter-free": Object.freeze({
    label: "OpenRouter (free models)",
    host: "openrouter.ai",
    baseURL: "https://openrouter.ai/api/v1",
    env: "OPENROUTER_API_KEY",
  }),
  "nvidia-free": Object.freeze({
    label: "NVIDIA NIM (free models)",
    host: "integrate.api.nvidia.com",
    baseURL: "https://integrate.api.nvidia.com/v1",
    env: "NVIDIA_API_KEY",
  }),
});

export const KNOWN_FLAGS = new Set(["free", "stealth", "alias", "router", "leaving-soon"]);

export const STEALTH_WARNING =
  "busker: heads up — this is a stealth model on OpenRouter. Stealth models are unreleased models " +
  "under a code name, and the provider may log your prompts and code and use them for training. " +
  "Don't send anything you would not want shared. To hide stealth models: " +
  "`busker config block-stealth on` (or BUSKER_BLOCK_STEALTH=1).";

export const STEALTH_BLOCKED_MESSAGE =
  "busker: stealth models are blocked by your settings (busker config block-stealth off to allow).";

const MODEL_ID = /^~?[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TOKENS = 100_000_000;

// ---------- paths ----------

export function freeModelsCacheDir(env = process.env) {
  return dirname(prewarmMarkerPath(env)); // ~/.cache/busker (or $XDG_CACHE_HOME/busker)
}

export function catalogCachePath(env = process.env) {
  return join(freeModelsCacheDir(env), "free-models.json");
}

export function staleMarkerPath(env = process.env) {
  return join(freeModelsCacheDir(env), "free-models.stale");
}

export function stealthAckPath(env = process.env) {
  return join(freeModelsCacheDir(env), "stealth-warning-shown");
}

export function snapshotPath() {
  return join(dirname(fileURLToPath(import.meta.url)), "free-models.snapshot.json");
}

// ---------- settings ----------

function truthy(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function falsy(value) {
  return ["0", "false", "no", "off"].includes(String(value ?? "").trim().toLowerCase());
}

/** BUSKER_FREE_MODELS=0 turns the whole feature off (no fetch, no providers). */
export function freeModelsEnabled(env = process.env) {
  return !falsy(env?.BUSKER_FREE_MODELS);
}

export function hasFreeProviderKey(env = process.env) {
  return Object.values(FREE_PROVIDERS).some(
    (p) => typeof env?.[p.env] === "string" && env[p.env].trim().length > 0,
  );
}

/** Stealth models blocked by env or persisted config (user-config.mjs blockStealth). */
export function stealthBlocked(env = process.env, userConfig = null) {
  if (truthy(env?.BUSKER_BLOCK_STEALTH)) return true;
  if (falsy(env?.BUSKER_BLOCK_STEALTH)) return false;
  return userConfig?.blockStealth === true;
}

/**
 * Catalog URL. BUSKER_FREE_MODELS_URL may point elsewhere (a fork's
 * own catalog) but must pass egress as an explicit user destination:
 * https, port 443, public host, no upstream/telemetry host.
 */
export function catalogUrl(env = process.env) {
  const override = typeof env?.BUSKER_FREE_MODELS_URL === "string" ? env.BUSKER_FREE_MODELS_URL.trim() : "";
  if (override) {
    return egressDecision(override, { explicit: true }).allow ? { url: override, explicit: true } : null;
  }
  return { url: DEFAULT_CATALOG_URL, explicit: false };
}

// ---------- validation ----------

function cleanName(value, id) {
  const raw = typeof value === "string" ? value : id;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
  return name || id;
}

function cleanInt(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_TOKENS ? value : undefined;
}

/**
 * Strictly validate a parsed catalog. Returns a clean catalog
 * ({ schema, providers: { id: { status, models[] } } }) or null.
 * Unknown providers, bad ids and unknown flags are dropped, never
 * passed through.
 */
export function validateCatalog(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.schema !== CATALOG_SCHEMA) return null;
  if (!raw.providers || typeof raw.providers !== "object") return null;
  const providers = {};
  for (const providerId of Object.keys(FREE_PROVIDERS)) {
    const entry = raw.providers[providerId];
    const list = Array.isArray(entry?.models) ? entry.models : [];
    const seen = new Set();
    const models = [];
    for (const m of list.slice(0, 1000)) {
      if (!m || typeof m.id !== "string" || !MODEL_ID.test(m.id)) continue;
      if (m.id.includes("..") || m.id.includes("//")) continue; // no path/URL material
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const flags = Array.isArray(m.flags)
        ? [...new Set(m.flags.filter((f) => typeof f === "string" && KNOWN_FLAGS.has(f)))].sort()
        : [];
      if (!flags.includes("free")) continue; // the catalog lists free models only
      const model = { id: m.id, name: cleanName(m.name, m.id), flags };
      const context = cleanInt(m.context);
      const output = cleanInt(m.output);
      if (context) model.context = context;
      if (output) model.output = output;
      if (typeof m.expires === "string" && DAY.test(m.expires)) model.expires = m.expires;
      models.push(model);
    }
    providers[providerId] = {
      status: typeof entry?.status === "string" ? entry.status.slice(0, 32) : "unknown",
      models,
    };
  }
  return { schema: CATALOG_SCHEMA, providers };
}

/** Drop models whose expiry has passed on the user's clock. */
export function withoutExpired(catalog, now = Date.now()) {
  if (!catalog) return catalog;
  const today = new Date(now).toISOString().slice(0, 10);
  const providers = {};
  for (const [id, p] of Object.entries(catalog.providers)) {
    providers[id] = { ...p, models: p.models.filter((m) => !(m.expires && m.expires <= today)) };
  }
  return { ...catalog, providers };
}

// ---------- loading ----------

function readJson(path, maxBytes = MAX_CATALOG_BYTES * 2) {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > maxBytes) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Cache record: { fetchedAt, url, catalog } or null. */
export function readCatalogCache(env = process.env) {
  const record = readJson(catalogCachePath(env));
  if (!record || typeof record !== "object") return null;
  const catalog = validateCatalog(record.catalog);
  const fetchedAt = Date.parse(record.fetchedAt);
  if (!catalog || !Number.isFinite(fetchedAt)) return null;
  return { catalog, fetchedAt };
}

export function readSnapshot(path = snapshotPath()) {
  return validateCatalog(readJson(path));
}

/**
 * Best catalog available without the network: cache (any age), then
 * the bundled snapshot. Expired models are removed on the user's
 * clock. Returns { catalog, source, fetchedAt } — catalog may be
 * null only if the snapshot is missing/corrupt.
 */
export function loadCatalogSync({ env = process.env, now = Date.now(), snapshot = snapshotPath() } = {}) {
  const cached = readCatalogCache(env);
  if (cached) {
    return { catalog: withoutExpired(cached.catalog, now), source: "cache", fetchedAt: cached.fetchedAt };
  }
  const snap = readSnapshot(snapshot);
  return { catalog: snap ? withoutExpired(snap, now) : null, source: snap ? "snapshot" : "none", fetchedAt: null };
}

export function markCatalogStale(env = process.env, now = Date.now()) {
  try {
    mkdirSync(freeModelsCacheDir(env), { recursive: true, mode: 0o700 });
    writeFileSync(staleMarkerPath(env), `${new Date(now).toISOString()}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// When the fork last reported a vanished model (ms), or null. The
// marker is never deleted (no deletion surface in the overlay): a
// refresh after the marker's time supersedes it.
function staleSince(env) {
  try {
    const raw = readFileSync(staleMarkerPath(env), "utf8").trim().slice(0, 64);
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : 0;
  } catch {
    return null;
  }
}

export function catalogNeedsRefresh({ env = process.env, now = Date.now() } = {}) {
  const cached = readCatalogCache(env);
  if (!cached) return true;
  const stale = staleSince(env);
  if (stale !== null && stale >= cached.fetchedAt) return true;
  return now - cached.fetchedAt >= CACHE_TTL_MS || cached.fetchedAt > now + 60_000;
}

async function readBounded(response, maxBytes) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("too_large");
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error("too_large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error("too_large");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Fetch and cache the catalog. Never throws; returns
 * { ok, reason }. A failed refresh leaves the old cache in place.
 */
export async function refreshCatalog({
  env = process.env,
  fetchFn = globalThis.fetch,
  now = Date.now(),
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  const target = catalogUrl(env);
  if (!target) return { ok: false, reason: "catalog_url_denied" };
  const decision = egressDecision(target.url, { explicit: target.explicit });
  if (!decision.allow) return { ok: false, reason: `egress_${decision.category}` };
  if (typeof fetchFn !== "function") return { ok: false, reason: "no_fetch" };
  let text;
  try {
    const response = await fetchFn(target.url, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, reason: `http_${response.status}` };
    text = await readBounded(response, MAX_CATALOG_BYTES);
  } catch (error) {
    return { ok: false, reason: error?.message === "too_large" ? "too_large" : "network" };
  }
  let catalog;
  try {
    catalog = validateCatalog(JSON.parse(text));
  } catch {
    catalog = null;
  }
  if (!catalog) return { ok: false, reason: "invalid_catalog" };
  try {
    atomicWritePrivateFile(
      catalogCachePath(env),
      JSON.stringify({ fetchedAt: new Date(now).toISOString(), catalog }) + "\n",
    );
  } catch {
    return { ok: false, reason: "cache_write_failed" };
  }
  return { ok: true, reason: "refreshed" };
}

/**
 * Wrapper start hook: refresh only when the feature is on, the user
 * has an OpenRouter or NVIDIA key (otherwise nothing would use it),
 * and the cache is stale or a vanished model was reported.
 */
export async function maybeRefreshCatalog({ env = process.env, fetchFn = globalThis.fetch, now = Date.now() } = {}) {
  if (!freeModelsEnabled(env)) return { ok: false, reason: "disabled" };
  if (!hasFreeProviderKey(env)) return { ok: false, reason: "no_key" };
  if (!catalogNeedsRefresh({ env, now })) return { ok: true, reason: "fresh_cache" };
  return refreshCatalog({ env, fetchFn, now });
}

// ---------- presentation + fork config ----------

export function isStealth(model) {
  return Array.isArray(model?.flags) && model.flags.includes("stealth");
}

/** Picker label: the model name plus Free / Stealth / Leaving soon tags. */
export function modelLabel(model) {
  const base = cleanName(model.name, model.id).replace(/\s*\((?:free)\)\s*$/i, "").trim() || model.id;
  const tags = ["Free"];
  if (isStealth(model)) tags.push("Stealth");
  if (model.flags?.includes("leaving-soon")) {
    tags.push(model.expires ? `Leaving soon (${model.expires})` : "Leaving soon");
  }
  return `${base} · ${tags.join(" · ")}`;
}

/** Order used for the picker cap and for fallback: steady models first. */
export function rankedModels(catalog, providerId, { blockStealth = false } = {}) {
  const list = catalog?.providers?.[providerId]?.models ?? [];
  const rank = (m) =>
    (m.flags.includes("leaving-soon") ? 2 : 0) + (isStealth(m) ? 1 : 0);
  return list
    .filter((m) => !(blockStealth && isStealth(m)))
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i)
    .map(({ m }) => m);
}

/**
 * opencode.json `provider` fragment for the two free providers (v1
 * config shape, migrated by upstream's own normalizer). Keys are env
 * references only; base URLs are the pinned constants above.
 */
export function freeProvidersConfig(catalog, { blockStealth = false } = {}) {
  const out = {};
  if (!catalog) return out;
  for (const [providerId, spec] of Object.entries(FREE_PROVIDERS)) {
    const models = rankedModels(catalog, providerId, { blockStealth }).slice(0, MAX_INJECTED_PER_PROVIDER);
    if (models.length === 0) continue;
    const entries = {};
    for (const m of models) {
      // cost 0 lets upstream's picker mark it Free natively too.
      const entry = { name: modelLabel(m), tool_call: true, cost: { input: 0, output: 0 } };
      if (m.context || m.output) {
        entry.limit = {};
        if (m.context) entry.limit.context = m.context;
        if (m.output) entry.limit.output = Math.min(m.output, m.context ?? m.output);
      }
      entries[m.id] = entry;
    }
    out[providerId] = {
      name: spec.label,
      npm: "@ai-sdk/openai-compatible",
      env: [spec.env],
      options: { baseURL: spec.baseURL, apiKey: `{env:${spec.env}}` },
      models: entries,
    };
  }
  return out;
}

// ---------- runtime lookups (fork-entry fetch shim, wrapper) ----------

/** Which free provider a request host belongs to, or null. */
export function providerForHost(host) {
  const h = String(host ?? "").toLowerCase().replace(/\.$/, "");
  for (const [id, spec] of Object.entries(FREE_PROVIDERS)) if (spec.host === h) return id;
  return null;
}

export function findModel(catalog, providerId, modelId) {
  return catalog?.providers?.[providerId]?.models?.find((m) => m.id === modelId) ?? null;
}

/**
 * Next free model after `failedId` on the same provider, skipping
 * `exclude` (ids already tried this session) and stealth models when
 * blocked. Wraps around the ranked list; null when nothing is left.
 */
export function pickFallback(catalog, providerId, failedId, { blockStealth = false, exclude = [] } = {}) {
  const ranked = rankedModels(catalog, providerId, { blockStealth });
  const skip = new Set([failedId, ...exclude]);
  const start = ranked.findIndex((m) => m.id === failedId);
  for (let step = 1; step <= ranked.length; step++) {
    const m = ranked[(Math.max(start, -1) + step + ranked.length) % ranked.length];
    if (m && !skip.has(m.id)) return m.id;
  }
  return null;
}

/** Route like "openrouter-free/<model>" -> { providerId, model } or null. */
export function freeRouteModel(catalog, route) {
  if (typeof route !== "string") return null;
  const i = route.indexOf("/");
  if (i <= 0) return null;
  const providerId = route.slice(0, i).toLowerCase();
  if (!FREE_PROVIDERS[providerId]) return null;
  const model = findModel(catalog, providerId, route.slice(i + 1));
  return model ? { providerId, model } : { providerId, model: null };
}

export function stealthAcked(env = process.env) {
  return existsSync(stealthAckPath(env));
}

export function ackStealth(env = process.env) {
  try {
    mkdirSync(freeModelsCacheDir(env), { recursive: true, mode: 0o700 });
    writeFileSync(stealthAckPath(env), `${new Date().toISOString()}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
