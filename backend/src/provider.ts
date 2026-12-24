// Provider + promo route (backend delta, selective TS port).
//
// Space busker-landable-bundle (46 files, PASS 221 claimed, tar
// 2a2df7c9 vs main 48c30d6) publishes no read/download actions and
// its completions.mjs imports a provider-route.mjs (99e3e69d…) that
// is NOT in the delta and NOT on main. So this is not a verbatim
// landing: it ports the delta's intent into main's TS routes —
// mock provider, $0 promo with badge + opt-in, session route
// pinning for cache stability — fail-closed everywhere.
//
// Zero-loss: no real provider is configured by default, promo is
// $0-only (allowlisted :free/promo models, empty allowlist = off),
// paid still reserves against the revenue-pegged pool in routes.ts
// before any provider call and settles actual <= reserved. Nothing
// here can spend: the only bundled provider is the deterministic
// mock, enabled only by explicit env flag for tests/dev.
//
// PASS 255 selective hardening (nordicnode0012@gmail.com Space 52
// files PASS 255 tar aa328ae7 vs 2a456a4; Space publishes no
// read/download actions, so repo-native port of its
// config/provider/completions intent, not verbatim): provider
// results are validated before any settle/echo (a NaN cost must
// never settle NaN), promo ids / pins / mock inputs are bounded
// junk-safe. No real provider, promo still empty-allowlist off.
// PASS 260: result fields read once, throwing getters are null.
// PASS 266 selective hardening (Space PASS 266 tar b127a497 vs
// 31fcc91, repo-native): promo allowlist entries are re-validated
// at use, mock requests are role/total bounded, env getters fail
// closed to no provider.
// PASS 269 selective hardening (Space PASS 269 tar 7573cf8e vs
// d344f43, repo-native): mock validates the whole request
// envelope (session/route/mode/max-cost), promo max-cost must
// be exactly $0.
// PASS 272 selective hardening (Space PASS 272 tar df2eb319 vs
// 426cc23, repo-native): mock messages snapshotted once (a
// flipping messages getter cannot validate one list and run
// another), promo config over the 64-model bound is off rather
// than silently truncated, allowlist length checked pre-spread.
// PASS 278 selective hardening (Space PASS 278 tar 699ac9e3 vs
// 10e8616, repo-native): provider results are token-bounded and
// completion text carrying terminal/control escapes (beyond
// tab/newline/carriage-return) is refused, never echoed.
// PASS 281 selective hardening (Space PASS 281 tar 85917fc9 vs
// a3fc477, repo-native): C1 controls (incl. CSI) and bidi
// override/isolate marks are unsafe in echoed text too, not
// just C0/DEL.
// PASS 287 selective hardening (Space PASS 287 tar 074a35c1 vs
// 75aa311, repo-native): a completion with no non-empty user
// turn (system/tool/assistant only, or blank user content) is
// not a request that may reserve or spend; mock agrees.
// PASS 290 selective hardening (Space PASS 290 tar 70f2e555 vs
// d265dbf, repo-native): a result must be coherent to settle or
// echo — empty completion text, or zero input/output tokens for
// a non-empty completion, is garbled, never a paid-for answer.
// PASS 293 selective hardening (Space PASS 293 tar a030b982 vs
// 2268295, provider 1b81f483, repo-native): whitespace-only
// completion text is not a result to settle/echo; the mock
// refuses a promo request naming a non-promo model and a paid
// request with a $0 ceiling, agreeing with routes.ts; session
// route pins can be bound to an authenticated owner.
// PASS 299 selective hardening (Space PASS 299 tar 362add16 vs
// e50a2a9, config 00b059d2 / provider 56de68d5 / completions
// 07dca0bc, repo-native): isPromoModel itself requires the
// log/train + opt-in badge — a hand-built config with a hidden
// or junk badge is not a $0 promo allowlist, agreeing with the
// badge check routes.ts already made. Lone surrogates are
// unsafe echoed text too: garbled encoding, never a completion.

// PASS 296 selective hardening (Space PASS 296 tar 3ba64153 vs
// e1b3402, repo-native): result cost above the $100 ceiling
// parseCompletionRequest admits can never be covered by a
// reservation here and is garbled; the mock envelope refuses
// the same ceiling, agreeing with routes.ts.
// PASS 302 selective hardening (Space PASS 302 tar af4e297e vs
// 2b88fdb, repo-native): a promo-shaped model never runs on the
// paid route (mock agrees with routes.ts parse), and invisible
// format characters (soft hyphen, zero-width space, LRM/RLM,
// word joiner, BOM) are unsafe in echoed text, matching the ADS
// bidi-parity set; ZWJ/ZWNJ stay allowed for real scripts.
// PASS 312 selective hardening (nordicnode0012@gmail.com Space59
// vs bcb9c95, repo-native): the mock promo route must name a
// promo-shaped model (a null model returned a paid-shaped id at
// $0), and route pins refresh LRU order so an active session is
// not evicted ahead of idle newer ones.
// PASS 316 selective hardening (nordicnode0012@gmail.com Space59
// vs main 4e3d83f, repo-native): a leading "promo" segment is
// promo-shaped too ("promo/model-x" ran on the paid route and
// could never be allowlisted), and a promo-shaped mock default
// model is never returned on the paid route.
// PASS 307 selective hardening (Space 54 files PASS 307 tar
// da729e42 vs de2c0f5, repo-native): promo-shaped means a real
// "promo" segment, not any id containing the substring —
// "vendor/promotional-1" is a paid model and must never enter
// the $0 allowlist by config, nor be refused on the paid route.
// Invisible tag/format characters (Unicode tags, interlinear
// annotation, invisible operators) are unsafe echoed text too:
// they can hide instructions in a terminal or log.
// PASS 322 selective hardening (nordicnode0012@gmail.com Space59
// vs main d805ca5, repo-native): promo shaping is
// case-insensitive — "x/model:FREE" / "x/PROMO" ran on the paid
// route (pool spend, no badge/opt-in) while the lowercase
// spellings were refused; segment boundaries still keep
// "vendor/promotional-1" an ordinary paid model.
// Promo allowlist wiring e2e (vs main 3c04164): a junk/paid/
// empty entry in PROMO_MODELS garbles the WHOLE allowlist off
// (it was silently dropped, so config and operator intent
// disagreed), and validPromoAllowlist is the one snapshot
// every surface (config view, router, kill surface,
// completions) validates against, so no surface can advertise
// or run a promo another surface would refuse.

/** A model-issued tool call; arguments is a JSON object string. */
export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** Provider-facing message. tool_calls only on assistant turns,
 * tool_call_id only on tool turns; both are built by the Worker
 * from the server-owned agent envelope (src/agent/), never taken
 * from a client-written message list. */
export interface ProviderMessage {
  role: string;
  content: string;
  tool_calls?: ProviderToolCall[];
  tool_call_id?: string;
}

/** Server-owned tool spec (src/agent/manifest.ts). */
export interface ProviderToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ProviderRequest {
  sessionId: string;
  route: string;
  /** Model id chosen by the Worker (promo allowlist); null/absent =
   * the adapter's configured default. Never client-chosen on the
   * sponsored routes. */
  model?: string | null;
  mode: "promo" | "paid";
  messages: ProviderMessage[];
  /** Server-owned tool set; absent = no tools offered. */
  tools?: readonly ProviderToolSpec[];
  maxCostUsdMicros: number;
  /** PASS 324: aborted when the hold heartbeat reports definitive
   * hold loss mid-attempt. Adapters should stop upstream work;
   * routes settles the ceiling either way. */
  signal?: AbortSignal;
}

export interface ProviderResult {
  text: string;
  model: string;
  provider: string;
  costUsdMicros: number;
  cachedTokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Present (non-empty) only when the model called tools. Shape
   * only here; routes.ts validates names/args against the manifest. */
  toolCalls?: ProviderToolCall[];
}

export interface ProviderPort {
  /**
   * Zero-loss contract (settle policy, ADR-0007): once complete() is
   * called the paid route assumes the request MAY have reached the
   * provider and been billed. Any throw, timeout or junk result is
   * then settled at the FULL reservation (cost_source
   * reserved_unknown). The only way to get a $0 settle is to throw
   * a ProviderNotDispatchedError, and an adapter may throw it ONLY
   * when it provably sent nothing (it failed validation/serialisation
   * before opening any connection).
   */
  complete(request: ProviderRequest): Promise<ProviderResult>;
  /** Model the adapter dispatches by default. On the paid route the
   * Worker requests it explicitly and refuses a result naming any
   * other (server-owned model: the client never chooses one). */
  readonly model?: string;
}

const NOT_DISPATCHED = Symbol.for("busker.provider.not_dispatched");

/** Thrown by a provider adapter only when the request provably never
 * left Busker (pre-send validation). See ProviderPort. */
export class ProviderNotDispatchedError extends Error {
  readonly [NOT_DISPATCHED] = true;
  constructor(message = "provider request not dispatched") {
    super(message);
    this.name = "ProviderNotDispatchedError";
  }
}

/** True only for a real ProviderNotDispatchedError (instance AND own
 * brand). Anything else thrown after dispatch is unknown cost. */
export function isProviderNotDispatched(err: unknown): boolean {
  try {
    return err instanceof ProviderNotDispatchedError &&
      Object.prototype.hasOwnProperty.call(err, NOT_DISPATCHED) &&
      (err as unknown as Record<symbol, unknown>)[NOT_DISPATCHED] === true;
  } catch {
    return false;
  }
}

/**
 * Text unsafe to echo to a terminal/log: C0 (except tab/newline/
 * CR), DEL, C1 controls (0x80-0x9f, incl. CSI 0x9b), bidi
 * override/isolate marks that can visually reorder a line, lone
 * surrogates (garbled encoding that JSON/terminals mangle), and
 * invisible format characters (soft hyphen, zero-width space,
 * LRM/RLM, word joiner, BOM) that hide content in a terminal or
 * log. ZWJ/ZWNJ are legitimate in real scripts and stay allowed.
 */
export function hasUnsafeControls(text: string): boolean {
  return [...text].some((c) => {
    const code = c.codePointAt(0) as number;
    return (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 127 && code <= 159) ||
      code === 0x061c ||
      code === 0x00ad ||
      code === 0x034f ||
      code === 0x180e ||
      code === 0x200b ||
      code === 0x200e ||
      code === 0x200f ||
      code === 0x2060 ||
      code === 0xfeff ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2061 && code <= 0x2064) ||
      (code >= 0x2066 && code <= 0x206f) ||
      (code >= 0xfff9 && code <= 0xfffb) ||
      code === 0xe0001 ||
      (code >= 0xe0020 && code <= 0xe007f) ||
      (code >= 0xd800 && code <= 0xdfff)
    );
  });
}

/** Lone UTF-16 surrogates: garbled encoding whose bytes mutate
 * at any UTF-8 boundary (provider, cache prefix, log). Valid
 * surrogate pairs (emoji etc.) are fine. */
export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

const SANE_ID = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;
export function isSaneProviderId(v: unknown, max = 256): v is string {
  return (
    typeof v === "string" &&
    v.length >= 1 &&
    v.length <= max &&
    SANE_ID.test(v) &&
    !v.includes("//") &&
    !v.endsWith("/") &&
    !v.endsWith(":")
  );
}

/**
 * Promo-shaped model id: $0 promo naming (":free" suffix or
 * "/promo" segment). Such a model may only run on the promo
 * route, with allowlist + badge + opt-in; naming one on the
 * paid route would spend the pool on a model whose terms are
 * logging/training, with no badge ever shown.
 */
export function isPromoShapedModel(model: string): boolean {
  if (typeof model !== "string") return false;
  // Segment-boundary match: "acme/promo/model", "x/promo-y" and
  // a leading "promo/model-x" segment are promo-shaped;
  // "vendor/promotional-1" merely contains
  // the substring and is an ordinary paid model. Case does not
  // change the bargain: ":FREE" / "/PROMO" are the same naming.
  const lower = model.toLowerCase();
  return lower.endsWith(":free") || /(^|\/)promo($|[-/])/.test(lower);
}

/**
 * Validate a provider result before settle/echo. Anything junk
 * (NaN/negative/fractional cost or tokens, cached > input,
 * non-string text/model/provider, control-bearing ids) is null:
 * callers settle $0 and refuse, never echo it.
 */
export function validateProviderResult(
  value: unknown,
): ProviderResult | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const r = value as Record<string, unknown>;
  let text: unknown, model: unknown, provider: unknown;
  let cost: unknown, cached: unknown, input: unknown, output: unknown;
  let toolCallsRaw: unknown;
  try {
    toolCallsRaw = r.toolCalls;
    text = r.text;
    model = r.model;
    provider = r.provider;
    cost = r.costUsdMicros;
    cached = r.cachedTokens;
    input = r.inputTokens;
    output = r.outputTokens;
  } catch {
    return null;
  }
  for (const n of [cost, cached, input, output]) {
    if (!Number.isSafeInteger(n) || (n as number) < 0) return null;
  }
  if ((cost as number) > 100_000_000) return null;
  // Token figures beyond any request this backend admits
  // (<=1M chars in) are garbled, not usage to record/echo.
  if ((input as number) > 10_000_000 || (output as number) > 10_000_000) {
    return null;
  }
  if ((cached as number) > (input as number)) return null;
  // Coherence: a completion with no text, or token figures that
  // claim nothing was read/written, is not a result to settle.
  if ((input as number) < 1 || (output as number) < 1) return null;
  const toolCalls = validateToolCallsShape(toolCallsRaw);
  if (toolCalls === null) return null;
  if (
    typeof text !== "string" ||
    // Empty/whitespace-only is no completion at all: never
    // settle or echo it as a paid-for answer — unless the model
    // answered with tool calls, which carry the turn.
    (text.trim().length === 0 && toolCalls.length === 0) ||
    text.length > 1_000_000 ||
    hasUnsafeControls(text)
  ) {
    return null;
  }
  if (!isSaneProviderId(model) || !isSaneProviderId(provider, 128)) {
    return null;
  }
  return {
    text,
    model,
    provider,
    costUsdMicros: cost as number,
    cachedTokens: cached as number,
    inputTokens: input as number,
    outputTokens: output as number,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/** Shape-only check of result tool calls (absent = none). Junk is
 * null; names/args are checked against the manifest by routes.ts. */
function validateToolCallsShape(raw: unknown): ProviderToolCall[] | null {
  if (raw === undefined) return [];
  try {
    if (!Array.isArray(raw) || raw.length > 16) return null;
    const out: ProviderToolCall[] = [];
    for (const call of [...raw]) {
      if (out.length >= 16) return null;
      if (typeof call !== "object" || call === null || Array.isArray(call)) {
        return null;
      }
      const c = call as Record<string, unknown>;
      const id = c.id;
      const name = c.name;
      const args = c.arguments;
      if (
        !isSaneProviderId(id, 128) || !isSaneProviderId(name, 64) ||
        typeof args !== "string" || args.length > 400_000 ||
        hasUnsafeControls(args)
      ) {
        return null;
      }
      out.push({ id, name, arguments: args });
    }
    return out;
  } catch {
    return null;
  }
}

/** Deterministic $0 mock. Never invents spend; echoes no prompt. */
export function createMockProvider(model = "mock/mock-1"): ProviderPort {
  const safeModel =
    isSaneProviderId(model) && !isPromoShapedModel(model)
      ? model
      : "mock/mock-1";
  return {
    async complete(request) {
      let messages: { role: string; content: string }[];
      let resultModel = safeModel;
      try {
        const sessionId = request?.sessionId;
        const route = request?.route;
        const mode = request?.mode;
        const maxCost = request?.maxCostUsdMicros;
        const reqModel = request?.model;
        const messagesRaw = request?.messages;
        if (typeof reqModel === "string") resultModel = reqModel;
        if (
          !isSaneProviderId(sessionId, 128) ||
          !isSaneProviderId(route, 128) ||
          (mode !== "promo" && mode !== "paid") ||
          !Number.isSafeInteger(maxCost) ||
          (maxCost as number) < 0 ||
          (maxCost as number) > 100_000_000 ||
          (mode === "promo" && maxCost !== 0) ||
          // Paid with a $0 ceiling is incoherent (routes.ts
          // refuses it at parse); promo naming a non-promo
          // model must never run at $0 under a paid name.
          (mode === "paid" && maxCost === 0) ||
          (mode === "promo" && typeof reqModel !== "string") ||
          (mode === "promo" && typeof reqModel === "string" &&
            !isPromoShapedModel(reqModel)) ||
          // Paid naming a promo-shaped model is the mirror
          // incoherence: pool spend on logging/training terms
          // with no badge/opt-in. Routes.ts parse refuses it;
          // the mock agrees.
          (mode === "paid" && typeof reqModel === "string" &&
            isPromoShapedModel(reqModel)) ||
          (reqModel !== undefined && reqModel !== null &&
            !isSaneProviderId(reqModel)) ||
          !Array.isArray(messagesRaw) ||
          messagesRaw.length === 0 ||
          messagesRaw.length > 256
        ) {
          throw new Error("invalid provider request");
        }
        let total = 0;
        const snapshot = [...messagesRaw];
        if (snapshot.length === 0 || snapshot.length > 256) {
          throw new Error("invalid provider request");
        }
        messages = snapshot.map((m) => {
          const role = m?.role;
          const content = m?.content;
          if (
            (role !== "system" && role !== "user" &&
              role !== "assistant" && role !== "tool") ||
            typeof content !== "string" ||
            content.length > 200_000 ||
            // PASS 318: mock agrees with routes.ts parse — lone
            // surrogates are garbled, never a prompt to run.
            hasLoneSurrogate(content)
          ) {
            throw new Error("invalid provider request");
          }
          total += content.length;
          if (total > 1_000_000) throw new Error("invalid provider request");
          return { role, content };
        });
        // Mirror routes.ts ordering: system only leading, tool
        // only after assistant/tool.
        for (let i = 0; i < messages.length; i++) {
          const role = messages[i]?.role;
          if (role === "system" && i > 0 && messages[i - 1]?.role !== "system") {
            throw new Error("invalid provider request");
          }
          if (role === "tool" &&
              (i === 0 || (messages[i - 1]?.role !== "assistant" &&
                messages[i - 1]?.role !== "tool" &&
                messages[i - 1]?.role !== "user"))) {
            throw new Error("invalid provider request");
          }
        }
        if (!messages.some((m) => m.role === "user" && m.content.trim().length > 0)) {
          throw new Error("invalid provider request");
        }
      } catch {
        // The mock validates before "sending": nothing left Busker.
        throw new ProviderNotDispatchedError("invalid provider request");
      }
      const inputTokens = Math.max(
        1,
        messages.reduce((n, m) => n + Math.ceil(m.content.length / 4), 0),
      );
      return {
        text: "[mock completion]",
        model: resultModel,
        provider: "mock",
        costUsdMicros: 0,
        cachedTokens: 0,
        inputTokens,
        outputTokens: 4,
      };
    },
  };
}

export interface PromoConfig {
  /** Exact model ids allowed at $0. Empty = promo off. */
  models: string[];
  /** Badge shown to the user (logging/training terms), never hidden. */
  badge: string;
}

export const PROMO_BADGE =
  "Promo model: $0, provider may log/train on prompts. Opt-in only.";

/** Kill-switch surface / disabled-route name for the promo
 * route. An operator disabling "promo_models" in the live KV
 * switch stops promo completions and config advertising;
 * completions enforce it server-side, never trusting the
 * client-supplied route name to name the surface. */
export const PROMO_KILL_SURFACE = "promo_models" as const;

function isPromoAllowlistEntry(entry: unknown): entry is string {
  return (
    typeof entry === "string" &&
    entry.length >= 3 &&
    entry.includes("/") &&
    isSaneProviderId(entry) &&
    isPromoShapedModel(entry)
  );
}

/**
 * Parse PROMO_MODELS (comma-separated). Empty = promo off.
 * Every entry must be a $0 promo id (:free or /promo segment):
 * a paid/junk/empty entry garbles the WHOLE allowlist off,
 * never silently dropped — a config typo must not leave the
 * operator believing one allowlist is live while another is,
 * and a paid model must never slip into the $0 route.
 */
export function parsePromoConfig(raw: string | undefined): PromoConfig {
  if (typeof raw !== "string" || raw.length > 16_384) {
    return { models: [], badge: PROMO_BADGE };
  }
  if (raw.trim() === "") return { models: [], badge: PROMO_BADGE };
  const parts = raw.split(",");
  // Over-bound config is garbled, not truncated into validity.
  if (parts.length > 64) return { models: [], badge: PROMO_BADGE };
  const entries = parts.map((s) => s.trim());
  if (!entries.every(isPromoAllowlistEntry)) {
    return { models: [], badge: PROMO_BADGE };
  }
  return { models: [...new Set(entries)], badge: PROMO_BADGE };
}

/**
 * The one allowlist snapshot every promo surface validates
 * against: 1..64 entries, every entry re-validated at use (a
 * hand-built config with a paid/junk entry is not a $0
 * allowlist at all), and the badge carrying the log/train +
 * opt-in warning (a hidden/junk badge is off, never echoed).
 * Fields are read once; anything junk/throwing is null.
 */
export function validPromoAllowlist(
  config: PromoConfig | null | undefined,
): PromoConfig | null {
  try {
    if (!config || typeof config !== "object") return null;
    const modelsRaw: unknown = config.models;
    const badge: unknown = config.badge;
    if (!Array.isArray(modelsRaw) || modelsRaw.length > 64) return null;
    const models: unknown[] = [...modelsRaw];
    if (models.length < 1 || !models.every(isPromoAllowlistEntry)) {
      return null;
    }
    if (
      typeof badge !== "string" ||
      badge.length === 0 ||
      badge.length > 512 ||
      hasUnsafeControls(badge) ||
      !/log\/train/i.test(badge) ||
      !/opt-in/i.test(badge)
    ) {
      return null;
    }
    return { models: models as string[], badge };
  } catch {
    return null;
  }
}

export function isPromoModel(config: PromoConfig, model: string): boolean {
  const valid = validPromoAllowlist(config);
  return (
    valid !== null &&
    isSaneProviderId(model) &&
    valid.models.includes(model)
  );
}

/**
 * Session route pinning (caching): first route seen for a session
 * wins for the session's life, so the prompt prefix / provider
 * cache never diverges mid-session. Bounded, oldest evicted.
 */
export class SessionRoutePins {
  private pins = new Map<string, string>();
  private maxSessions: number;
  constructor(maxSessions = 10_000) {
    this.maxSessions =
      Number.isSafeInteger(maxSessions) &&
      maxSessions >= 1 &&
      maxSessions <= 100_000
        ? maxSessions
        : 10_000;
  }
  pin(sessionId: string, route: string, owner?: string): string {
    if (!isSaneProviderId(sessionId, 128) || !isSaneProviderId(route, 128)) {
      return isSaneProviderId(route, 128) ? route : "default";
    }
    // Owner-bound when the caller is authenticated: session_id
    // is client-chosen, so the same id under another subject is
    // a different session, never this one's pin. A junk owner
    // stores nothing rather than pinning unbound.
    if (owner !== undefined && !isSaneProviderId(owner, 128)) return route;
    const key = owner === undefined ? sessionId : `${owner}\0${sessionId}`;
    const existing = this.pins.get(key);
    if (existing !== undefined) {
      // Refresh LRU order: capacity eviction deletes the
      // oldest-inserted pin, so an active session that keeps
      // re-pinning was evicted ahead of idle newer ones and
      // could then re-pin a different route mid-session,
      // diverging the prompt prefix / provider cache.
      this.pins.delete(key);
      this.pins.set(key, existing);
      return existing;
    }
    if (this.pins.size >= this.maxSessions) {
      const oldest = this.pins.keys().next().value;
      if (oldest !== undefined) this.pins.delete(oldest);
    }
    this.pins.set(key, route);
    return route;
  }
  get size(): number {
    return this.pins.size;
  }
}

/**
 * Provider from env: mock only when BUSKER_MOCK_PROVIDER=1.
 * Anything else returns null (provider_not_configured, $0 spent)
 * until a real provider is wired with prepaid hard caps.
 */
export function providerFromEnv(env: {
  BUSKER_MOCK_PROVIDER?: string;
}): ProviderPort | null {
  try {
    return env?.BUSKER_MOCK_PROVIDER === "1" ? createMockProvider() : null;
  } catch {
    return null;
  }
}
