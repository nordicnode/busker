// Fetch shim for the free model catalog (ADR-0010), installed by
// fork-entry.mjs before upstream loads, so it needs no upstream patch.
//
// It only looks at POST .../chat/completions to openrouter.ai and
// integrate.api.nvidia.com whose `model` is in the free catalog.
// Everything else (paid BYOK models, other providers, MCP, loopback)
// passes straight through, untouched.
//
//   - Stealth model, blocked by the user's settings: refused locally
//     with 403, nothing sent.
//   - Stealth model, first use: one warning (prompts may be logged
//     and used for training), then remembered in the cache dir.
//   - 404/410 (the free model vanished): retry once or twice with the
//     next free model on the same provider, tell the user, remember
//     the swap for this session, and refresh the catalog in the
//     background so the next start offers the current list.
import {
  STEALTH_BLOCKED_MESSAGE,
  STEALTH_WARNING,
  ackStealth,
  findModel,
  freeModelsEnabled,
  isStealth,
  loadCatalogSync,
  markCatalogStale,
  pickFallback,
  providerForHost,
  refreshCatalog,
  stealthAcked,
  stealthBlocked,
} from "./free-models.mjs";
import { readUserConfig } from "./user-config.mjs";

export const MAX_FALLBACKS = 2;
const VANISHED = new Set([404, 410]);

function decodeBody(body) {
  if (typeof body === "string") return { text: body, kind: "string" };
  if (body instanceof Uint8Array) return { text: new TextDecoder().decode(body), kind: "bytes" };
  if (body instanceof ArrayBuffer) return { text: new TextDecoder().decode(new Uint8Array(body)), kind: "bytes" };
  return null;
}

function encodeBody(text, kind) {
  return kind === "string" ? text : new TextEncoder().encode(text);
}

function withoutContentLength(headers) {
  if (!headers) return headers;
  const next = new Headers(headers);
  next.delete("content-length");
  return next;
}

/**
 * Wrap `baseFetch`. Options are injectable for tests:
 * env, write (stderr line writer), loadCatalog, now.
 */
export function wrapFetch(baseFetch, {
  env = process.env,
  write = (line) => process.stderr.write(`${line}\n`),
  loadCatalog = () => loadCatalogSync({ env }).catalog,
  refresh = () => refreshCatalog({ env, fetchFn: baseFetch }),
} = {}) {
  let catalog = null;
  const getCatalog = () => (catalog ??= loadCatalog());
  const swapped = new Map(); // vanished id -> replacement (this process)
  const tried = new Set();
  let refreshing = false;
  let warned = false;

  const blocked = () => {
    try {
      return stealthBlocked(env, readUserConfig(env).config);
    } catch {
      return true; // unreadable settings: cautious reading
    }
  };

  const stealthGate = (model) => {
    if (!isStealth(model)) return null;
    if (blocked()) {
      return new Response(JSON.stringify({ error: { message: STEALTH_BLOCKED_MESSAGE, code: 403 } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    if (!warned && !stealthAcked(env)) {
      write(STEALTH_WARNING);
      ackStealth(env);
    }
    warned = true;
    return null;
  };

  const triggerRefresh = () => {
    markCatalogStale(env);
    if (refreshing) return;
    refreshing = true;
    Promise.resolve()
      .then(refresh)
      .then((result) => {
        if (result?.ok) catalog = null; // pick up the fresh list for later swaps
      })
      .catch(() => {})
      .finally(() => {
        refreshing = false;
      });
  };

  return async function buskerFreeModelFetch(input, init) {
    if (typeof input !== "string" && !(input instanceof URL)) return baseFetch(input, init);
    let url;
    try {
      url = new URL(String(input));
    } catch {
      return baseFetch(input, init);
    }
    const providerId = providerForHost(url.hostname);
    const method = String(init?.method ?? "GET").toUpperCase();
    if (!providerId || method !== "POST" || !url.pathname.endsWith("/chat/completions")) {
      return baseFetch(input, init);
    }
    const decoded = decodeBody(init?.body);
    if (!decoded) return baseFetch(input, init);
    let payload;
    try {
      payload = JSON.parse(decoded.text);
    } catch {
      return baseFetch(input, init);
    }
    if (!payload || typeof payload.model !== "string") return baseFetch(input, init);
    const current = getCatalog();
    if (!findModel(current, providerId, payload.model)) return baseFetch(input, init);

    let modelId = swapped.get(payload.model) ?? payload.model;
    for (let attempt = 0; ; attempt++) {
      const model = findModel(current, providerId, modelId);
      const refused = model ? stealthGate(model) : null;
      if (refused) return refused;
      const body = modelId === payload.model ? init.body : encodeBody(JSON.stringify({ ...payload, model: modelId }), decoded.kind);
      const response = await baseFetch(input, {
        ...init,
        body,
        headers: body === init.body ? init.headers : withoutContentLength(init.headers),
      });
      if (!VANISHED.has(response.status)) return response;
      tried.add(modelId);
      triggerRefresh();
      const next = pickFallback(current, providerId, modelId, {
        blockStealth: blocked(),
        exclude: [...tried],
      });
      if (!next || attempt >= MAX_FALLBACKS) {
        write(
          `busker: ${modelId} is no longer available as a free model (HTTP ${response.status}). ` +
            "Refreshing the free model list; pick another model with /models.",
        );
        return response;
      }
      try {
        await response.body?.cancel();
      } catch {
        /* already consumed */
      }
      write(
        `busker: ${modelId} is no longer available as a free model (HTTP ${response.status}); ` +
          `switched to ${next}. Refreshing the free model list.`,
      );
      swapped.set(payload.model, next);
      modelId = next;
    }
  };
}

/** Install on globalThis (fork-entry.mjs). Idempotent; never throws. */
export function installFreeModelFetch({ env = process.env } = {}) {
  try {
    if (!freeModelsEnabled(env)) return false;
    const base = globalThis.fetch;
    if (typeof base !== "function" || base.buskerFreeModels) return false;
    const wrapped = wrapFetch(base.bind(globalThis), { env });
    Object.defineProperty(wrapped, "buskerFreeModels", { value: true });
    // Keep Bun/undici static helpers (e.g. fetch.preconnect) working.
    for (const key of Object.keys(base)) {
      if (!(key in wrapped)) wrapped[key] = base[key];
    }
    globalThis.fetch = wrapped;
    return true;
  } catch {
    return false;
  }
}
