#!/usr/bin/env node
// Free + stealth model catalog builder (ADR-0010).
//
//   node cli/scripts/build-free-models.mjs --out free-models.json
//       [--previous prev.json] [--denylist cli/catalog/denylist.json]
//       [--now 2026-12-24T00:00:00Z]
//
// Runs in CI (.github/workflows/free-models.yml, nightly + manual),
// never in the user's CLI. It reads three public lists, no key needed:
//   - OpenRouter  GET https://openrouter.ai/api/v1/models
//   - NVIDIA NIM  GET https://integrate.api.nvidia.com/v1/models
//   - models.dev  GET https://models.dev/api.json  (metadata only;
//     the CLI itself never contacts models.dev, egress.mjs denies it)
// and writes a deterministic, sorted free-models.json. Busker pays
// no inference: every model listed here is used with the user's own
// OpenRouter / NVIDIA key, direct from their machine (ADR-0007).
//
// NVIDIA_API_KEY (optional repo secret) enables a 1-token tool-call
// probe for NVIDIA models that models.dev does not know yet. Without
// it those models are listed under `unverified` and excluded; the
// job still succeeds.
//
// Safety: a provider whose fetch fails, or whose model count drops by
// more than half against the previous file, keeps its previous
// entries (never wipe the list on a bad night). The pure functions
// below are unit-tested in cli/test/free-models-build.test.mjs.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CATALOG_SCHEMA = 1;
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export const NVIDIA_MODELS_URL = "https://integrate.api.nvidia.com/v1/models";
export const NVIDIA_CHAT_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
export const MODELS_DEV_URL = "https://models.dev/api.json";
// More than this fraction lost against the previous file = suspect.
export const MAX_DROP_FRACTION = 0.5;
// OpenRouter router ids that are not stealth models.
export const OPENROUTER_ROUTERS = new Set(["openrouter/free", "openrouter/auto"]);

const MODEL_ID_SHAPE = /^~?[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
// Same shape the CLI accepts: no path or URL material.
const MODEL_ID = { test: (id) => MODEL_ID_SHAPE.test(id) && !id.includes("..") && !id.includes("//") };

function isZeroPrice(value) {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.every(isZeroPrice);
  if (typeof value === "object") return Object.values(value).every(isZeroPrice);
  if (typeof value === "number") return value === 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return true;
    const n = Number(trimmed);
    return Number.isFinite(n) && n === 0;
  }
  return false;
}

/** Every pricing field (prompt, completion, request, image, overrides…) is 0 or absent. */
export function isFreePricing(pricing) {
  if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) return false;
  // prompt/completion must be present and zero: a model with no
  // price data at all is unknown, not free.
  if (pricing.prompt === undefined || pricing.completion === undefined) return false;
  return isZeroPrice(pricing);
}

function dayOf(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function cleanName(name, id) {
  const raw = typeof name === "string" && name.trim() ? name : id;
  // Printable ASCII, bounded: names end up in the fork config/picker.
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || id;
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function isStealthOpenRouter(model) {
  const id = String(model?.id ?? "");
  if (id.startsWith("openrouter/") && !OPENROUTER_ROUTERS.has(id)) return true;
  const description = String(model?.description ?? "");
  return /\b(stealth|cloaked)\b/i.test(description);
}

/**
 * OpenRouter /api/v1/models -> catalog entries.
 * Keeps models that are entirely free, support tools, and output
 * text only. Drops expired models; flags future expiry leavingSoon.
 */
export function filterOpenRouter(payload, { now = Date.now() } = {}) {
  const data = Array.isArray(payload?.data) ? payload.data : null;
  if (!data) throw new Error("openrouter: payload has no data[]");
  const today = dayOf(now);
  const out = [];
  for (const model of data) {
    if (!model || typeof model.id !== "string" || !MODEL_ID.test(model.id)) continue;
    if (!isFreePricing(model.pricing)) continue;
    const params = Array.isArray(model.supported_parameters) ? model.supported_parameters : [];
    if (!params.includes("tools")) continue;
    const outputs = model.architecture?.output_modalities;
    if (!Array.isArray(outputs) || outputs.length !== 1 || outputs[0] !== "text") continue;
    let leavingSoon;
    if (typeof model.expiration_date === "string" && model.expiration_date.trim()) {
      const expires = model.expiration_date.trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) continue; // unparseable: treat as unsafe
      if (expires <= today) continue; // expired (or expiring today)
      leavingSoon = expires;
    }
    const entry = {
      id: model.id,
      name: cleanName(model.name, model.id),
      context: positiveInt(model.context_length) ?? positiveInt(model.top_provider?.context_length),
      output: positiveInt(model.top_provider?.max_completion_tokens),
      flags: [],
    };
    entry.flags.push("free");
    if (isStealthOpenRouter(model)) entry.flags.push("stealth");
    if (model.id.startsWith("~")) entry.flags.push("alias");
    if (OPENROUTER_ROUTERS.has(model.id)) entry.flags.push("router");
    if (leavingSoon) {
      entry.flags.push("leaving-soon");
      entry.expires = leavingSoon;
    }
    out.push(entry);
  }
  return sortModels(out);
}

/** models.dev api.json -> Map(id -> nvidia model metadata). */
export function modelsDevNvidia(payload) {
  const models = payload?.nvidia?.models;
  if (!models || typeof models !== "object") throw new Error("models.dev: no nvidia models");
  return new Map(Object.entries(models));
}

function devChatOk(meta) {
  if (!meta || meta.tool_call !== true) return false;
  const outputs = meta.modalities?.output;
  return !Array.isArray(outputs) || (outputs.length === 1 && outputs[0] === "text");
}

/**
 * NVIDIA /v1/models -> { models, unverified }.
 * The NVIDIA list has no pricing and mixes chat, embedding, safety
 * and vision models. A model is kept when models.dev knows it as a
 * text-output tool-calling model, or when NVIDIA's own listing
 * declares supports_tools with a context window, or when the
 * optional probe (key-only) confirms a tool call. Everything else
 * new is reported as unverified and excluded.
 */
export async function filterNvidia(payload, devModels, { probe = null } = {}) {
  const data = Array.isArray(payload?.data) ? payload.data : null;
  if (!data) throw new Error("nvidia: payload has no data[]");
  const models = [];
  const unverified = [];
  for (const model of data) {
    if (!model || typeof model.id !== "string" || !MODEL_ID.test(model.id)) continue;
    const meta = devModels.get(model.id);
    let source = null;
    if (meta) {
      if (!devChatOk(meta)) continue; // known, but not a tool-calling chat model
      source = "models.dev";
    } else if (model.supports_tools === true && positiveInt(model.context_window)) {
      source = "nvidia";
    } else if (probe) {
      try {
        if (await probe(model.id)) source = "probe";
      } catch {
        source = null;
      }
      if (!source) continue; // probed and failed: not a tool model
    } else {
      unverified.push(model.id);
      continue;
    }
    models.push({
      id: model.id,
      name: cleanName(meta?.name, model.id),
      context: positiveInt(meta?.limit?.context) ?? positiveInt(model.context_window),
      output: positiveInt(meta?.limit?.output),
      flags: ["free"],
      verifiedBy: source,
    });
  }
  return { models: sortModels(models), unverified: [...new Set(unverified)].sort() };
}

/** Curated denylist, applied last. Exact ids or `prefix*`. */
export function applyDenylist(models, denylist = []) {
  const rules = (Array.isArray(denylist) ? denylist : []).filter((r) => typeof r === "string" && r);
  const denied = (id) =>
    rules.some((rule) => (rule.endsWith("*") ? id.startsWith(rule.slice(0, -1)) : id === rule));
  return models.filter((m) => !denied(m.id));
}

function sortModels(models) {
  return models
    .map((m) => {
      const clean = { id: m.id, name: m.name };
      if (m.context !== undefined) clean.context = m.context;
      if (m.output !== undefined) clean.output = m.output;
      clean.flags = [...new Set(m.flags)].sort();
      if (m.expires) clean.expires = m.expires;
      if (m.verifiedBy) clean.verifiedBy = m.verifiedBy;
      return clean;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Drop protection. `fresh` is the new list or an Error (fetch/parse
 * failed). Returns { models, status, note }. Keeps the previous
 * entries when the fetch failed or more than half the previous
 * count disappeared; previous entries are re-filtered for expiry so
 * a kept list still never offers an expired model.
 */
export function guardProvider(previous, fresh, { now = Date.now(), maxDrop = MAX_DROP_FRACTION } = {}) {
  const prev = Array.isArray(previous) ? previous : [];
  const today = dayOf(now);
  const unexpired = (list) => list.filter((m) => !(m.expires && m.expires <= today));
  if (fresh instanceof Error || !Array.isArray(fresh)) {
    const reason = fresh instanceof Error ? fresh.message : "no result";
    return { models: unexpired(prev), status: "kept-previous", note: `fetch failed: ${reason}`.slice(0, 200) };
  }
  if (prev.length > 0 && fresh.length < prev.length * (1 - maxDrop)) {
    return {
      models: unexpired(prev),
      status: "kept-previous",
      note: `count dropped ${prev.length} -> ${fresh.length} (>${Math.round(maxDrop * 100)}%)`,
    };
  }
  return { models: fresh, status: "fresh", note: null };
}

/** Assemble the catalog object (deterministic: no wall-clock fields). */
export function assembleCatalog({ openrouter, nvidia, nvidiaUnverified = [] }) {
  return {
    schema: CATALOG_SCHEMA,
    providers: {
      "nvidia-free": {
        upstream: "nvidia",
        baseURL: "https://integrate.api.nvidia.com/v1",
        env: "NVIDIA_API_KEY",
        status: nvidia.status,
        ...(nvidia.note ? { note: nvidia.note } : {}),
        models: nvidia.models,
        unverified: nvidiaUnverified,
      },
      "openrouter-free": {
        upstream: "openrouter",
        baseURL: "https://openrouter.ai/api/v1",
        env: "OPENROUTER_API_KEY",
        status: openrouter.status,
        ...(openrouter.note ? { note: openrouter.note } : {}),
        models: openrouter.models,
      },
    },
  };
}

export function serializeCatalog(catalog) {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

function previousModels(previous, providerId) {
  const list = previous?.providers?.[providerId]?.models;
  return Array.isArray(list) ? list : [];
}

/** Full pipeline with injectable fetch (tests drive it with fixtures). */
export async function buildCatalog({
  fetchJson,
  previous = null,
  denylist = [],
  now = Date.now(),
  probe = null,
}) {
  let orFresh;
  try {
    orFresh = applyDenylist(filterOpenRouter(await fetchJson(OPENROUTER_MODELS_URL), { now }), denylist);
  } catch (error) {
    orFresh = error instanceof Error ? error : new Error(String(error));
  }
  let nvFresh;
  let nvUnverified = previous?.providers?.["nvidia-free"]?.unverified ?? [];
  try {
    const [nvPayload, devPayload] = await Promise.all([
      fetchJson(NVIDIA_MODELS_URL),
      fetchJson(MODELS_DEV_URL),
    ]);
    const result = await filterNvidia(nvPayload, modelsDevNvidia(devPayload), { probe });
    nvFresh = applyDenylist(result.models, denylist);
    nvUnverified = result.unverified;
  } catch (error) {
    nvFresh = error instanceof Error ? error : new Error(String(error));
  }
  const openrouter = guardProvider(previousModels(previous, "openrouter-free"), orFresh, { now });
  const nvidia = guardProvider(previousModels(previous, "nvidia-free"), nvFresh, { now });
  // Denylist applies last, also to kept-previous lists.
  openrouter.models = applyDenylist(openrouter.models, denylist);
  nvidia.models = applyDenylist(nvidia.models, denylist);
  return assembleCatalog({ openrouter, nvidia, nvidiaUnverified: Array.isArray(nvUnverified) ? nvUnverified : [] });
}

// ---------- I/O (CI only) ----------

async function defaultFetchJson(url) {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} HTTP ${res.status}`);
  return res.json();
}

/** 1-token tool-call probe against NVIDIA (only with NVIDIA_API_KEY). */
export function makeNvidiaProbe(key, fetchFn = fetch) {
  return async (modelId) => {
    const res = await fetchFn(NVIDIA_CHAT_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 1,
        messages: [{ role: "user", content: "Call ping." }],
        tools: [{ type: "function", function: { name: "ping", parameters: { type: "object", properties: {} } } }],
        tool_choice: { type: "function", function: { name: "ping" } },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return Array.isArray(body?.choices);
  };
}

function readJsonFile(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag.startsWith("--")) args[flag.slice(2)] = argv[i + 1];
    i++;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cliDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const out = args.out ?? "free-models.json";
  const previous = args.previous ? readJsonFile(args.previous, null) : null;
  const denylistFile = readJsonFile(args.denylist ?? join(cliDir, "catalog", "denylist.json"), { deny: [] });
  const now = args.now ? Date.parse(args.now) : Date.now();
  const key = process.env.NVIDIA_API_KEY?.trim();
  const catalog = await buildCatalog({
    fetchJson: defaultFetchJson,
    previous,
    denylist: denylistFile.deny ?? [],
    now,
    probe: key ? makeNvidiaProbe(key) : null,
  });
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, serializeCatalog(catalog));
  for (const [id, p] of Object.entries(catalog.providers)) {
    console.log(`${id}: ${p.models.length} models (${p.status}${p.note ? `: ${p.note}` : ""})`);
    if (p.unverified?.length) console.log(`  unverified (excluded): ${p.unverified.join(", ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`build-free-models: ${error?.message ?? error}`);
    process.exit(1);
  });
}
