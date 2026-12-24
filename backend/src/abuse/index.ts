// Abuse checks (plan 9): layered rate limits, metadata-only,
// fail-closed. See rate-limit.ts. Wired into paid Free/Guest
// completions via src/abuse-limiter.ts (singleton DO serialises
// admission, HMAC-hashed identity): limits are HAL-SET env
// (rateLimitConfigFromEnv) with no defaults, so params_unset
// denies paid traffic until HAL sets every ABUSE_* var.
export * from "./rate-limit.ts";
