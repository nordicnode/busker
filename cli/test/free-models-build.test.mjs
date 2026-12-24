// Free model catalog builder (ADR-0010): filtering, drop protection,
// denylist, determinism. Fixtures in test/fixtures/free-models are
// trimmed copies of the real OpenRouter / NVIDIA / models.dev
// responses (2026-12-23 PT) plus synthetic edge cases.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  MODELS_DEV_URL,
  NVIDIA_MODELS_URL,
  OPENROUTER_MODELS_URL,
  applyDenylist,
  buildCatalog,
  filterNvidia,
  filterOpenRouter,
  guardProvider,
  isFreePricing,
  makeNvidiaProbe,
  modelsDevNvidia,
  serializeCatalog,
} from "../scripts/build-free-models.mjs";
import { validateCatalog } from "../src/busker/free-models.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(join(here, "fixtures", "free-models", name), "utf8"));
const NOW = Date.parse("2026-12-24T03:00:00Z");

const ids = (list) => list.map((m) => m.id);
const byId = (list, id) => list.find((m) => m.id === id);

test("pricing: free only when every field is zero or absent", () => {
  assert.equal(isFreePricing({ prompt: "0", completion: "0" }), true);
  assert.equal(isFreePricing({ prompt: "0", completion: "0", request: "0", image: "0" }), true);
  assert.equal(isFreePricing({ prompt: "0", completion: "0", request: "0.001" }), false);
  assert.equal(isFreePricing({ prompt: "0", completion: "0.0000001" }), false);
  assert.equal(isFreePricing({ prompt: "-1", completion: "-1" }), false); // openrouter/auto
  assert.equal(isFreePricing({ prompt: "0", completion: "0", overrides: [{ prompt: "0.1" }] }), false);
  assert.equal(isFreePricing({ prompt: "0" }), false); // completion missing = unknown
  assert.equal(isFreePricing({}), false);
  assert.equal(isFreePricing(null), false);
  assert.equal(isFreePricing({ prompt: "0", completion: "zero" }), false);
});

test("openrouter: keeps free tool-calling text models, drops the rest", () => {
  const models = filterOpenRouter(fixture("openrouter-models.json"), { now: NOW });
  const kept = ids(models);
  for (const id of [
    "openrouter/free",
    "~z-ai/glm-latest:free",
    "z-ai/glm-5.3:free",
    "google/gemma-4-31b-it:free",
    "openrouter/sonic-sparrow",
    "mystery/aurora-alpha:free",
    "acme/leaving-coder:free",
    "acme/zero-extras:free",
  ]) {
    assert.ok(kept.includes(id), `kept ${id}`);
  }
  for (const id of [
    "openai/gpt-6.2-cyber", // paid
    "openrouter/auto", // -1 pricing (router, variable cost)
    "acme/expired-coder:free", // expired 2026-12-20
    "acme/request-fee:free", // per-request fee
    "acme/override-fee:free", // long-context override is paid
    "acme/no-tools:free",
    "acme/image-out:free",
    "acme/no-price:free",
  ]) {
    assert.ok(!kept.includes(id), `dropped ${id}`);
  }
  assert.deepEqual(kept, [...kept].sort(), "sorted by id");
});

test("openrouter: stealth, alias, router and leaving-soon flags", () => {
  const models = filterOpenRouter(fixture("openrouter-models.json"), { now: NOW });
  assert.deepEqual(byId(models, "openrouter/sonic-sparrow").flags, ["free", "stealth"]);
  assert.deepEqual(byId(models, "mystery/aurora-alpha:free").flags, ["free", "stealth"]); // description
  assert.deepEqual(byId(models, "openrouter/free").flags, ["free", "router"]); // router, not stealth
  assert.deepEqual(byId(models, "~z-ai/glm-latest:free").flags, ["alias", "free"]);
  const leaving = byId(models, "acme/leaving-coder:free");
  assert.deepEqual(leaving.flags, ["free", "leaving-soon"]);
  assert.equal(leaving.expires, "2027-01-15");
  const glm = byId(models, "z-ai/glm-5.3:free");
  assert.ok(glm.context > 0);
  assert.equal(typeof glm.name, "string");
});

test("openrouter: expiring today counts as expired", () => {
  const payload = fixture("openrouter-models.json");
  const models = filterOpenRouter(payload, { now: Date.parse("2027-01-15T12:00:00Z") });
  assert.equal(byId(models, "acme/leaving-coder:free"), undefined);
});

test("openrouter: malformed payload throws (caller keeps previous)", () => {
  assert.throws(() => filterOpenRouter({ nope: true }), /no data/);
  assert.throws(() => filterOpenRouter(null), /no data/);
});

test("nvidia: models.dev or self-declared tool support kept; others unverified", async () => {
  const dev = modelsDevNvidia(fixture("models-dev.json"));
  const { models, unverified } = await filterNvidia(fixture("nvidia-models.json"), dev);
  const kept = ids(models);
  assert.deepEqual(kept, [
    "acme/self-declared",
    "minimaxai/minimax-m3.1-flash",
    "moonshotai/kimi-k3.1-pro",
    "nvidia/nemotron-3-ultra-550b-a55b",
  ]);
  assert.equal(byId(models, "moonshotai/kimi-k3.1-pro").verifiedBy, "models.dev");
  assert.equal(byId(models, "acme/self-declared").verifiedBy, "nvidia");
  assert.equal(byId(models, "acme/self-declared").context, 131072);
  // embed-qa-4 is in models.dev without tool_call: excluded, not "unverified"
  assert.ok(!kept.includes("nvidia/embed-qa-4"));
  assert.ok(!unverified.includes("nvidia/embed-qa-4"));
  assert.deepEqual(unverified, ["acme/brand-new-coder", "google/gemma-3-12b-it"]);
  for (const m of models) assert.deepEqual(m.flags, ["free"]);
});

test("nvidia: probe only runs for unknown ids and decides them", async () => {
  const dev = modelsDevNvidia(fixture("models-dev.json"));
  const probed = [];
  const probe = async (id) => {
    probed.push(id);
    return id === "acme/brand-new-coder";
  };
  const { models, unverified } = await filterNvidia(fixture("nvidia-models.json"), dev, { probe });
  assert.deepEqual(probed.sort(), ["acme/brand-new-coder", "google/gemma-3-12b-it"]);
  assert.equal(byId(models, "acme/brand-new-coder").verifiedBy, "probe");
  assert.equal(byId(models, "google/gemma-3-12b-it"), undefined);
  assert.deepEqual(unverified, []);
});

test("nvidia probe sends one-token tool call with the key, never elsewhere", async () => {
  const calls = [];
  const probe = makeNvidiaProbe("nvapi-test", async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [] } }] }), { status: 200 });
  });
  assert.equal(await probe("acme/x"), true);
  assert.equal(calls[0].url, "https://integrate.api.nvidia.com/v1/chat/completions");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.max_tokens, 1);
  assert.equal(body.tools.length, 1);
  const failing = makeNvidiaProbe("k", async () => new Response("no", { status: 404 }));
  assert.equal(await failing("acme/y"), false);
});

test("denylist: exact and prefix rules", () => {
  const list = [{ id: "a/x" }, { id: "a/y" }, { id: "b/z" }];
  assert.deepEqual(ids(applyDenylist(list, ["a/x"])), ["a/y", "b/z"]);
  assert.deepEqual(ids(applyDenylist(list, ["a/*"])), ["b/z"]);
  assert.deepEqual(ids(applyDenylist(list, [null, 3])), ["a/x", "a/y", "b/z"]);
  const denyFile = JSON.parse(readFileSync(join(here, "..", "catalog", "denylist.json"), "utf8"));
  assert.ok(Array.isArray(denyFile.deny));
  for (const id of denyFile.deny) assert.ok(denyFile.reasons?.[id], `reason for ${id}`);
});

test("drop guard: fetch failure keeps previous entries", () => {
  const prev = [{ id: "a" }, { id: "b" }];
  const r = guardProvider(prev, new Error("HTTP 503"), { now: NOW });
  assert.equal(r.status, "kept-previous");
  assert.deepEqual(ids(r.models), ["a", "b"]);
  assert.match(r.note, /HTTP 503/);
});

test("drop guard: >50% drop keeps previous; <=50% accepts fresh", () => {
  const prev = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}` }));
  const four = prev.slice(0, 4);
  const five = prev.slice(0, 5);
  assert.equal(guardProvider(prev, four, { now: NOW }).status, "kept-previous");
  assert.equal(guardProvider(prev, [], { now: NOW }).status, "kept-previous");
  const ok = guardProvider(prev, five, { now: NOW });
  assert.equal(ok.status, "fresh");
  assert.equal(ok.models.length, 5);
  // No previous file (first run): anything goes.
  assert.equal(guardProvider([], [], { now: NOW }).status, "fresh");
});

test("drop guard: kept previous entries still lose expired models", () => {
  const prev = [{ id: "a", expires: "2026-12-01" }, { id: "b", expires: "2027-02-01" }, { id: "c" }];
  const r = guardProvider(prev, new Error("down"), { now: NOW });
  assert.deepEqual(ids(r.models), ["b", "c"]);
});

function fixtureFetch(overrides = {}) {
  const map = {
    [OPENROUTER_MODELS_URL]: () => fixture("openrouter-models.json"),
    [NVIDIA_MODELS_URL]: () => fixture("nvidia-models.json"),
    [MODELS_DEV_URL]: () => fixture("models-dev.json"),
    ...overrides,
  };
  return async (url) => {
    const fn = map[url];
    if (!fn) throw new Error(`unexpected url ${url}`);
    return fn();
  };
}

test("buildCatalog: deterministic, valid for the CLI, denylist applied last", async () => {
  const opts = { fetchJson: fixtureFetch(), now: NOW, denylist: ["scaledown/toolcall:free"] };
  const a = serializeCatalog(await buildCatalog(opts));
  const b = serializeCatalog(await buildCatalog(opts));
  assert.equal(a, b, "same inputs, byte-identical output (commit only on change)");
  const catalog = JSON.parse(a);
  assert.equal(catalog.schema, 1);
  assert.ok(!a.includes("generatedAt"), "no wall-clock field");
  const or = catalog.providers["openrouter-free"];
  assert.equal(or.status, "fresh");
  assert.ok(!ids(or.models).includes("scaledown/toolcall:free"));
  assert.deepEqual(catalog.providers["nvidia-free"].unverified, ["acme/brand-new-coder", "google/gemma-3-12b-it"]);
  const clean = validateCatalog(catalog);
  assert.ok(clean);
  assert.equal(clean.providers["openrouter-free"].models.length, or.models.length);
});

test("buildCatalog: one provider down keeps its previous list, other updates", async () => {
  const previous = await buildCatalog({ fetchJson: fixtureFetch(), now: NOW });
  const next = await buildCatalog({
    fetchJson: fixtureFetch({
      [NVIDIA_MODELS_URL]: () => {
        throw new Error("integrate.api.nvidia.com HTTP 502");
      },
    }),
    previous,
    now: NOW,
  });
  assert.equal(next.providers["nvidia-free"].status, "kept-previous");
  assert.deepEqual(next.providers["nvidia-free"].models, previous.providers["nvidia-free"].models);
  assert.equal(next.providers["openrouter-free"].status, "fresh");
});

test("buildCatalog: an emptied OpenRouter list never wipes the catalog", async () => {
  const previous = await buildCatalog({ fetchJson: fixtureFetch(), now: NOW });
  const next = await buildCatalog({
    fetchJson: fixtureFetch({ [OPENROUTER_MODELS_URL]: () => ({ data: [] }) }),
    previous,
    now: NOW,
  });
  assert.equal(next.providers["openrouter-free"].status, "kept-previous");
  assert.equal(next.providers["openrouter-free"].models.length, previous.providers["openrouter-free"].models.length);
});

test("bundled snapshot is a valid catalog", () => {
  const snap = JSON.parse(readFileSync(join(here, "..", "src", "busker", "free-models.snapshot.json"), "utf8"));
  const clean = validateCatalog(snap);
  assert.ok(clean, "snapshot validates");
  assert.ok(clean.providers["openrouter-free"].models.length > 0);
});
