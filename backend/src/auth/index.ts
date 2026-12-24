// GitHub OAuth device flow + session JWT (plan 6.3/6.4, B-010).
//
// Flow: POST /v1/auth/device/start -> user enters user_code at
// github.com/login/device -> CLI polls POST /v1/auth/device/poll with
// the device_code -> Worker exchanges it with GitHub, checks the
// account is at least 30 days old (abuse gate, plan 9.5), upserts the
// user row, and issues a 15-minute session JWT + a refresh JWT.
// POST /v1/auth/refresh rotates the pair.
//
// Rules enforced here:
// - kill-switch paused stops auth too (hard stop, every tier) EXCEPT
//   a BYOK-tier account (ADR-0004 amendment 2026-12-23): BYOK costs
//   Busker $0, so a paused BYOK user can still sign in (device flow,
//   refresh) and authenticate for /v1/usage and byok_direct. Every
//   other tier stays paused; banned is never admitted;
// - signups_enabled=false blocks NEW users, existing users still log in;
// - banned tier never gets a session;
// - missing GITHUB_OAUTH_CLIENT_ID / SESSION_JWT_SECRET fails closed
//   with auth_not_configured, never an invented session;
// - the GitHub access token is used once to read /user and is never
//   stored, returned, or logged. Secrets arrive via env only.
//
// PASS258 selective landing (nordicnode0012@gmail.com Space delta 52
// files, tar 44b8842f vs 76fca55; Space publishes no read/download
// actions, so this is a repo-native port of the auth intent, not
// verbatim): junk-input hardening — JWT header/claim bounds, GitHub
// response status/size/shape checks, verification URI pinned to
// github.com, error strings allowlisted (never echoed), store and
// kill-switch failures fail closed 503, corrupt stored tier refused.
//
// PASS 349 selective hardening (nordicnode0012@gmail.com Space59
// PASS 349 tar 8e13583c, session e937d053, repo-native, not
// verbatim): every session RPC is bounded — GitHub device-flow
// fetch/body, kill-switch load, user find/upsert and refresh
// record/isActive/revoke previously awaited unbounded, so a hung
// upstream or D1 binding wedged sign-in/refresh forever. Each
// races SESSION_RPC_TIMEOUT_MS (lower-only rpcTimeoutMs; junk
// config fails closed auth_unavailable, never unbounded); timeout
// is the existing fail-closed verdict (github_unavailable /
// auth_unavailable), late landings ignored, late rejections
// swallowed. A late refresh revoke may still land: the token
// dies, never revives.
//
// Refresh revocation (migration 0007): refresh JWTs carry a jti;
// only its SHA-256 hash is stored. Rotation revokes the old jti, so
// replaying a rotated/leaked refresh token fails. When no store is
// wired (unit tests) refresh stays stateless — index.ts always
// wires the D1 store, and a store error fails closed.

import { readBoundedJson } from "../bounded-body.ts";
import type { KillSwitchConfig } from "../kill-switch.ts";

/** PASS 353 selective (telemetry 480ea4e5 body/auth bounded,
 * repo-native): device-poll/refresh request bodies previously
 * buffered via request.json() with no size or time bound
 * before validation. Reads stream under this cap (refresh
 * token max 4096 chars plus JSON overhead) and the session
 * RPC time bound; oversize/hung/malformed is the existing
 * invalid_request verdict, fail-closed. */
export const AUTH_BODY_MAX_BYTES = 8_192;

async function readAuthBody(request: Request): Promise<unknown> {
  return readBoundedJson(
    request.body,
    request.headers,
    AUTH_BODY_MAX_BYTES,
    SESSION_RPC_TIMEOUT_MS,
    "auth_body_invalid",
  );
}

export type Tier = "guest" | "free" | "plus" | "byok" | "banned";

export const SESSION_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MIN_GITHUB_ACCOUNT_AGE_DAYS = 30;

/** Hard ceiling for one session RPC; config may only lower it. */
export const SESSION_RPC_TIMEOUT_MS = 2_000;
const SESSION_RPC_TIMED_OUT = Symbol("busker.session.rpc_timed_out");

/** Lower-only session RPC override: 1..SESSION_RPC_TIMEOUT_MS,
 * else session_bad_rpc_timeout. */
export function resolveSessionRpcTimeoutMs(value: unknown): number {
  if (value === undefined) return SESSION_RPC_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 1 ||
    (value as number) > SESSION_RPC_TIMEOUT_MS
  ) {
    throw new Error("session_bad_rpc_timeout");
  }
  return value as number;
}

async function boundedSession<T>(
  op: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof SESSION_RPC_TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(SESSION_RPC_TIMED_OUT),
          timeoutMs,
        );
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === SESSION_RPC_TIMED_OUT) {
      throw new Error("session_rpc_timed_out");
    }
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Resolved bound, or null on junk config (fail closed). */
function sessionRpcTimeoutMs(deps: AuthDeps): number | null {
  try {
    return resolveSessionRpcTimeoutMs(
      (deps as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
    );
  } catch {
    return null;
  }
}

export interface SessionClaims {
  /** Busker user id (users.id). */
  sub: string;
  tier: Tier;
  typ: "session" | "refresh";
  iat: number;
  exp: number;
  /** Refresh-token id (refresh typ only); hash stored, never raw. */
  jti?: string;
}

export interface RefreshStore {
  record(jtiHash: string, userId: string, expiresAt: number): Promise<void>;
  /** True only if present, unrevoked, unexpired. */
  isActive(jtiHash: string, nowSeconds: number): Promise<boolean>;
  revoke(jtiHash: string): Promise<void>;
}

export async function hashJti(jti: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(jti),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface StoredUser {
  id: string;
  tier: Tier;
}

export interface UserStore {
  findByGithubId(githubId: number): Promise<StoredUser | null>;
  /** Insert or update login/last_seen; tier is preserved on conflict. */
  upsert(input: {
    id: string;
    githubId: number;
    githubLogin: string;
    githubCreatedAt: string;
    nowIso: string;
  }): Promise<StoredUser>;
}

export interface AuthDeps {
  /** GitHub OAuth app client id (public identifier, env var). */
  githubClientId?: string;
  /** HMAC signing secret (wrangler secret SESSION_JWT_SECRET). */
  jwtSecret?: string;
  fetchFn: typeof fetch;
  loadKillSwitch(): Promise<KillSwitchConfig>;
  users: UserStore;
  /** Seconds since epoch. */
  nowSeconds(): number;
  newUserId(): string;
  /** Refresh revocation store; wired in index.ts (migration 0007). */
  refreshStore?: RefreshStore;
  newJti?: () => string;
  /** Lower-only session RPC bound, 1..SESSION_RPC_TIMEOUT_MS;
   * junk fails closed auth_unavailable. */
  rpcTimeoutMs?: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

// --- JWT (HS256 via WebCrypto; Workers and Node >= 22 both provide it) ---

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  try {
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signJwt(
  secret: string,
  claims: Omit<SessionClaims, "iat" | "exp">,
  nowSeconds: number,
  ttlSeconds: number,
): Promise<string> {
  const header = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
  );
  const payload = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({ ...claims, iat: nowSeconds, exp: nowSeconds + ttlSeconds }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

const TIERS: ReadonlySet<string> = new Set(["guest", "free", "plus", "byok", "banned"]);

const MAX_TOKEN_LENGTH = 4096;
const MAX_GITHUB_BODY_BYTES = 65_536;

/** Printable ASCII, no whitespace/control, bounded. */
function isBoundedPrintable(value: unknown, max: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) return false;
  }
  return true;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Verify signature, expiry, and token type. Null on any failure. */
export async function verifyJwt(
  secret: string,
  token: string,
  nowSeconds: number,
  expectedTyp: "session" | "refresh",
): Promise<SessionClaims | null> {
  if (!isSafeInt(nowSeconds) || nowSeconds <= 0) return null;
  if (!isBoundedPrintable(token, MAX_TOKEN_LENGTH)) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  const [header, payload, signature] = parts as [string, string, string];
  const headerBytes = base64UrlDecode(header);
  const signatureBytes = base64UrlDecode(signature);
  const payloadBytes = base64UrlDecode(payload);
  if (!headerBytes || !signatureBytes || !payloadBytes) return null;
  // HS256 signature is exactly 32 bytes; header must be exactly the
  // alg/typ pair signJwt mints (no alg confusion, no extra fields).
  if (signatureBytes.length !== 32) return null;
  let headerClaims: unknown;
  try {
    headerClaims = JSON.parse(new TextDecoder().decode(headerBytes));
  } catch {
    return null;
  }
  if (typeof headerClaims !== "object" || headerClaims === null) return null;
  const h = headerClaims as Record<string, unknown>;
  if (
    Object.keys(h).length !== 2 ||
    h.alg !== "HS256" ||
    h.typ !== "JWT"
  ) {
    return null;
  }
  const valid = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    signatureBytes as BufferSource,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  if (!valid) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) return null;
  const c = claims as Record<string, unknown>;
  const allowedKeys = new Set(["sub", "tier", "typ", "iat", "exp", "jti"]);
  if (Object.keys(c).some((key) => !allowedKeys.has(key))) return null;
  if ("jti" in c && !isBoundedPrintable(c.jti, 128)) return null;
  if (
    !isBoundedPrintable(c.sub, 128) ||
    typeof c.tier !== "string" ||
    !TIERS.has(c.tier) ||
    c.typ !== expectedTyp ||
    !isSafeInt(c.iat) ||
    !isSafeInt(c.exp) ||
    c.exp <= nowSeconds ||
    c.iat > nowSeconds + 60 ||
    c.exp <= c.iat ||
    c.exp - c.iat > REFRESH_TTL_SECONDS + 60
  ) {
    return null;
  }
  return {
    sub: c.sub,
    tier: c.tier as Tier,
    typ: expectedTyp,
    iat: c.iat,
    exp: c.exp,
    ...(typeof c.jti === "string" ? { jti: c.jti } : {}),
  };
}

// --- Account-age gate ---

/** Whole days between GitHub account creation and now; null if unparsable. */
export function githubAccountAgeDays(
  createdAtIso: string,
  nowSeconds: number,
): number | null {
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return null;
  return Math.floor((nowSeconds * 1000 - createdMs) / 86_400_000);
}

export function isAccountOldEnough(
  createdAtIso: string,
  nowSeconds: number,
): boolean {
  const age = githubAccountAgeDays(createdAtIso, nowSeconds);
  return age !== null && age >= MIN_GITHUB_ACCOUNT_AGE_DAYS;
}

// --- GitHub device flow (fetch injected; tests mock GitHub) ---

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
}

async function githubJson(
  deps: AuthDeps,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown> | null> {
  const timeoutMs = sessionRpcTimeoutMs(deps);
  if (timeoutMs === null) return null;
  let response: Response;
  try {
    response = await boundedSession(
      Promise.resolve(deps.fetchFn(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      })),
      timeoutMs,
    );
  } catch {
    return null;
  }
  // GitHub device-flow pending/slow_down arrive as 200 + error JSON;
  // a non-2xx body is never trusted as a success shape.
  if (!response.ok) {
    // PASS 357 selective (auth c627761f GitHub body bounded,
    // repo-native): never buffer a GitHub body whole and check
    // its size afterwards. The body streams under
    // MAX_GITHUB_BODY_BYTES with the session RPC time bound;
    // oversize/hung/malformed is github_unavailable (null),
    // fail-closed. Coordinate PASS 353: that slice bounds the
    // auth request bodies, this one the GitHub response body.
    try { void response.body?.cancel().catch(() => undefined); }
    catch { /* verdict stands */ }
    return null;
  }
  try {
    const body: unknown = await readBoundedJson(
      response.body, response.headers, MAX_GITHUB_BODY_BYTES,
      timeoutMs, "github_body_invalid");
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function authConfigError(deps: AuthDeps): Response | null {
  if (
    !isBoundedPrintable(deps.githubClientId, 128) ||
    typeof deps.jwtSecret !== "string" ||
    deps.jwtSecret.trim().length < 16 ||
    deps.jwtSecret.length > 4096
  ) {
    return json(
      {
        error: "auth_not_configured",
        message:
          "GitHub sign-in is not configured on this deployment yet (GITHUB_OAUTH_CLIENT_ID / SESSION_JWT_SECRET unset).",
      },
      503,
    );
  }
  return null;
}

function killSwitchPausedResponse(): Response {
  return json(
    {
      error: "kill_switch_paused",
      message: "Busker is paused by the operator kill-switch. Try again later.",
    },
    503,
  );
}

/** Kill-switch state for auth. `error` is a dep failure (503
 * auth_unavailable, never exempt); `paused` is the operator pause,
 * which only a BYOK-tier account is exempt from (ADR-0004
 * amendment 2026-12-23). Anything other than an explicit boolean
 * false is paused. */
type PauseState =
  | { kind: "running" }
  | { kind: "paused"; response: Response }
  | { kind: "error"; response: Response };

async function pauseState(deps: AuthDeps): Promise<PauseState> {
  let killSwitch: KillSwitchConfig;
  let paused: unknown;
  const timeoutMs = sessionRpcTimeoutMs(deps);
  if (timeoutMs === null) {
    return { kind: "error", response: json({ error: "auth_unavailable" }, 503) };
  }
  try {
    killSwitch = await boundedSession(
      Promise.resolve(deps.loadKillSwitch()),
      timeoutMs,
    );
    paused = killSwitch?.paused;
  } catch {
    return { kind: "error", response: json({ error: "auth_unavailable" }, 503) };
  }
  if (paused !== false) {
    return { kind: "paused", response: killSwitchPausedResponse() };
  }
  return { kind: "running" };
}

/** Only the BYOK tier is exempt from the pause: it never spends
 * Busker money (CLI -> provider directly, ADR-0007). */
function pauseExemptTier(tier: unknown): boolean {
  return tier === "byok";
}


export async function handleDeviceStart(
  _request: Request,
  deps: AuthDeps,
): Promise<Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  // A pause still lets the device flow START: it costs nothing (one
  // GitHub call, no D1 write, no session). The tier is not known
  // until poll, which issues a session during a pause only to an
  // existing BYOK-tier account (ADR-0004 amendment 2026-12-23).
  const state = await pauseState(deps);
  if (state.kind === "error") return state.response;

  const body = (await githubJson(deps, "https://github.com/login/device/code", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: deps.githubClientId, scope: "read:user" }),
  })) as DeviceCodeResponse | null;
  if (
    !body ||
    !isBoundedPrintable(body.device_code, 512) ||
    !isBoundedPrintable(body.user_code, 64) ||
    // Pinned: a junk/compromised upstream must not send users to a
    // lookalike verification page.
    (body.verification_uri !== "https://github.com/login/device" &&
      body.verification_uri !== "https://github.com/login/device/") ||
    (body.expires_in !== undefined &&
      (!isSafeInt(body.expires_in) || body.expires_in < 60 || body.expires_in > 3600)) ||
    (body.interval !== undefined &&
      (!isSafeInt(body.interval) || body.interval < 1 || body.interval > 60))
  ) {
    return json({ error: "github_unavailable" }, 502);
  }
  return json({
    device_code: body.device_code,
    user_code: body.user_code,
    verification_uri: body.verification_uri,
    expires_in: body.expires_in ?? 900,
    interval: body.interval ?? 5,
  });
}

async function issueSession(
  deps: AuthDeps,
  user: StoredUser,
): Promise<Response> {
  const now = deps.nowSeconds();
  if (
    !isSafeInt(now) ||
    now <= 0 ||
    !isBoundedPrintable(user.id, 128) ||
    !TIERS.has(user.tier)
  ) {
    return json({ error: "auth_unavailable" }, 503);
  }
  const secret = deps.jwtSecret as string;
  const jti = (deps.newJti ?? (() => crypto.randomUUID()))();
  if (!isBoundedPrintable(jti, 128)) {
    return json({ error: "auth_unavailable" }, 503);
  }
  const refreshStore = deps.refreshStore;
  if (refreshStore) {
    const timeoutMs = sessionRpcTimeoutMs(deps);
    if (timeoutMs === null) {
      return json({ error: "auth_unavailable" }, 503);
    }
    try {
      // PASS 359 selective (auth da976c00 body/auth bounded,
      // repo-native): hashJti was awaited while building the
      // boundedSession argument, i.e. outside the race; the
      // digest now runs inside the session RPC bound.
      await boundedSession(
        (async () => refreshStore.record(
          await hashJti(jti),
          user.id,
          now + REFRESH_TTL_SECONDS,
        ))(),
        timeoutMs,
      );
    } catch {
      return json({ error: "auth_unavailable" }, 503);
    }
  }
  let sessionToken: string;
  let refreshToken: string;
  try {
    // PASS 359: signing crypto races the session RPC bound
    // (lower-only; junk config fails closed) instead of
    // awaiting WebCrypto unbounded.
    const signTimeoutMs = sessionRpcTimeoutMs(deps);
    if (signTimeoutMs === null) throw new Error("session_bad_rpc_timeout");
    [sessionToken, refreshToken] = await boundedSession(
      Promise.all([
        signJwt(secret, { sub: user.id, tier: user.tier, typ: "session" }, now, SESSION_TTL_SECONDS),
        signJwt(secret, { sub: user.id, tier: user.tier, typ: "refresh", jti }, now, REFRESH_TTL_SECONDS),
      ]),
      signTimeoutMs,
    );
  } catch {
    return json({ error: "auth_unavailable" }, 503);
  }
  return json({
    session_token: sessionToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: SESSION_TTL_SECONDS,
    user_id: user.id,
    tier: user.tier,
  });
}

export async function handleDevicePoll(
  request: Request,
  deps: AuthDeps,
): Promise<Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  const state = await pauseState(deps);
  if (state.kind === "error") return state.response;
  // Paused: only an existing BYOK-tier account may get a session.
  // Every other outcome answers with the pause, as before.
  const pausedResponse = state.kind === "paused" ? state.response : null;

  let body: unknown;
  try {
    body = await readAuthBody(request);
  } catch {
    if (pausedResponse) return pausedResponse;
    return json({ error: "invalid_request", detail: "body must be JSON" }, 400);
  }
  const deviceCode =
    typeof body === "object" && body !== null && !Array.isArray(body) &&
    Object.keys(body).length === 1
      ? (body as Record<string, unknown>).device_code
      : null;
  if (!isBoundedPrintable(deviceCode, 512)) {
    if (pausedResponse) return pausedResponse;
    return json(
      { error: "invalid_request", detail: "expected {device_code}" },
      400,
    );
  }

  const tokenBody = await githubJson(
    deps,
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: deps.githubClientId,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
    },
  );
  if (!tokenBody) return json({ error: "github_unavailable" }, 502);
  if ("error" in tokenBody) {
    if (tokenBody.error === "authorization_pending") {
      return json({ status: "authorization_pending", interval: 5 }, 202);
    }
    if (tokenBody.error === "slow_down") {
      const interval = isSafeInt(tokenBody.interval)
        ? Math.min(60, Math.max(5, tokenBody.interval))
        : 10;
      return json({ status: "slow_down", interval }, 202);
    }
    // Known terminal device-flow errors only; upstream strings are
    // never echoed back to the client.
    const terminal = new Set([
      "expired_token",
      "access_denied",
      "incorrect_device_code",
      "incorrect_client_credentials",
      "unsupported_grant_type",
      "device_flow_disabled",
    ]);
    if (typeof tokenBody.error === "string" && terminal.has(tokenBody.error)) {
      return json({ error: tokenBody.error }, 400);
    }
    return json({ error: "github_unavailable" }, 502);
  }
  const accessToken = tokenBody.access_token;
  if (!isBoundedPrintable(accessToken, 512)) {
    return json({ error: "github_unavailable" }, 502);
  }

  const githubUser = await githubJson(deps, "https://api.github.com/user", {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${accessToken}`,
      "user-agent": "busker-backend",
    },
  });
  if (
    !githubUser ||
    !isSafeInt(githubUser.id) ||
    githubUser.id <= 0 ||
    typeof githubUser.login !== "string" ||
    githubUser.login.length > 39 ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(githubUser.login) ||
    typeof githubUser.created_at !== "string" ||
    githubUser.created_at.length > 40
  ) {
    return json({ error: "github_unavailable" }, 502);
  }

  const now = deps.nowSeconds();
  if (!isAccountOldEnough(githubUser.created_at, now)) {
    return json(
      {
        error: "account_too_new",
        message: `Busker sign-in needs a GitHub account at least ${MIN_GITHUB_ACCOUNT_AGE_DAYS} days old (abuse gate). BYOK mode needs no account.`,
        min_account_age_days: MIN_GITHUB_ACCOUNT_AGE_DAYS,
      },
      403,
    );
  }

  const timeoutMs = sessionRpcTimeoutMs(deps);
  if (timeoutMs === null) {
    return json({ error: "auth_unavailable" }, 503);
  }
  let existing: StoredUser | null;
  try {
    existing = await boundedSession(
      Promise.resolve(deps.users.findByGithubId(githubUser.id)),
      timeoutMs,
    );
  } catch {
    return json({ error: "auth_unavailable" }, 503);
  }
  if (existing && (!isBoundedPrintable(existing.id, 128) || !TIERS.has(existing.tier))) {
    return json({ error: "auth_unavailable" }, 503);
  }
  if (existing?.tier === "banned") {
    return json({ error: "account_banned" }, 403);
  }
  // Paused: no signup, no upsert, no session for any non-BYOK tier.
  if (pausedResponse && (!existing || !pauseExemptTier(existing.tier))) {
    return pausedResponse;
  }
  if (!existing) {
    let killSwitch: KillSwitchConfig;
    try {
      killSwitch = await boundedSession(
        Promise.resolve(deps.loadKillSwitch()),
        timeoutMs,
      );
    } catch {
      return json({ error: "auth_unavailable" }, 503);
    }
    if (!killSwitch || killSwitch.signupsEnabled !== true) {
      return json(
        {
          error: "signups_disabled",
          message: "New Busker signups are not open yet. BYOK mode needs no account.",
        },
        403,
      );
    }
  }
  let user: StoredUser;
  try {
    user = await boundedSession(
      Promise.resolve(deps.users.upsert({
        id: existing?.id ?? deps.newUserId(),
        githubId: githubUser.id,
        githubLogin: githubUser.login,
        githubCreatedAt: githubUser.created_at,
        nowIso: new Date(now * 1000).toISOString(),
      })),
      timeoutMs,
    );
  } catch {
    return json({ error: "auth_unavailable" }, 503);
  }
  if (user.tier === "banned") {
    return json({ error: "account_banned" }, 403);
  }
  // Re-checked on the stored row: a tier changed between lookup and
  // upsert never slips a non-BYOK session through a pause.
  if (pausedResponse && !pauseExemptTier(user.tier)) return pausedResponse;
  return issueSession(deps, user);
}

export async function handleRefresh(
  request: Request,
  deps: AuthDeps,
): Promise<Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  const state = await pauseState(deps);
  if (state.kind === "error") return state.response;
  // Paused: only a valid BYOK-tier refresh token rotates; anything
  // else answers with the pause, as before.
  const pausedResponse = state.kind === "paused" ? state.response : null;

  let body: unknown;
  try {
    body = await readAuthBody(request);
  } catch {
    if (pausedResponse) return pausedResponse;
    return json({ error: "invalid_request", detail: "body must be JSON" }, 400);
  }
  const refreshToken =
    typeof body === "object" && body !== null && !Array.isArray(body) &&
    Object.keys(body).length === 1
      ? (body as Record<string, unknown>).refresh_token
      : null;
  if (!isBoundedPrintable(refreshToken, MAX_TOKEN_LENGTH)) {
    if (pausedResponse) return pausedResponse;
    return json(
      { error: "invalid_request", detail: "expected {refresh_token}" },
      400,
    );
  }
  // PASS 359: verify crypto bounded; timeout/junk config
  // is an invalid token, fail-closed, never a session.
  const verifyTimeoutMs = sessionRpcTimeoutMs(deps);
  let claims: SessionClaims | null = null;
  if (verifyTimeoutMs !== null) {
    try {
      claims = await boundedSession(
        verifyJwt(
          deps.jwtSecret as string,
          refreshToken,
          deps.nowSeconds(),
          "refresh",
        ),
        verifyTimeoutMs,
      );
    } catch { claims = null; }
  }
  if (pausedResponse && (!claims || !pauseExemptTier(claims.tier))) {
    return pausedResponse;
  }
  if (!claims || claims.tier === "banned") {
    return json({ error: "invalid_refresh_token" }, 401);
  }
  if (deps.refreshStore) {
    if (!claims.jti) {
      return json({ error: "invalid_refresh_token" }, 401);
    }
    const timeoutMs = sessionRpcTimeoutMs(deps);
    if (timeoutMs === null) {
      return json({ error: "auth_unavailable" }, 503);
    }
    let jtiHash: string;
    try {
      jtiHash = await boundedSession(hashJti(claims.jti), timeoutMs);
    } catch {
      return json({ error: "auth_unavailable" }, 503);
    }
    let active = false;
    try {
      active = await boundedSession(
        Promise.resolve(
          deps.refreshStore.isActive(jtiHash, deps.nowSeconds()),
        ),
        timeoutMs,
      );
      if (active) {
        await boundedSession(
          Promise.resolve(deps.refreshStore.revoke(jtiHash)),
          timeoutMs,
        );
      }
    } catch {
      return json({ error: "auth_unavailable" }, 503);
    }
    if (!active) {
      return json({ error: "invalid_refresh_token" }, 401);
    }
  }
  return issueSession(deps, { id: claims.sub, tier: claims.tier });
}

/**
 * Auth middleware for completions/usage. Returns claims, or a Response
 * to send as-is (401 missing/invalid, 403 banned, 503 unconfigured or
 * kill-switch paused). Tier in the JWT is authoritative; any tier the
 * client claims in a body is ignored by callers.
 */
export async function authenticate(
  request: Request,
  deps: AuthDeps,
): Promise<SessionClaims | Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  const state = await pauseState(deps);
  if (state.kind === "error") return state.response;
  // Paused: only a valid BYOK-tier session passes (usage and
  // byok_direct; routes.ts still refuses every pool/provider path
  // while paused). Missing/invalid tokens and every other tier get
  // the pause, exactly as before.
  const pausedResponse = state.kind === "paused" ? state.response : null;
  const header = request.headers.get("authorization") ?? "";
  const match = header.length <= MAX_TOKEN_LENGTH + 16
    ? /^Bearer\s+(\S+)$/i.exec(header)
    : null;
  if (!match) {
    if (pausedResponse) return pausedResponse;
    return json(
      {
        error: "unauthorized",
        message: "Sign in first: busker login (GitHub device flow).",
      },
      401,
    );
  }
  const verifyTimeoutMs = sessionRpcTimeoutMs(deps);
  let claims: SessionClaims | null = null;
  if (verifyTimeoutMs !== null) {
    try {
      claims = await boundedSession(
        verifyJwt(
          deps.jwtSecret as string,
          match[1] as string,
          deps.nowSeconds(),
          "session",
        ),
        verifyTimeoutMs,
      );
    } catch { claims = null; }
  }
  if (pausedResponse && (!claims || !pauseExemptTier(claims.tier))) {
    return pausedResponse;
  }
  if (!claims) {
    return json({ error: "unauthorized", message: "Session expired or invalid; sign in again." }, 401);
  }
  if (claims.tier === "banned") {
    return json({ error: "account_banned" }, 403);
  }
  return claims;
}

/** D1-backed user store over the users table (migration 0001). */
export function createD1UserStore(
  db: D1Database,
  options: { rpcTimeoutMs?: number } = {},
): UserStore {
  const timeoutMs = resolveSessionRpcTimeoutMs(
    (options as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
  );
  return {
    async findByGithubId(githubId) {
      const row = await boundedSession(db
        .prepare("SELECT id, tier FROM users WHERE github_id = ?")
        .bind(githubId)
        .first<{ id: string; tier: string }>(), timeoutMs);
      if (!row) return null;
      if (!isBoundedPrintable(row.id, 128) || !TIERS.has(row.tier)) {
        throw new Error("corrupt user row");
      }
      return { id: row.id, tier: row.tier as Tier };
    },
    async upsert(input) {
      const row = await boundedSession(db
        .prepare(
          `INSERT INTO users (id, github_id, github_login, github_created_at, tier, created_at, last_seen_at)
           VALUES (?, ?, ?, ?, 'free', ?, ?)
           ON CONFLICT(github_id) DO UPDATE SET
             github_login = excluded.github_login,
             github_created_at = excluded.github_created_at,
             last_seen_at = excluded.last_seen_at
           RETURNING id, tier`,
        )
        .bind(
          input.id,
          input.githubId,
          input.githubLogin,
          input.githubCreatedAt,
          input.nowIso,
          input.nowIso,
        )
        .first<{ id: string; tier: string }>(), timeoutMs);
      if (!row) throw new Error("user upsert returned no row");
      if (!isBoundedPrintable(row.id, 128) || !TIERS.has(row.tier)) {
        throw new Error("corrupt user row");
      }
      return { id: row.id, tier: row.tier as Tier };
    },
  };
}

/** D1 refresh revocation store (migration 0007_refresh_tokens.sql). */
export function createD1RefreshStore(
  db: D1Database,
  options: { rpcTimeoutMs?: number } = {},
): RefreshStore {
  const timeoutMs = resolveSessionRpcTimeoutMs(
    (options as { rpcTimeoutMs?: unknown } | null)?.rpcTimeoutMs,
  );
  return {
    async record(jtiHash, userId, expiresAt) {
      await boundedSession(db
        .prepare(
          "INSERT INTO refresh_tokens (jti_hash, user_id, expires_at, revoked_at) VALUES (?, ?, ?, NULL)",
        )
        .bind(jtiHash, userId, expiresAt)
        .run(), timeoutMs);
    },
    async isActive(jtiHash, nowSeconds) {
      const row = await boundedSession(db
        .prepare(
          "SELECT jti_hash FROM refresh_tokens WHERE jti_hash = ? AND revoked_at IS NULL AND expires_at > ?",
        )
        .bind(jtiHash, nowSeconds)
        .first<{ jti_hash: string }>(), timeoutMs);
      return row !== null;
    },
    async revoke(jtiHash) {
      await boundedSession(db
        .prepare(
          "UPDATE refresh_tokens SET revoked_at = ? WHERE jti_hash = ? AND revoked_at IS NULL",
        )
        .bind(Math.floor(Date.now() / 1000), jtiHash)
        .run(), timeoutMs);
    },
  };
}
