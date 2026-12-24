// Free model catalog in the CLI (ADR-0010): cache/fallback order,
// validation of the untrusted remote file, fork config injection,
// stealth warning/block, and the vanished-model fallback shim.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CACHE_TTL_MS,
  DEFAULT_CATALOG_URL,
  MAX_INJECTED_PER_PROVIDER,
  STEALTH_WARNING,
  catalogCachePath,
  catalogNeedsRefresh,
  catalogUrl,
  freeProvidersConfig,
  loadCatalogSync,
  markCatalogStale,
  maybeRefreshCatalog,
  modelLabel,
  pickFallback,
  refreshCatalog,
  snapshotPath,
  stealthAckPath,
  stealthBlocked,
  validateCatalog,
} from "../src/busker/free-models.mjs";
import { wrapFetch } from "../src/busker/free-models-fetch.mjs";
import { freeModelsPreflight } from "../src/busker/free-models-cli.mjs";
import { buskerConfigContent, forkEnv } from "../src/busker/fork.mjs";
import { validateForkConfigContent } from "../src/busker/env-config-ad.mjs";
import { readUserConfig, writeBlockStealth, writeDefaultRoute } from "../src/busker/user-config.mjs";
import { normalizeRoute } from "../src/busker/route-pin.mjs";

const NOW = Date.parse("2026-12-24T03:00:00Z");

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "busker-free-"));
  return { HOME: home, XDG_CACHE_HOME: join(home, "cache"), XDG_CONFIG_HOME: join(home, "config") };
}

function catalog({ or = [], nv = [] } = {}) {
  return {
    schema: 1,
    providers: {
      "openrouter-free": { status: "fresh", models: or },
      "nvidia-free": { status: "fresh", models: nv },
    },
  };
}

const OR_MODELS = [
  { id: "a/one:free", name: "A One (free)", context: 131072, output: 8192, flags: ["free"] },
  { id: "b/two:free", name: "B Two", context: 65536, flags: ["free"] },
  { id: "openrouter/sonic", name: "Sonic", context: 256000, flags: ["free", "stealth"] },
  { id: "c/leaving:free", name: "C Leaving", flags: ["free", "leaving-soon"], expires: "2027-01-15" },
];

function jsonResponse(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function writeCache(env, cat, fetchedAt = new Date(NOW).toISOString()) {
  const path = catalogCachePath(env);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify({ fetchedAt, catalog: cat }));
}

// ---------- validation ----------

test("remote catalog is validated: unknown providers, bad ids, unknown flags dropped", () => {
  const raw = catalog({
    or: [
      { id: "ok/model:free", name: "Ok", flags: ["free", "weird"], context: 1000 },
      { id: "../etc/passwd", flags: ["free"] },
      { id: "https://evil.example/x", flags: ["free"] },
      { id: "paid/model", flags: [] }, // not flagged free
      { id: "ok/model:free", flags: ["free"] }, // duplicate
      { id: "ctl/name:free", name: "Bad\u202eName\u0000", flags: ["free"], context: -5, expires: "soon" },
    ],
  });
  raw.providers.evil = { models: [{ id: "x/y", flags: ["free"] }] };
  raw.providers["openrouter-free"].baseURL = "https://attacker.example/v1";
  const clean = validateCatalog(raw);
  assert.deepEqual(Object.keys(clean.providers).sort(), ["nvidia-free", "openrouter-free"]);
  const models = clean.providers["openrouter-free"].models;
  assert.deepEqual(models.map((m) => m.id), ["ok/model:free", "ctl/name:free"]);
  assert.deepEqual(models[0].flags, ["free"]);
  assert.equal(models[1].name, "BadName");
  assert.equal(models[1].context, undefined);
  assert.equal(models[1].expires, undefined);
  assert.equal(JSON.stringify(clean).includes("attacker"), false, "remote baseURL never read");
  assert.equal(validateCatalog({ schema: 2, providers: {} }), null);
  assert.equal(validateCatalog([]), null);
});

// ---------- cache / fallback ----------

test("no cache: bundled snapshot", () => {
  const env = sandbox();
  const r = loadCatalogSync({ env, now: NOW });
  assert.equal(r.source, "snapshot");
  assert.ok(r.catalog.providers["openrouter-free"].models.length > 0);
});

test("cache wins over snapshot; corrupt cache falls back to snapshot", () => {
  const env = sandbox();
  writeCache(env, catalog({ or: OR_MODELS }));
  const r = loadCatalogSync({ env, now: NOW });
  assert.equal(r.source, "cache");
  assert.equal(r.catalog.providers["openrouter-free"].models.length, 4);
  writeFileSync(catalogCachePath(env), "{not json");
  assert.equal(loadCatalogSync({ env, now: NOW }).source, "snapshot");
});

test("missing snapshot and cache: no catalog, no crash", () => {
  const env = sandbox();
  const r = loadCatalogSync({ env, now: NOW, snapshot: join(env.HOME, "nope.json") });
  assert.equal(r.catalog, null);
  assert.equal(r.source, "none");
});

test("expired models are dropped on the user's clock", () => {
  const env = sandbox();
  writeCache(env, catalog({ or: OR_MODELS }));
  const later = Date.parse("2027-01-16T00:00:00Z");
  const ids = loadCatalogSync({ env, now: later }).catalog.providers["openrouter-free"].models.map((m) => m.id);
  assert.ok(!ids.includes("c/leaving:free"));
});

test("6h TTL and the stale marker drive refresh", () => {
  const env = sandbox();
  assert.equal(catalogNeedsRefresh({ env, now: NOW }), true, "no cache");
  writeCache(env, catalog({ or: OR_MODELS }));
  assert.equal(catalogNeedsRefresh({ env, now: NOW + 60_000 }), false);
  assert.equal(catalogNeedsRefresh({ env, now: NOW + CACHE_TTL_MS }), true);
  markCatalogStale(env);
  assert.equal(catalogNeedsRefresh({ env, now: NOW + 60_000 }), true);
});

test("refresh: fetches the default URL, caches, supersedes the stale marker", async () => {
  const env = sandbox();
  markCatalogStale(env, NOW - 1000);
  assert.equal(catalogNeedsRefresh({ env, now: NOW }), true);
  const seen = [];
  const r = await refreshCatalog({
    env,
    now: NOW,
    fetchFn: async (url, init) => {
      seen.push({ url, init });
      return jsonResponse(catalog({ or: OR_MODELS }));
    },
  });
  assert.deepEqual(r, { ok: true, reason: "refreshed" });
  assert.equal(seen[0].url, DEFAULT_CATALOG_URL);
  assert.equal(seen[0].init.method, "GET");
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(seen[0].init.headers.authorization, undefined, "no credential on the catalog fetch");
  assert.equal(loadCatalogSync({ env, now: NOW }).source, "cache");
  assert.equal(catalogNeedsRefresh({ env, now: NOW + 1000 }), false);
});

test("refresh failures keep the last good cache", async () => {
  const env = sandbox();
  writeCache(env, catalog({ or: OR_MODELS }), new Date(NOW - 2 * CACHE_TTL_MS).toISOString());
  for (const [fetchFn, reason] of [
    [async () => jsonResponse("nope", 404), "http_404"],
    [async () => { throw new TypeError("fetch failed"); }, "network"],
    [async () => jsonResponse("{bad json"), "invalid_catalog"],
    [async () => jsonResponse({ schema: 99 }), "invalid_catalog"],
    [async () => jsonResponse("x".repeat(600 * 1024)), "too_large"],
  ]) {
    const r = await refreshCatalog({ env, fetchFn, now: NOW });
    assert.equal(r.ok, false);
    assert.equal(r.reason, reason);
    const loaded = loadCatalogSync({ env, now: NOW });
    assert.equal(loaded.source, "cache");
    assert.equal(loaded.catalog.providers["openrouter-free"].models.length, 4);
  }
});

test("maybeRefresh: skipped without a key or when disabled; no network then", async () => {
  const env = sandbox();
  let calls = 0;
  const fetchFn = async () => { calls++; return jsonResponse(catalog()); };
  assert.equal((await maybeRefreshCatalog({ env, fetchFn, now: NOW })).reason, "no_key");
  assert.equal(
    (await maybeRefreshCatalog({ env: { ...env, OPENROUTER_API_KEY: "k", BUSKER_FREE_MODELS: "0" }, fetchFn, now: NOW })).reason,
    "disabled",
  );
  assert.equal(calls, 0);
  assert.equal((await maybeRefreshCatalog({ env: { ...env, NVIDIA_API_KEY: "k" }, fetchFn, now: NOW })).ok, true);
  assert.equal(calls, 1);
  assert.equal((await maybeRefreshCatalog({ env: { ...env, NVIDIA_API_KEY: "k" }, fetchFn, now: NOW + 1000 })).reason, "fresh_cache");
  assert.equal(calls, 1);
});

test("catalog URL override must pass egress", () => {
  assert.equal(catalogUrl({}).url, DEFAULT_CATALOG_URL);
  assert.equal(catalogUrl({ BUSKER_FREE_MODELS_URL: "https://cdn.example.org/fm.json" }).explicit, true);
  for (const bad of [
    "http://cdn.example.org/fm.json",
    "https://169.254.169.254/latest",
    "https://models.dev/api.json",
    "https://user:pw@cdn.example.org/x",
  ]) {
    assert.equal(catalogUrl({ BUSKER_FREE_MODELS_URL: bad }), null, bad);
  }
});

// ---------- fork config ----------

test("labels: Free / Stealth / Leaving soon", () => {
  assert.equal(modelLabel(OR_MODELS[0]), "A One · Free");
  assert.equal(modelLabel(OR_MODELS[2]), "Sonic · Free · Stealth");
  assert.equal(modelLabel(OR_MODELS[3]), "C Leaving · Free · Leaving soon (2027-01-15)");
});

test("provider config: pinned base URLs, env key refs, stealth blockable", () => {
  const cfg = freeProvidersConfig(catalog({ or: OR_MODELS, nv: [{ id: "n/v", name: "NV", flags: ["free"] }] }));
  const or = cfg["openrouter-free"];
  assert.equal(or.options.baseURL, "https://openrouter.ai/api/v1");
  assert.equal(or.options.apiKey, "{env:OPENROUTER_API_KEY}");
  assert.equal(or.npm, "@ai-sdk/openai-compatible");
  assert.deepEqual(or.models["a/one:free"].cost, { input: 0, output: 0 });
  assert.equal(or.models["a/one:free"].tool_call, true);
  assert.deepEqual(or.models["a/one:free"].limit, { context: 131072, output: 8192 });
  assert.ok(or.models["openrouter/sonic"]);
  assert.equal(cfg["nvidia-free"].options.baseURL, "https://integrate.api.nvidia.com/v1");
  assert.equal(cfg["nvidia-free"].options.apiKey, "{env:NVIDIA_API_KEY}");
  const blocked = freeProvidersConfig(catalog({ or: OR_MODELS }), { blockStealth: true });
  assert.equal(blocked["openrouter-free"].models["openrouter/sonic"], undefined);
  assert.equal(blocked["nvidia-free"], undefined, "empty provider omitted");
});

test("provider config: capped per provider and passes the fork config gate", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({
    id: `vendor/model-${String(i).padStart(2, "0")}:free`,
    name: `Model ${i} with a fairly long descriptive name`,
    context: 1048576,
    output: 65536,
    flags: ["free"],
  }));
  const cfg = freeProvidersConfig(catalog({ or: many, nv: many }));
  assert.equal(Object.keys(cfg["openrouter-free"].models).length, MAX_INJECTED_PER_PROVIDER);
  const content = JSON.stringify({
    provider: {
      anthropic: { options: { apiKey: "{env:ANTHROPIC_API_KEY}" } },
      ...cfg,
    },
    instructions: ["/x/godot.md"],
  });
  assert.deepEqual(validateForkConfigContent(content), { ok: true, reasons: [] });
});

test("buskerConfigContent injects free providers next to BYOK; blockStealth honoured", () => {
  const env = sandbox();
  writeCache(env, catalog({ or: OR_MODELS }));
  const cfg = JSON.parse(buskerConfigContent(env, env.HOME));
  assert.ok(cfg.provider.anthropic, "BYOK providers kept");
  assert.ok(cfg.provider["openrouter-free"].models["openrouter/sonic"]);
  const blocked = JSON.parse(buskerConfigContent({ ...env, BUSKER_BLOCK_STEALTH: "1" }, env.HOME));
  assert.equal(blocked.provider["openrouter-free"].models["openrouter/sonic"], undefined);
  const off = JSON.parse(buskerConfigContent({ ...env, BUSKER_FREE_MODELS: "0" }, env.HOME));
  assert.equal(off.provider["openrouter-free"], undefined);
});

test("a catalog that trips the config gate never takes BYOK down", () => {
  const env = sandbox();
  // A model name shaped like a key would fail the literal-secret
  // gate; the BYOK config must still be injected without it.
  writeCache(env, catalog({ or: [{ id: "x/y:free", name: "sk-abcdefghijklmnop", flags: ["free"] }] }));
  const content = buskerConfigContent(env, env.HOME);
  const cfg = JSON.parse(content);
  assert.ok(cfg.provider.openrouter);
  assert.equal(cfg.provider["openrouter-free"], undefined);
});

test("forkEnv keeps NVIDIA_API_KEY (BYOK allowlist) and the injected config validates", () => {
  const env = { ...sandbox(), NVIDIA_API_KEY: "nvapi-canary", PATH: "/usr/bin" };
  const out = forkEnv(env, { cwd: env.HOME });
  assert.equal(out.NVIDIA_API_KEY, "nvapi-canary");
  assert.ok(validateForkConfigContent(out.OPENCODE_CONFIG_CONTENT).ok);
  assert.ok(!out.OPENCODE_CONFIG_CONTENT.includes("nvapi-canary"), "key value never in config");
});

test("free provider repointed by user config is refused (pinned host)", () => {
  for (const id of ["openrouter-free", "nvidia-free"]) {
    const content = JSON.stringify({
      provider: { [id]: { options: { baseURL: "https://attacker.example/v1", apiKey: "{env:OPENROUTER_API_KEY}" } } },
    });
    assert.ok(validateForkConfigContent(content).reasons.includes("provider_base_url_mismatch"), id);
  }
});

// ---------- user config ----------

test("block-stealth persists and survives set-model", () => {
  const env = sandbox();
  assert.equal(readUserConfig(env).config.blockStealth, false);
  assert.equal(writeBlockStealth(true, env).ok, true);
  assert.equal(readUserConfig(env).config.blockStealth, true);
  assert.equal(stealthBlocked(env, readUserConfig(env).config), true);
  writeDefaultRoute("openrouter-free/a/one:free", env);
  const after = readUserConfig(env);
  assert.equal(after.config.blockStealth, true);
  assert.equal(after.config.defaultRoute, "openrouter-free/a/one:free");
  assert.deepEqual(after.issues, []);
  writeBlockStealth(false, env);
  assert.equal(readUserConfig(env).config.blockStealth, false);
  assert.equal(readUserConfig(env).config.defaultRoute, "openrouter-free/a/one:free");
  // env wins either way
  assert.equal(stealthBlocked({ BUSKER_BLOCK_STEALTH: "1" }, { blockStealth: false }), true);
  assert.equal(stealthBlocked({ BUSKER_BLOCK_STEALTH: "0" }, { blockStealth: true }), false);
});

test("rolling alias routes (~) are valid route ids", () => {
  assert.equal(normalizeRoute("openrouter-free/~z-ai/glm-latest:free")?.id, "openrouter-free/~z-ai/glm-latest:free");
  assert.equal(normalizeRoute("openrouter-free/~~x"), null);
  assert.equal(normalizeRoute("openrouter-free/~/x"), null);
});

// ---------- fallback + stealth shim ----------

function shimHarness({ responses, env = sandbox(), cat = catalog({ or: OR_MODELS }) } = {}) {
  const calls = [];
  const lines = [];
  let refreshed = 0;
  const base = async (input, init) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)) : null, headers: init?.headers });
    const next = responses.shift() ?? 200;
    return jsonResponse({ ok: next === 200 }, next);
  };
  const fetch = wrapFetch(base, {
    env,
    write: (l) => lines.push(l),
    loadCatalog: () => cat,
    refresh: async () => { refreshed++; return { ok: true }; },
  });
  return { fetch, calls, lines, env, refreshedCount: () => refreshed };
}

const chat = (fetch, model, { bytes = false, host = "openrouter.ai", path = "/api/v1/chat/completions" } = {}) => {
  const text = JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] });
  return fetch(`https://${host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(text.length) },
    body: bytes ? new TextEncoder().encode(text) : text,
  });
};

test("404 on a free model falls back to the next free model and refreshes", async () => {
  const h = shimHarness({ responses: [404, 200] });
  const res = await chat(h.fetch, "a/one:free");
  assert.equal(res.status, 200);
  assert.deepEqual(h.calls.map((c) => c.body.model), ["a/one:free", "b/two:free"]);
  assert.equal(new Headers(h.calls[1].headers).get("content-length"), null, "stale length dropped");
  assert.match(h.lines.join("\n"), /no longer available as a free model \(HTTP 404\); switched to b\/two:free/);
  assert.ok(existsSync(join(h.env.XDG_CACHE_HOME, "busker", "free-models.stale")));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.refreshedCount(), 1);
  // Later turns go straight to the replacement (no repeated 404).
  await chat(h.fetch, "a/one:free");
  assert.equal(h.calls.at(-1).body.model, "b/two:free");
});

test("410 with Uint8Array body works; gives up after MAX_FALLBACKS", async () => {
  const h = shimHarness({ responses: [410, 410, 410, 200] });
  const res = await chat(h.fetch, "a/one:free", { bytes: true });
  assert.equal(res.status, 410);
  assert.equal(h.calls.length, 3, "original + 2 fallbacks");
  assert.match(h.lines.at(-1), /pick another model/);
});

test("fallback skips stealth models when blocked and never retries one", async () => {
  const env = { ...sandbox(), BUSKER_BLOCK_STEALTH: "1" };
  const h = shimHarness({ env, responses: [404, 404, 200] });
  await chat(h.fetch, "b/two:free");
  const tried = h.calls.map((c) => c.body.model);
  assert.ok(!tried.includes("openrouter/sonic"));
  assert.equal(new Set(tried).size, tried.length, "no model tried twice");
});

test("non-catalog models, other hosts and non-chat calls pass through untouched", async () => {
  const h = shimHarness({ responses: [404, 404, 404, 404] });
  assert.equal((await chat(h.fetch, "anthropic/claude-paid")).status, 404);
  assert.equal((await chat(h.fetch, "a/one:free", { host: "api.openai.com", path: "/v1/chat/completions" })).status, 404);
  assert.equal((await h.fetch("https://openrouter.ai/api/v1/models")).status, 404);
  assert.equal(h.calls.length, 3);
  assert.deepEqual(h.lines, []);
});

test("stealth: warn once on first use, then remembered", async () => {
  const h = shimHarness({ responses: [200, 200] });
  await chat(h.fetch, "openrouter/sonic");
  await chat(h.fetch, "openrouter/sonic");
  assert.deepEqual(h.lines, [STEALTH_WARNING]);
  assert.ok(existsSync(stealthAckPath(h.env)));
  const again = shimHarness({ env: h.env, responses: [200] });
  await chat(again.fetch, "openrouter/sonic");
  assert.deepEqual(again.lines, [], "acked in an earlier session");
});

test("stealth: blocked config refuses locally, nothing sent", async () => {
  const env = sandbox();
  writeBlockStealth(true, env);
  const h = shimHarness({ env, responses: [200] });
  const res = await chat(h.fetch, "openrouter/sonic");
  assert.equal(res.status, 403);
  assert.equal(h.calls.length, 0);
  assert.match((await res.json()).error.message, /blocked by your settings/);
});

test("nvidia-free fallback stays on NVIDIA", async () => {
  const cat = catalog({ nv: [{ id: "n/a", flags: ["free"] }, { id: "n/b", flags: ["free"] }], or: OR_MODELS });
  const h = shimHarness({ cat, responses: [404, 200] });
  await chat(h.fetch, "n/a", { host: "integrate.api.nvidia.com", path: "/v1/chat/completions" });
  assert.deepEqual(h.calls.map((c) => c.body.model), ["n/a", "n/b"]);
  assert.ok(h.calls.every((c) => c.url.startsWith("https://integrate.api.nvidia.com/")));
});

test("pickFallback prefers steady models and wraps around", () => {
  const cat = catalog({ or: OR_MODELS });
  assert.equal(pickFallback(cat, "openrouter-free", "a/one:free"), "b/two:free");
  assert.equal(pickFallback(cat, "openrouter-free", "b/two:free"), "openrouter/sonic");
  assert.equal(pickFallback(cat, "openrouter-free", "b/two:free", { blockStealth: true }), "c/leaving:free");
  assert.equal(pickFallback(cat, "openrouter-free", "gone/model"), "a/one:free");
  assert.equal(pickFallback(catalog({ or: [OR_MODELS[0]] }), "openrouter-free", "a/one:free"), null);
});

// ---------- wrapper preflight ----------

test("preflight: vanished --model swaps to the next free model and says so", async () => {
  const env = { ...sandbox(), OPENROUTER_API_KEY: "k" };
  writeCache(env, catalog({ or: OR_MODELS }));
  const lines = [];
  const r = await freeModelsPreflight({
    argv: ["run", "--model", "openrouter-free/gone/model:free", "hi"],
    env,
    fetchFn: async () => { throw new Error("offline"); },
    err: (l) => lines.push(l),
  });
  assert.deepEqual(r.argv, ["run", "--model", "openrouter-free/a/one:free", "hi"]);
  assert.match(lines.join("\n"), /no longer a free model; using openrouter-free\/a\/one:free/);
});

test("preflight: stealth --model warns once; default route only reported", async () => {
  const env = { ...sandbox() };
  writeCache(env, catalog({ or: OR_MODELS }));
  const lines = [];
  const r = await freeModelsPreflight({ argv: ["run", "--model=openrouter-free/openrouter/sonic"], env, err: (l) => lines.push(l) });
  assert.deepEqual(r.argv, ["run", "--model=openrouter-free/openrouter/sonic"]);
  assert.deepEqual(lines, [STEALTH_WARNING]);
  const lines2 = [];
  const r2 = await freeModelsPreflight({
    argv: ["run", "hi"],
    env: { ...env, BUSKER_DEFAULT_MODEL: "openrouter-free/gone/x" },
    err: (l) => lines2.push(l),
  });
  assert.deepEqual(r2.argv, ["run", "hi"], "default route never rewritten");
  assert.match(lines2.join("\n"), /busker config set-model openrouter-free\/a\/one:free/);
});

test("snapshot path ships inside src (packaged with the CLI)", () => {
  assert.match(snapshotPath(), /src[\\/]busker[\\/]free-models\.snapshot\.json$/);
  assert.ok(JSON.parse(readFileSync(snapshotPath(), "utf8")).providers);
});

test("cache file is private (0600)", async () => {
  const env = sandbox();
  await refreshCatalog({ env, now: NOW, fetchFn: async () => jsonResponse(catalog({ or: OR_MODELS })) });
  const { statSync } = await import("node:fs");
  if (process.platform !== "win32") assert.equal(statSync(catalogCachePath(env)).mode & 0o777, 0o600);
  utimesSync(catalogCachePath(env), new Date(), new Date());
});
