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
// - kill-switch paused stops auth too (hard stop, every tier);
// - signups_enabled=false blocks NEW users, existing users still log in;
// - banned tier never gets a session;
// - missing GITHUB_OAUTH_CLIENT_ID / SESSION_JWT_SECRET fails closed
//   with auth_not_configured, never an invented session;
// - the GitHub access token is used once to read /user and is never
//   stored, returned, or logged. Secrets arrive via env only.
//
// Refresh revocation (migration 0007): refresh JWTs carry a jti;
// only its SHA-256 hash is stored. Rotation revokes the old jti, so
// replaying a rotated/leaked refresh token fails. When no store is
// wired (unit tests) refresh stays stateless — index.ts always
// wires the D1 store, and a store error fails closed.

import type { KillSwitchConfig } from "../kill-switch.ts";

export type Tier = "guest" | "free" | "plus" | "byok" | "banned";

export const SESSION_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MIN_GITHUB_ACCOUNT_AGE_DAYS = 30;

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

/** Verify signature, expiry, and token type. Null on any failure. */
export async function verifyJwt(
  secret: string,
  token: string,
  nowSeconds: number,
  expectedTyp: "session" | "refresh",
): Promise<SessionClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  const signatureBytes = base64UrlDecode(signature);
  const payloadBytes = base64UrlDecode(payload);
  if (!signatureBytes || !payloadBytes) return null;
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
  if (
    typeof c.sub !== "string" ||
    c.sub.length === 0 ||
    typeof c.tier !== "string" ||
    !TIERS.has(c.tier) ||
    c.typ !== expectedTyp ||
    typeof c.iat !== "number" ||
    typeof c.exp !== "number" ||
    c.exp <= nowSeconds ||
    c.iat > nowSeconds + 60
  ) {
    return null;
  }
  return {
    sub: c.sub,
    tier: c.tier as Tier,
    typ: expectedTyp,
    iat: c.iat,
    exp: c.exp,
    ...(typeof c.jti === "string" && c.jti.length > 0 ? { jti: c.jti } : {}),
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
  let response: Response;
  try {
    response = await deps.fetchFn(url, init);
  } catch {
    return null;
  }
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function authConfigError(deps: AuthDeps): Response | null {
  if (!deps.githubClientId || !deps.jwtSecret) {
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

async function killSwitchError(deps: AuthDeps): Promise<Response | null> {
  const killSwitch = await deps.loadKillSwitch();
  if (killSwitch.paused) {
    return json(
      {
        error: "kill_switch_paused",
        message: "Busker is paused by the operator kill-switch. Try again later.",
      },
      503,
    );
  }
  return null;
}

export async function handleDeviceStart(
  _request: Request,
  deps: AuthDeps,
): Promise<Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  const paused = await killSwitchError(deps);
  if (paused) return paused;

  const body = (await githubJson(deps, "https://github.com/login/device/code", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: deps.githubClientId, scope: "read:user" }),
  })) as DeviceCodeResponse | null;
  if (
    !body ||
    typeof body.device_code !== "string" ||
    typeof body.user_code !== "string" ||
    typeof body.verification_uri !== "string"
  ) {
    return json({ error: "github_unavailable" }, 502);
  }
  return json({
    device_code: body.device_code,
    user_code: body.user_code,
    verification_uri: body.verification_uri,
    expires_in: typeof body.expires_in === "number" ? body.expires_in : 900,
    interval: typeof body.interval === "number" ? body.interval : 5,
  });
}

async function issueSession(
  deps: AuthDeps,
  user: StoredUser,
): Promise<Response> {
  const now = deps.nowSeconds();
  const secret = deps.jwtSecret as string;
  const jti = (deps.newJti ?? (() => crypto.randomUUID()))();
  if (deps.refreshStore) {
    try {
      await deps.refreshStore.record(
        await hashJti(jti),
        user.id,
        now + REFRESH_TTL_SECONDS,
      );
    } catch {
      return json({ error: "auth_unavailable" }, 503);
    }
  }
  const [sessionToken, refreshToken] = await Promise.all([
    signJwt(secret, { sub: user.id, tier: user.tier, typ: "session" }, now, SESSION_TTL_SECONDS),
    signJwt(secret, { sub: user.id, tier: user.tier, typ: "refresh", jti }, now, REFRESH_TTL_SECONDS),
  ]);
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
  const paused = await killSwitchError(deps);
  if (paused) return paused;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", detail: "body must be JSON" }, 400);
  }
  const deviceCode =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>).device_code
      : null;
  if (typeof deviceCode !== "string" || deviceCode.length === 0) {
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
  if (typeof tokenBody.error === "string") {
    if (tokenBody.error === "authorization_pending") {
      return json({ status: "authorization_pending", interval: 5 }, 202);
    }
    if (tokenBody.error === "slow_down") {
      const interval =
        typeof tokenBody.interval === "number" ? tokenBody.interval : 10;
      return json({ status: "slow_down", interval }, 202);
    }
    // expired_token, access_denied, incorrect_device_code, ...
    return json({ error: tokenBody.error }, 400);
  }
  const accessToken = tokenBody.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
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
    typeof githubUser.id !== "number" ||
    typeof githubUser.login !== "string" ||
    typeof githubUser.created_at !== "string"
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

  const existing = await deps.users.findByGithubId(githubUser.id);
  if (!existing) {
    const killSwitch = await deps.loadKillSwitch();
    if (!killSwitch.signupsEnabled) {
      return json(
        {
          error: "signups_disabled",
          message: "New Busker signups are not open yet. BYOK mode needs no account.",
        },
        403,
      );
    }
  }
  const user = await deps.users.upsert({
    id: existing?.id ?? deps.newUserId(),
    githubId: githubUser.id,
    githubLogin: githubUser.login,
    githubCreatedAt: githubUser.created_at,
    nowIso: new Date(now * 1000).toISOString(),
  });
  if (user.tier === "banned") {
    return json({ error: "account_banned" }, 403);
  }
  return issueSession(deps, user);
}

export async function handleRefresh(
  request: Request,
  deps: AuthDeps,
): Promise<Response> {
  const configError = authConfigError(deps);
  if (configError) return configError;
  const paused = await killSwitchError(deps);
  if (paused) return paused;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", detail: "body must be JSON" }, 400);
  }
  const refreshToken =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>).refresh_token
      : null;
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    return json(
      { error: "invalid_request", detail: "expected {refresh_token}" },
      400,
    );
  }
  const claims = await verifyJwt(
    deps.jwtSecret as string,
    refreshToken,
    deps.nowSeconds(),
    "refresh",
  );
  if (!claims || claims.tier === "banned") {
    return json({ error: "invalid_refresh_token" }, 401);
  }
  if (deps.refreshStore) {
    if (!claims.jti) {
      return json({ error: "invalid_refresh_token" }, 401);
    }
    const jtiHash = await hashJti(claims.jti);
    let active = false;
    try {
      active = await deps.refreshStore.isActive(jtiHash, deps.nowSeconds());
      if (active) await deps.refreshStore.revoke(jtiHash);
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
  const paused = await killSwitchError(deps);
  if (paused) return paused;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    return json(
      {
        error: "unauthorized",
        message: "Sign in first: busker login (GitHub device flow).",
      },
      401,
    );
  }
  const claims = await verifyJwt(
    deps.jwtSecret as string,
    (match[1] as string).trim(),
    deps.nowSeconds(),
    "session",
  );
  if (!claims) {
    return json({ error: "unauthorized", message: "Session expired or invalid; sign in again." }, 401);
  }
  if (claims.tier === "banned") {
    return json({ error: "account_banned" }, 403);
  }
  return claims;
}

/** D1-backed user store over the users table (migration 0001). */
export function createD1UserStore(db: D1Database): UserStore {
  return {
    async findByGithubId(githubId) {
      const row = await db
        .prepare("SELECT id, tier FROM users WHERE github_id = ?")
        .bind(githubId)
        .first<{ id: string; tier: string }>();
      return row ? { id: row.id, tier: row.tier as Tier } : null;
    },
    async upsert(input) {
      const row = await db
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
        .first<{ id: string; tier: string }>();
      if (!row) throw new Error("user upsert returned no row");
      return { id: row.id, tier: row.tier as Tier };
    },
  };
}

/** D1 refresh revocation store (migration 0007_refresh_tokens.sql). */
export function createD1RefreshStore(db: D1Database): RefreshStore {
  return {
    async record(jtiHash, userId, expiresAt) {
      await db
        .prepare(
          "INSERT INTO refresh_tokens (jti_hash, user_id, expires_at, revoked_at) VALUES (?, ?, ?, NULL)",
        )
        .bind(jtiHash, userId, expiresAt)
        .run();
    },
    async isActive(jtiHash, nowSeconds) {
      const row = await db
        .prepare(
          "SELECT jti_hash FROM refresh_tokens WHERE jti_hash = ? AND revoked_at IS NULL AND expires_at > ?",
        )
        .bind(jtiHash, nowSeconds)
        .first<{ jti_hash: string }>();
      return row !== null;
    },
    async revoke(jtiHash) {
      await db
        .prepare(
          "UPDATE refresh_tokens SET revoked_at = ? WHERE jti_hash = ? AND revoked_at IS NULL",
        )
        .bind(Math.floor(Date.now() / 1000), jtiHash)
        .run();
    },
  };
}
