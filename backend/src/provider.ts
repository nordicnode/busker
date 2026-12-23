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

export interface ProviderRequest {
  sessionId: string;
  route: string;
  mode: "promo" | "paid";
  messages: { role: string; content: string }[];
  maxCostUsdMicros: number;
}

export interface ProviderResult {
  text: string;
  model: string;
  provider: string;
  costUsdMicros: number;
  cachedTokens: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderPort {
  complete(request: ProviderRequest): Promise<ProviderResult>;
}

/** Deterministic $0 mock. Never invents spend; echoes no prompt. */
export function createMockProvider(model = "mock/mock-1"): ProviderPort {
  return {
    async complete(request) {
      const inputTokens = request.messages.reduce(
        (n, m) => n + Math.ceil(m.content.length / 4),
        0,
      );
      return {
        text: "[mock completion]",
        model,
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

/**
 * Parse PROMO_MODELS (comma-separated). Only ids ending :free or
 * containing /promo are accepted; anything else is dropped so a
 * paid model can never slip into the $0 route by config typo.
 */
export function parsePromoConfig(raw: string | undefined): PromoConfig {
  const models = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && (s.endsWith(":free") || s.includes("/promo")));
  return { models, badge: PROMO_BADGE };
}

export function isPromoModel(config: PromoConfig, model: string): boolean {
  return config.models.includes(model);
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
    this.maxSessions = maxSessions;
  }
  pin(sessionId: string, route: string): string {
    const existing = this.pins.get(sessionId);
    if (existing !== undefined) return existing;
    if (this.pins.size >= this.maxSessions) {
      const oldest = this.pins.keys().next().value;
      if (oldest !== undefined) this.pins.delete(oldest);
    }
    this.pins.set(sessionId, route);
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
  return env.BUSKER_MOCK_PROVIDER === "1" ? createMockProvider() : null;
}
