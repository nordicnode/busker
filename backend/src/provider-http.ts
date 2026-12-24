// Real provider HTTP adapter (mock-to-real shape, core product).
//
// Until now the only ProviderPort was the deterministic $0 mock:
// a funded pool still answered provider_not_configured. This is
// the adapter a real provider plugs into, with fetch injectable
// so the whole shape is proven end-to-end against a stub — no
// real key, no spend, nothing dialled in tests.
//
// Zero-loss contract (see ProviderPort / ADR-0007):
// - Config is validated at construction; anything junk returns
//   null (provider_not_configured, $0) rather than a half-wired
//   adapter. Env wiring additionally requires an explicit
//   BUSKER_REAL_PROVIDER=1 plus base URL, key, provider id,
//   model and pricing — every field, no defaults that spend.
// - Request validation mirrors the mock envelope and throws
//   ProviderNotDispatchedError: provably nothing was sent, so
//   routes settle $0. Everything after fetch is invoked is
//   post-dispatch: any failure throws a plain sanitised Error
//   and routes settle the FULL reservation (cost unknown).
// - Cost is never invented as $0 on the paid route. It comes
//   from the provider-reported usage.cost when present, else
//   from configured per-1M-token pricing (ceil, cached tokens
//   at the cached rate). Neither available = junk result.
// - A result naming a different / promo-shaped model, or costing
//   more than the reservation, is returned as reported so
//   routes.ts can settle the real capped spend and refuse —
//   throwing here would settle the full reservation instead and
//   lose the provider's own figure.
// - The API key travels only in the Authorization header to the
//   configured provider. It is never echoed in errors, results
//   or logs; provider error bodies are never read or echoed.
// - Caching: messages are forwarded byte-identical (no ads, no
//   Busker metadata in the prompt) and prompt_cache_key is an
//   opaque SHA-256 of session+route, never the raw session id.

import {
  hasLoneSurrogate,
  hasUnsafeControls,
  isPromoShapedModel,
  isSaneProviderId,
  ProviderNotDispatchedError,
  validateProviderResult,
  type ProviderPort,
  type ProviderRequest,
  type ProviderResult,
} from "./provider.ts";

export interface HttpProviderConfig {
  /** https origin (+ optional path prefix), no credentials/query. */
  baseUrl: string;
  apiKey: string;
  providerId: string;
  /** Model used when the client named none. */
  defaultModel: string;
  /** Integer micro-dollars per 1M tokens. All three required. */
  priceInputUsdMicrosPer1M: number;
  priceCachedUsdMicrosPer1M: number;
  priceOutputUsdMicrosPer1M: number;
  timeoutMs?: number;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

const MAX_PRICE_PER_1M = 1_000_000_000; // $1000 / 1M tokens ceiling
const MAX_RESPONSE_CHARS = 2_000_000;

function sanePrice(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 &&
    (v as number) <= MAX_PRICE_PER_1M;
}

function parseBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" || url.username !== "" ||
    url.password !== "" || url.search !== "" || url.hash !== "" ||
    url.hostname === ""
  ) {
    return null;
  }
  return url.toString().replace(/\/+$/, "");
}

function validateConfig(
  config: HttpProviderConfig,
): Required<HttpProviderConfig> | null {
  try {
    if (!config || typeof config !== "object") return null;
    const baseUrl = parseBaseUrl(config.baseUrl);
    const apiKey = config.apiKey;
    if (
      baseUrl === null ||
      typeof apiKey !== "string" || apiKey.length < 8 ||
      apiKey.length > 512 || /\s/.test(apiKey) ||
      hasUnsafeControls(apiKey) ||
      !isSaneProviderId(config.providerId, 128) ||
      !isSaneProviderId(config.defaultModel) ||
      !sanePrice(config.priceInputUsdMicrosPer1M) ||
      !sanePrice(config.priceCachedUsdMicrosPer1M) ||
      !sanePrice(config.priceOutputUsdMicrosPer1M) ||
      // A paid adapter priced $0 across the board would settle
      // real spend as free; promo $0 goes through promo config.
      (config.priceInputUsdMicrosPer1M === 0 &&
        config.priceOutputUsdMicrosPer1M === 0)
    ) {
      return null;
    }
    const timeoutMs = config.timeoutMs === undefined
      ? 60_000
      : config.timeoutMs;
    if (
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 ||
      timeoutMs > 120_000
    ) {
      return null;
    }
    return { ...config, baseUrl, timeoutMs };
  } catch {
    return null;
  }
}

/** Mirror of the mock envelope: refuse before sending anything. */
function validateRequest(
  request: ProviderRequest,
  defaultModel: string,
): { model: string; messages: { role: string; content: string }[] } {
  const fail = (): never => {
    throw new ProviderNotDispatchedError("invalid provider request");
  };
  let model: string;
  let messages: { role: string; content: string }[];
  try {
    const { sessionId, route, mode, maxCostUsdMicros } = request ?? {};
    const reqModel = request?.model;
    model = typeof reqModel === "string" ? reqModel : defaultModel;
    if (
      !isSaneProviderId(sessionId, 128) ||
      !isSaneProviderId(route, 128) ||
      (mode !== "promo" && mode !== "paid") ||
      !Number.isSafeInteger(maxCostUsdMicros) ||
      maxCostUsdMicros < 0 || maxCostUsdMicros > 100_000_000 ||
      (mode === "promo" && maxCostUsdMicros !== 0) ||
      (mode === "paid" && maxCostUsdMicros === 0) ||
      !isSaneProviderId(model) ||
      (mode === "promo" && !isPromoShapedModel(model)) ||
      (mode === "paid" && isPromoShapedModel(model)) ||
      (reqModel !== undefined && reqModel !== null &&
        !isSaneProviderId(reqModel)) ||
      !Array.isArray(request?.messages) ||
      request.messages.length === 0 || request.messages.length > 256
    ) {
      fail();
    }
    let total = 0;
    messages = [...request.messages].map((m) => {
      const role = m?.role;
      const content = m?.content;
      if (
        (role !== "system" && role !== "user" &&
          role !== "assistant" && role !== "tool") ||
        typeof content !== "string" || content.length > 200_000 ||
        hasLoneSurrogate(content)
      ) {
        fail();
      }
      total += (content as string).length;
      if (total > 1_000_000) fail();
      return { role: role as string, content: content as string };
    });
    for (let i = 0; i < messages.length; i++) {
      const role = messages[i]?.role;
      if (role === "system" && i > 0 && messages[i - 1]?.role !== "system") {
        fail();
      }
      if (
        role === "tool" &&
        (i === 0 || (messages[i - 1]?.role !== "assistant" &&
          messages[i - 1]?.role !== "tool" &&
          messages[i - 1]?.role !== "user"))
      ) {
        fail();
      }
    }
    if (!messages.some((m) => m.role === "user" && m.content.trim() !== "")) {
      fail();
    }
  } catch (err) {
    if (err instanceof ProviderNotDispatchedError) throw err;
    fail();
  }
  return { model: model!, messages: messages! };
}

async function cacheKey(sessionId: string, route: string): Promise<string> {
  const data = new TextEncoder().encode(`busker\0${route}\0${sessionId}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function costFromUsage(
  usage: Record<string, unknown>,
  cfg: Required<HttpProviderConfig>,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
): number | null {
  // Provider-reported cost (USD, e.g. OpenRouter usage.cost)
  // wins when sane; ceil so we never undercount by a fraction.
  const reported = usage.cost;
  if (reported !== undefined) {
    if (
      typeof reported !== "number" || !Number.isFinite(reported) ||
      reported < 0 || reported > 100
    ) {
      return null;
    }
    return Math.ceil(reported * 1_000_000);
  }
  const uncached = inputTokens - cachedTokens;
  const micros =
    (uncached * cfg.priceInputUsdMicrosPer1M +
      cachedTokens * cfg.priceCachedUsdMicrosPer1M +
      outputTokens * cfg.priceOutputUsdMicrosPer1M) / 1_000_000;
  if (!Number.isFinite(micros) || micros < 0) return null;
  return Math.ceil(micros);
}

export function createHttpProvider(
  config: HttpProviderConfig,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): ProviderPort | null {
  const cfg = validateConfig(config);
  if (cfg === null || typeof fetchFn !== "function") return null;
  return {
    async complete(request: ProviderRequest): Promise<ProviderResult> {
      const { model, messages } = validateRequest(request, cfg.defaultModel);
      let key: string;
      try {
        key = await cacheKey(request.sessionId, request.route);
      } catch {
        // Still pre-dispatch: nothing has been sent.
        throw new ProviderNotDispatchedError("provider request not dispatched");
      }
      const body = JSON.stringify({
        model,
        messages,
        stream: false,
        prompt_cache_key: key,
      });
      // ---- dispatch boundary: everything below may have billed ----
      let response: { status: number; text(): Promise<string> };
      try {
        response = await fetchFn(`${cfg.baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${cfg.apiKey}`,
          },
          body,
          // PASS 324: hold-loss abort joins the adapter timeout.
          signal: request.signal
            ? AbortSignal.any([
                AbortSignal.timeout(cfg.timeoutMs),
                request.signal,
              ])
            : AbortSignal.timeout(cfg.timeoutMs),
        });
      } catch {
        throw new Error("provider request failed");
      }
      if (!response || response.status !== 200) {
        // Error body never read/echoed: it may carry key fragments,
        // prompt echoes or terminal escapes.
        throw new Error("provider request failed");
      }
      let parsed: unknown;
      try {
        const text = await response.text();
        if (typeof text !== "string" || text.length > MAX_RESPONSE_CHARS) {
          throw new Error("junk");
        }
        parsed = JSON.parse(text);
      } catch {
        throw new Error("provider returned an unreadable result");
      }
      const root = parsed as Record<string, unknown> | null;
      const choices = root?.choices;
      const first = Array.isArray(choices) ? choices[0] : undefined;
      const message = (first as Record<string, unknown> | undefined)?.message;
      const content = (message as Record<string, unknown> | undefined)
        ?.content;
      const usage = root?.usage as Record<string, unknown> | undefined;
      const details = usage?.prompt_tokens_details as
        | Record<string, unknown>
        | undefined;
      const inputTokens = usage?.prompt_tokens;
      const outputTokens = usage?.completion_tokens;
      const cachedRaw = details?.cached_tokens ?? usage?.cached_tokens ?? 0;
      if (
        !usage || typeof usage !== "object" ||
        !Number.isSafeInteger(inputTokens) ||
        !Number.isSafeInteger(outputTokens) ||
        !Number.isSafeInteger(cachedRaw)
      ) {
        throw new Error("provider returned an unreadable result");
      }
      const cost = costFromUsage(
        usage,
        cfg,
        inputTokens as number,
        cachedRaw as number,
        outputTokens as number,
      );
      if (cost === null) {
        throw new Error("provider returned an unreadable result");
      }
      if (request.mode === "promo" && cost !== 0) {
        // A promo request that cost money broke the $0 bargain;
        // junk result, routes settle per promo policy.
        throw new Error("provider returned an unreadable result");
      }
      const reportedModel = typeof root?.model === "string"
        ? root.model
        : model;
      const result = validateProviderResult({
        text: content,
        model: reportedModel,
        provider: cfg.providerId,
        costUsdMicros: cost,
        cachedTokens: cachedRaw,
        inputTokens,
        outputTokens,
      });
      if (result === null) {
        throw new Error("provider returned an unreadable result");
      }
      return result;
    },
  };
}

function parsePrice(raw: string | undefined): number {
  if (typeof raw !== "string" || !/^\d{1,10}$/.test(raw)) return -1;
  return Number(raw);
}

/**
 * Real provider from env: explicit opt-in flag AND every field.
 * Anything missing/junk = null (provider_not_configured, $0).
 * Mock + real both set is ambiguous config: fail closed.
 */
export function httpProviderFromEnv(env: {
  BUSKER_MOCK_PROVIDER?: string;
  BUSKER_REAL_PROVIDER?: string;
  BUSKER_PROVIDER_BASE_URL?: string;
  BUSKER_PROVIDER_API_KEY?: string;
  BUSKER_PROVIDER_ID?: string;
  BUSKER_PROVIDER_MODEL?: string;
  BUSKER_PROVIDER_PRICE_INPUT_MICROS_PER_1M?: string;
  BUSKER_PROVIDER_PRICE_CACHED_MICROS_PER_1M?: string;
  BUSKER_PROVIDER_PRICE_OUTPUT_MICROS_PER_1M?: string;
}): ProviderPort | null {
  try {
    if (env?.BUSKER_REAL_PROVIDER !== "1") return null;
    if (env.BUSKER_MOCK_PROVIDER === "1") return null;
    return createHttpProvider({
      baseUrl: env.BUSKER_PROVIDER_BASE_URL ?? "",
      apiKey: env.BUSKER_PROVIDER_API_KEY ?? "",
      providerId: env.BUSKER_PROVIDER_ID ?? "",
      defaultModel: env.BUSKER_PROVIDER_MODEL ?? "",
      priceInputUsdMicrosPer1M: parsePrice(
        env.BUSKER_PROVIDER_PRICE_INPUT_MICROS_PER_1M,
      ),
      priceCachedUsdMicrosPer1M: parsePrice(
        env.BUSKER_PROVIDER_PRICE_CACHED_MICROS_PER_1M,
      ),
      priceOutputUsdMicrosPer1M: parsePrice(
        env.BUSKER_PROVIDER_PRICE_OUTPUT_MICROS_PER_1M,
      ),
    });
  } catch {
    return null;
  }
}
