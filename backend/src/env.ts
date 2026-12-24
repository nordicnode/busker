// Worker bindings (B-004). IDs in wrangler.toml are placeholders until the
// Cloudflare resources exist; secrets are names only, never values here.
export interface Env {
  DB: D1Database;
  CONFIG: KVNamespace;
  USER_BUDGET: DurableObjectNamespace;
  GLOBAL_BUDGET: DurableObjectNamespace;
  ANALYTICS_QUEUE: Queue;
  /** Guest quota DO (src/guest-quota.ts). Absent = fail closed. */
  GUEST_QUOTA?: DurableObjectNamespace;
  /** Abuse limiter DO (src/abuse-limiter.ts). Absent = fail closed. */
  ABUSE_LIMITER?: DurableObjectNamespace;
  SIGNUPS_ENABLED: string;
  MODEL_ROUTES_DISABLED: string;
  MIN_CLI_VERSION: string;
  /** Nightly pool: fixed infra charged per day, integer micro-dollars.
   * Missing/invalid fails the pool closed to $0 (src/nightly.ts). */
  FIXED_INFRA_USD_MICROS_PER_DAY?: string;
  /** Comma-separated paid provider ids serving today; empty = none. */
  PAID_PROVIDERS?: string;
  /** GitHub OAuth app client id (public identifier). Empty = auth off. */
  GITHUB_OAUTH_CLIENT_ID?: string;
  /** Session JWT HMAC secret, set via `wrangler secret put`. */
  SESSION_JWT_SECRET?: string;
  /** Abuse limits (src/abuse/rate-limit.ts): HAL-SET, no defaults.
   * Missing/invalid => params_unset, admission denies everything. */
  ABUSE_DEVICE_REQ_PER_MIN?: string;
  ABUSE_ACCOUNT_REQ_PER_MIN?: string;
  ABUSE_NETWORK_LAYER_ENABLED?: string;
  ABUSE_NETWORK_REQ_PER_MIN?: string;
  ABUSE_DEVICE_CONCURRENCY?: string;
  ABUSE_ACCOUNT_CONCURRENCY?: string;
  ABUSE_ACCOUNT_DAILY_COST_MICROS?: string;
  ABUSE_COHORT_PROBATIONARY_DAILY_MICROS?: string;
  ABUSE_COHORT_ESTABLISHED_DAILY_MICROS?: string;
  ABUSE_COHORT_RESTRICTED_DAILY_MICROS?: string;
  ABUSE_TIGHTEN_BPS_THROTTLED?: string;
  ABUSE_TIGHTEN_BPS_DEGRADED?: string;
  ABUSE_WATCH_BPS?: string;
  ABUSE_LEASE_TTL_MS?: string;
  /** "1" enables the deterministic $0 mock provider (dev/tests). */
  BUSKER_MOCK_PROVIDER?: string;
  /** Real provider adapter (src/provider-http.ts): "1" plus every
   * field below, else no provider. Key via `wrangler secret put`,
   * never a value in this repo. Prices are integer micro-dollars
   * per 1M tokens; junk/missing fails closed to $0 spent. */
  BUSKER_REAL_PROVIDER?: string;
  BUSKER_PROVIDER_BASE_URL?: string;
  BUSKER_PROVIDER_API_KEY?: string;
  BUSKER_PROVIDER_ID?: string;
  BUSKER_PROVIDER_MODEL?: string;
  BUSKER_PROVIDER_PRICE_INPUT_MICROS_PER_1M?: string;
  BUSKER_PROVIDER_PRICE_CACHED_MICROS_PER_1M?: string;
  BUSKER_PROVIDER_PRICE_OUTPUT_MICROS_PER_1M?: string;
  /** Comma-separated $0 promo model ids (:free or /promo only). */
  PROMO_MODELS?: string;
  /** Guest quota bounds: lower-only (max 3 / global 300 INTERIM);
   * above-max or malformed fails closed, never clamped. */
  GUEST_QUOTA_DAILY_REQUESTS?: string;
  GUEST_QUOTA_GLOBAL_DAILY_REQUESTS?: string;
  /** Prepaid caps (src/prepaid.ts): lower-only vs $1/day + $10/mo
   * hard caps; malformed/above-hard invalid, never clamped. */
  PREPAID_DAILY_CAP_USD_MICROS?: string;
  PREPAID_MONTHLY_CAP_USD_MICROS?: string;
  /** Alert webhook (secret, https only). Unset = no delivery; the D1
   * alert row is the durable record either way. */
  ALERT_WEBHOOK_URL?: string;
}
