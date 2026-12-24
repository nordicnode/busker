import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKillSwitchConfig } from "../src/kill-switch.ts";
import { EMPTY_POOL, type DailyPaidPool } from "../src/pool.ts";
import { PoolBudget } from "../src/budget/pool-budget.ts";
import { handleCompletions, type RouteDeps } from "../src/routes.ts";
import {
  AGENT_MANIFEST_ID,
  AGENT_SYSTEM_PROMPT,
  AGENT_TOOLS,
} from "../src/agent/manifest.ts";
import { isProviderNotDispatched } from "../src/provider.ts";
import {
  createHttpProvider,
  httpProviderFromEnv,
  type FetchLike,
  type HttpProviderConfig,
} from "../src/provider-http.ts";

const TODAY = "2026-12-24";
const CONFIG: HttpProviderConfig = {
  baseUrl: "https://provider.example",
  apiKey: "test-key-not-real-1234",
  providerId: "acme",
  defaultModel: "acme/model-1",
  // $0.50 / $0.05 cached / $1.50 out per 1M tokens, in micros.
  priceInputUsdMicrosPer1M: 500_000,
  priceCachedUsdMicrosPer1M: 50_000,
  priceOutputUsdMicrosPer1M: 1_500_000,
};

function stubFetch(payload: unknown, status = 200) {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return {
      status,
      text: async () =>
        typeof payload === "string" ? payload : JSON.stringify(payload),
    };
  };
  return { calls, fetchFn };
}

const okPayload = {
  model: "acme/model-1",
  choices: [{ message: { role: "assistant", content: "done" } }],
  usage: {
    prompt_tokens: 1000,
    completion_tokens: 100,
    prompt_tokens_details: { cached_tokens: 800 },
  },
};
// 200 uncached*0.5 + 800 cached*0.05 + 100 out*1.5 (micros/token
// scaled): (200*500000 + 800*50000 + 100*1500000)/1e6 = 290.
const EXPECTED_COST = 290;

function deps(poolUsdMicros: number, overrides: Partial<RouteDeps> = {}) {
  const pool: DailyPaidPool = { ...EMPTY_POOL, day: TODAY, poolUsdMicros };
  const budgetState = new PoolBudget(TODAY, poolUsdMicros);
  const d: RouteDeps & { budgetState: PoolBudget } = {
    loadKillSwitch: async () => parseKillSwitchConfig({}),
    loadPool: async () => pool,
    budget: {
      reserve: async (i) => budgetState.reserve(i),
      settle: async (id, a) => budgetState.settle(id, a),
    },
    today: () => TODAY,
    newReservationId: () => "res-1",
    budgetState,
    ...overrides,
  };
  return d;
}
const req = (body: unknown) =>
  new Request("https://busker.test/v1/agent/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("e2e paid: real shape out, actual cost settled, key never echoed", async () => {
  const { calls, fetchFn } = stubFetch(okPayload);
  const provider = createHttpProvider(CONFIG, fetchFn);
  assert.ok(provider);
  const d = deps(50_000, { provider });
  // A client-written prompt never reaches the wire: refused 400
  // before reserve or fetch (server-owned agent).
  const generic = await handleCompletions(
    req({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 10_000,
      route: "r1",
      messages: [
        { role: "system", content: "be terse" },
        { role: "user", content: "add a save system" },
      ],
    }),
    d,
  );
  assert.equal(generic.status, 400);
  assert.equal(calls.length, 0);
  const res = await handleCompletions(
    req({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 10_000,
      route: "r1",
      agent: AGENT_MANIFEST_ID,
      input: { type: "user_message", content: "add a save system" },
    }),
    d,
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.cost_usd_micros, EXPECTED_COST);
  assert.equal(body.cost_source, "provider_reported");
  assert.equal(body.provider, "acme");
  assert.equal(d.budgetState.spentUsdMicros, EXPECTED_COST);
  assert.equal(d.budgetState.reservedUsdMicros, 0);
  // Wire shape: one POST, server system head + the user turn,
  // server tool set, server model, opaque cache key.
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://provider.example/v1/chat/completions");
  assert.equal(
    calls[0]?.init.headers.authorization,
    `Bearer ${CONFIG.apiKey}`,
  );
  const sent = JSON.parse(calls[0]?.init.body ?? "{}") as Record<
    string,
    unknown
  >;
  assert.deepEqual(sent.messages, [
    { role: "system", content: AGENT_SYSTEM_PROMPT },
    { role: "user", content: "add a save system" },
  ]);
  assert.deepEqual(
    (sent.tools as { function: { name: string } }[]).map((t) => t.function.name),
    AGENT_TOOLS.map((t) => t.name),
  );
  assert.equal(body.agent, AGENT_MANIFEST_ID);
  assert.match(String(body.history_mac), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(sent.model, "acme/model-1");
  assert.equal(sent.stream, false);
  assert.match(String(sent.prompt_cache_key), /^[0-9a-f]{64}$/);
  assert.ok(!String(sent.prompt_cache_key).includes("s1"));
  assert.ok(!JSON.stringify(body).includes(CONFIG.apiKey));
});

test("provider-reported usage.cost wins over configured pricing", async () => {
  const { fetchFn } = stubFetch({
    ...okPayload,
    usage: { ...okPayload.usage, cost: 0.0001234 },
  });
  const provider = createHttpProvider(CONFIG, fetchFn);
  const result = await provider!.complete({
    sessionId: "s1",
    route: "r1",
    mode: "paid",
    messages: [{ role: "user", content: "hi" }],
    maxCostUsdMicros: 10_000,
  });
  assert.equal(result.costUsdMicros, 124); // ceil, never undercount
  assert.equal(result.cachedTokens, 800);
});

test("junk config = no provider; env needs flag + every field", () => {
  const { fetchFn } = stubFetch(okPayload);
  for (
    const bad of [
      { ...CONFIG, baseUrl: "http://provider.example" },
      { ...CONFIG, baseUrl: "https://user:pw@provider.example" },
      { ...CONFIG, baseUrl: "https://provider.example?x=1" },
      { ...CONFIG, apiKey: "short" },
      { ...CONFIG, apiKey: "has space in it ok" },
      { ...CONFIG, priceInputUsdMicrosPer1M: -1 },
      { ...CONFIG, priceOutputUsdMicrosPer1M: 1.5 },
      {
        ...CONFIG,
        priceInputUsdMicrosPer1M: 0,
        priceOutputUsdMicrosPer1M: 0,
      },
      { ...CONFIG, timeoutMs: 10 },
    ]
  ) {
    assert.equal(createHttpProvider(bad, fetchFn), null, JSON.stringify(bad));
  }
  const env = {
    BUSKER_REAL_PROVIDER: "1",
    BUSKER_PROVIDER_BASE_URL: CONFIG.baseUrl,
    BUSKER_PROVIDER_API_KEY: CONFIG.apiKey,
    BUSKER_PROVIDER_ID: CONFIG.providerId,
    BUSKER_PROVIDER_MODEL: CONFIG.defaultModel,
    BUSKER_PROVIDER_PRICE_INPUT_MICROS_PER_1M: "500000",
    BUSKER_PROVIDER_PRICE_CACHED_MICROS_PER_1M: "50000",
    BUSKER_PROVIDER_PRICE_OUTPUT_MICROS_PER_1M: "1500000",
  };
  assert.ok(httpProviderFromEnv(env));
  assert.equal(httpProviderFromEnv({ ...env, BUSKER_REAL_PROVIDER: "0" }), null);
  assert.equal(
    httpProviderFromEnv({ ...env, BUSKER_MOCK_PROVIDER: "1" }),
    null,
  );
  assert.equal(
    httpProviderFromEnv({ ...env, BUSKER_PROVIDER_API_KEY: undefined }),
    null,
  );
  assert.equal(
    httpProviderFromEnv({
      ...env,
      BUSKER_PROVIDER_PRICE_INPUT_MICROS_PER_1M: "0.5",
    }),
    null,
  );
});

test("invalid request refuses pre-dispatch, fetch never called", async () => {
  const { calls, fetchFn } = stubFetch(okPayload);
  const provider = createHttpProvider(CONFIG, fetchFn)!;
  for (
    const bad of [
      { mode: "paid" as const, maxCostUsdMicros: 0 },
      { mode: "promo" as const, maxCostUsdMicros: 5 },
      { mode: "paid" as const, model: "acme/x:free" },
      { mode: "promo" as const, model: "acme/model-1", maxCostUsdMicros: 0 },
    ]
  ) {
    await assert.rejects(
      provider.complete({
        sessionId: "s1",
        route: "r1",
        messages: [{ role: "user", content: "hi" }],
        maxCostUsdMicros: 10_000,
        ...bad,
      }),
      (err: unknown) => isProviderNotDispatched(err),
    );
  }
  assert.equal(calls.length, 0);
});

test("post-dispatch failure settles full reservation, no body echo", async () => {
  const { fetchFn } = stubFetch(
    `upstream said ${CONFIG.apiKey} \x1b[31mred`,
    500,
  );
  const d = deps(50_000, {
    provider: createHttpProvider(CONFIG, fetchFn),
  });
  const res = await handleCompletions(
    req({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 10_000,
      agent: AGENT_MANIFEST_ID,
      input: { type: "user_message", content: "hi" },
    }),
    d,
  );
  assert.equal(res.status, 502);
  const text = await res.text();
  assert.ok(!text.includes(CONFIG.apiKey));
  assert.ok(!text.includes("\x1b"));
  assert.equal(d.budgetState.spentUsdMicros, 10_000);
  assert.equal(d.budgetState.reservedUsdMicros, 0);
});

test("junk usage / missing cost data is refused, never $0 paid", async () => {
  for (
    const payload of [
      { ...okPayload, usage: { prompt_tokens: 10 } },
      { ...okPayload, usage: { ...okPayload.usage, cost: "free" } },
      { ...okPayload, usage: { ...okPayload.usage, cost: -1 } },
      { model: "acme/model-1", choices: [], usage: okPayload.usage },
      "not json at all",
    ]
  ) {
    const { fetchFn } = stubFetch(payload);
    const provider = createHttpProvider(CONFIG, fetchFn)!;
    await assert.rejects(
      provider.complete({
        sessionId: "s1",
        route: "r1",
        mode: "paid",
        messages: [{ role: "user", content: "hi" }],
        maxCostUsdMicros: 10_000,
      }),
      (err: unknown) => !isProviderNotDispatched(err),
    );
  }
});

test("model mismatch returns reported figure for settle-and-refuse", async () => {
  const { fetchFn } = stubFetch({ ...okPayload, model: "acme/other-2" });
  const d = deps(50_000, {
    provider: createHttpProvider(CONFIG, fetchFn),
  });
  const res = await handleCompletions(
    // The server requests the adapter's own model; a result on
    // any other is refused with the real capped spend settled.
    req({
      session_id: "s1",
      mode: "paid",
      max_cost_usd_micros: 10_000,
      agent: AGENT_MANIFEST_ID,
      input: { type: "user_message", content: "hi" },
    }),
    d,
  );
  assert.equal(res.status, 502);
  // Real capped spend settled, not $0 and not full reservation.
  assert.equal(d.budgetState.spentUsdMicros, EXPECTED_COST);
});
