// Abuse checks (plan 9): layered rate limits, metadata-only,
// fail-closed. See rate-limit.ts. Not yet wired into completions:
// limits are HAL-SET env (rateLimitConfigFromEnv) and admission
// must be serialised by a Durable Object before it gates traffic;
// until then params_unset would deny everything, by design.
export * from "./rate-limit.ts";
