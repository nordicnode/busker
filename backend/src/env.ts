// Worker bindings (B-004). IDs in wrangler.toml are placeholders until the
// Cloudflare resources exist; secrets are names only, never values here.
export interface Env {
  DB: D1Database;
  CONFIG: KVNamespace;
  USER_BUDGET: DurableObjectNamespace;
  ANALYTICS_QUEUE: Queue;
  GLOBAL_DAILY_SPEND_LIMIT_USD: string;
  SIGNUPS_ENABLED: string;
  MODEL_ROUTES_DISABLED: string;
  MIN_CLI_VERSION: string;
}
