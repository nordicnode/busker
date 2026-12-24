// Legal env/config/ad gates (selective repo-native landing).
//
// Source: nordicnode008@gmail.com reports only — env scrub 7,391 B
// sha256 8359ad0b… ok31, config 9,854 B sha256 fa0fb834… ok6, ad
// 6,626 B sha256 000754ce… ok7. Exact pastes were not received
// HAL-side, so this is a selective port of the intent, not verbatim
// (precedent PR #34/#37/#53/#69/#70). Policy code, not legal
// clearance; no licence assumed/granted, ship NO-GO unchanged, ad
// serving stays disabled and destinations/approver remain Mikey's.
//
// Three fail-closed gates, wired into fork.mjs and overlay.mjs:
//   1. env scrub — the fork child (and every tool it spawns) used to
//      inherit the whole environment except OPENCODE_API_KEY,
//      including BUSKER_SESSION_TOKEN and unrelated cloud/VCS
//      credentials. Secret-named or credential-shaped values are now
//      removed, except the BYOK allowlist (direct user keys the fork
//      needs) and names the user explicitly allows.
//   2. config — BUSKER_* switches parse strictly: a junk
//      BUSKER_KILL_SWITCH value used to read as "not killed"
//      (fail-open); present-but-unparseable now pauses. The backend
//      URL rejects userinfo/query/fragment. Fork config content is
//      checked for literal secrets (env references only).
//   3. ad creative/query — destinations must be real https DNS
//      hosts: no userinfo, reserved/placeholder hosts, IP literals,
//      non-443 ports, identity/secret query params, or
//      error:/warning:/system: mimicry / bidi-control text. The ad
//      request query carries only plan/counters plus coarse context
//      tags re-validated through context-tags.mjs.
import { contextTagList } from "./context-tags.mjs";
import { DENIED_HOSTS, egressDecision } from "./egress.mjs";

// Zen/router bugfix (nordicnode008@gmail.com, 2026-12-23, selective
// repo-native): the egress deny list stopped direct Zen calls, but
// three side doors bypassed it — fork config could point a known
// BYOK provider (e.g. openrouter) at a Zen/attacker baseURL and
// leak the user's key there, BUSKER_API_URL accepted upstream and
// private/metadata IPs, and an ad destination could be an upstream
// host. All three now share the egress deny list.
function isDeniedHost(host) {
  const h = String(host).toLowerCase().replace(/\.+$/, "");
  return DENIED_HOSTS.some((entry) => h === entry || h.endsWith(`.${entry}`));
}

function urlHost(value) {
  try {
    return new URL(value).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return null;
  }
}

// BYOK direct user keys the fork legitimately needs in its env.
// Everything else secret-shaped is scrubbed unless explicitly
// allowed by name (BUSKER_ALLOW_ENV, or BUSKER_ALLOW_OPENCODE_KEY=1
// for the upstream key, handled in fork.mjs).
export const BYOK_ENV_VARS = Object.freeze([
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_API_KEY",
  // Google key aliases users actually have set (AI Studio exports
  // GEMINI_API_KEY; the AI SDK reads GOOGLE_GENERATIVE_AI_API_KEY).
  // Same direct user key, mapped to GOOGLE_API_KEY in forkEnv.
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENROUTER_API_KEY",
  // NVIDIA NIM (build.nvidia.com) key for the nvidia-free provider
  // (ADR-0010): direct user key, device -> integrate.api.nvidia.com.
  "NVIDIA_API_KEY",
]);

// Names that look secret-adjacent but carry no credential: agent
// socket paths and the working-directory vars tools rely on.
const SAFE_ENV_NAMES = new Set([
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "GPG_AGENT_INFO",
  "PWD",
  "OLDPWD",
]);

const SECRET_SEGMENTS = new Set([
  "KEY", "TOKEN", "SECRET", "PASSWORD", "PASSWD", "CREDENTIAL",
  "CREDENTIALS", "AUTH", "PRIVATE", "SESSION", "COOKIE", "DSN",
]);

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Execution-hijack variables: not secret-named, so they passed the
// scrub, but each makes a child process run attacker-chosen code
// or config (core bugfix nordicnode008, 2026-12-23: env
// GIT_CONFIG). Removed unless the user explicitly allows the name.
const DANGEROUS_ENV_PREFIXES = ["GIT_CONFIG", "LD_", "DYLD_"];
const DANGEROUS_ENV_NAMES = new Set([
  "GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS",
  "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER",
  "NODE_OPTIONS", "BUN_OPTIONS", "DENO_DIR",
  "PYTHONSTARTUP", "PYTHONPATH", "PERL5OPT", "PERL5LIB", "RUBYOPT",
  "BASH_ENV", "ENV", "ZDOTDIR", "PROMPT_COMMAND",
  "OPENSSL_CONF", "CURL_HOME", "WGETRC",
]);

export function isDangerousEnvName(name) {
  if (typeof name !== "string") return true;
  const upper = name.toUpperCase();
  return (
    DANGEROUS_ENV_NAMES.has(upper) ||
    DANGEROUS_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))
  );
}

// Credential-shaped values, whatever the variable is called.
const CREDENTIAL_VALUE =
  /(?:\bsk-[A-Za-z0-9_-]{8,}|\bgh[pousr]_[A-Za-z0-9]{8,}|\bgithub_pat_[A-Za-z0-9_]{8,}|\bAKIA[0-9A-Z]{12,}|\bxox[baprs]-[A-Za-z0-9-]{8,}|\bAIza[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})/;
const URL_WITH_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s:]+:[^/@\s]+@/i;

export function isSecretEnvName(name) {
  if (typeof name !== "string" || !ENV_NAME.test(name)) return true;
  if (SAFE_ENV_NAMES.has(name)) return false;
  // *_PUBLIC_KEY carries no credential, but only when PUBLIC/KEY
  // are the trailing segments and nothing secret-shaped precedes
  // them (MY_PRIVATE_PUBLIC_KEY is not a public key).
  const segments = name.toUpperCase().split("_");
  if (
    segments.length >= 2 &&
    segments[segments.length - 2] === "PUBLIC" &&
    segments[segments.length - 1] === "KEY" &&
    !segments.slice(0, -2).some((segment) => SECRET_SEGMENTS.has(segment))
  ) {
    return false;
  }
  return name
    .toUpperCase()
    .split("_")
    .some((segment) => SECRET_SEGMENTS.has(segment));
}

function looksLikeCredential(value) {
  return CREDENTIAL_VALUE.test(value) || URL_WITH_PASSWORD.test(value.trim());
}

// Explicit allowlist from BUSKER_ALLOW_ENV: comma/space separated
// env names, capped, junk entries dropped. Names only — this can
// never smuggle a value.
export function parseAllowEnv(value) {
  if (typeof value !== "string") return [];
  const names = [];
  for (const entry of value.split(/[\s,]+/)) {
    if (entry && ENV_NAME.test(entry) && !names.includes(entry)) names.push(entry);
    if (names.length >= 32) break;
  }
  return names;
}

// Scrub an environment for a child process. Returns a fresh object
// plus the sorted names removed (names only, never values). The
// caller's env is not mutated; throwing getters and non-string
// values fail closed (dropped). Allowlisted names pass even when
// secret-named — that is the explicit user decision.
export function scrubEnv(env, { allow = [] } = {}) {
  const allowed = new Set([...BYOK_ENV_VARS]);
  if (allow && typeof allow[Symbol.iterator] === "function") {
    for (const name of allow) {
      if (typeof name === "string" && ENV_NAME.test(name)) allowed.add(name);
    }
  }
  const out = {};
  const removed = [];
  if (!env || typeof env !== "object") return { env: out, removed };
  let keys;
  try {
    keys = Object.keys(env);
  } catch {
    return { env: out, removed };
  }
  for (const name of keys) {
    if (!ENV_NAME.test(name)) {
      removed.push(name);
      continue;
    }
    let value;
    try {
      value = env[name];
    } catch {
      removed.push(name);
      continue;
    }
    if (typeof value !== "string") {
      removed.push(name);
      continue;
    }
    if (
      !allowed.has(name) &&
      (isSecretEnvName(name) || isDangerousEnvName(name) || looksLikeCredential(value))
    ) {
      removed.push(name);
      continue;
    }
    out[name] = value;
  }
  removed.sort();
  return { env: out, removed };
}

// --- config -------------------------------------------------------

const TRUE_TOKENS = new Set(["1", "true", "yes", "on"]);
const FALSE_TOKENS = new Set(["0", "false", "no", "off"]);

// Strict boolean: explicit tokens only. Unset/empty is the default;
// present junk (or a throwing getter) is the junk value, chosen
// fail-closed per switch by the caller.
function strictBoolean(raw, { defaultValue, junkValue }) {
  if (raw === undefined || raw === null) return { value: defaultValue, junk: false };
  if (typeof raw !== "string") return { value: junkValue, junk: true };
  const token = raw.trim().toLowerCase();
  if (token === "") return { value: defaultValue, junk: false };
  if (TRUE_TOKENS.has(token)) return { value: true, junk: false };
  if (FALSE_TOKENS.has(token)) return { value: false, junk: false };
  return { value: junkValue, junk: true };
}

function readEnv(env, name) {
  try {
    return { raw: env?.[name], threw: false };
  } catch {
    return { raw: undefined, threw: true };
  }
}

// Backend base URL: https only, except loopback http for local/mock
// backends. No userinfo (credentials never ride in a URL), no
// query/fragment. Null when unset/invalid: fail closed, never guess
// a destination.
export function validateApiBase(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (!url.hostname) return null;
  // Zen/router bugfix: never the upstream host, a private/metadata
  // IP, or a non-443 port — the session token rides to this base,
  // so it must pass the same egress policy as any explicit host.
  if (!loopback && !egressDecision(url.href, { explicit: true }).allow) return null;
  return url.origin + url.pathname.replace(/\/$/, "");
}

// Resolve the BUSKER_* switches in one strict pass. Junk never
// enables ads and never un-kills: houseAdsEnabled junk -> false,
// killSwitch junk -> true (paused). Issues are codes only, safe to
// print; values are never echoed.
export function resolveBuskerConfig(env = {}) {
  const issues = [];
  const ads = readEnv(env, "BUSKER_HOUSE_ADS_ENABLED");
  const kill = readEnv(env, "BUSKER_KILL_SWITCH");
  const adsParsed = strictBoolean(ads.threw ? "junk" : ads.raw, {
    defaultValue: false,
    junkValue: false,
  });
  const killParsed = strictBoolean(kill.threw ? "junk" : kill.raw, {
    defaultValue: false,
    junkValue: true,
  });
  if (adsParsed.junk) issues.push("house_ads_flag_junk");
  if (killParsed.junk) issues.push("kill_switch_flag_junk");

  const api = readEnv(env, "BUSKER_API_URL");
  const apiBase = api.threw ? null : validateApiBase(api.raw);
  if (!api.threw && typeof api.raw === "string" && api.raw.trim() && !apiBase) {
    issues.push("api_url_invalid");
  }

  const heartbeat = readEnv(env, "BUSKER_HEARTBEAT_MS");
  let heartbeatMs = 15000;
  if (!heartbeat.threw && heartbeat.raw !== undefined && heartbeat.raw !== "") {
    const n = Number(heartbeat.raw);
    if (Number.isInteger(n) && n >= 0 && n <= 60000) heartbeatMs = n;
    else issues.push("heartbeat_invalid");
  }

  const allowOpenCode = readEnv(env, "BUSKER_ALLOW_OPENCODE_KEY");
  const disableByok = readEnv(env, "BUSKER_DISABLE_BYOK_CONFIG");
  const allowEnv = readEnv(env, "BUSKER_ALLOW_ENV");
  return {
    houseAdsEnabled: adsParsed.value,
    killSwitch: killParsed.value,
    apiBase,
    heartbeatMs,
    // Exact "1" only, preserving the existing fork.mjs contract.
    allowOpenCodeKey: !allowOpenCode.threw && allowOpenCode.raw === "1",
    disableByokConfig:
      !disableByok.threw &&
      ["1", "true"].includes(String(disableByok.raw ?? "").trim().toLowerCase()),
    allowEnv: allowEnv.threw ? [] : parseAllowEnv(allowEnv.raw),
    issues,
  };
}

const ENV_REFERENCE = /^\{env:([A-Z_][A-Z0-9_]*)\}$/;
// Known BYOK providers are pinned to their real API host: a config
// that repoints one (baseURL/url) elsewhere would send the user's
// key to that host (zen/router bugfix, nordicnode008@gmail.com).
const PROVIDER_HOSTS = Object.freeze({
  anthropic: "api.anthropic.com",
  deepseek: "api.deepseek.com",
  openai: "api.openai.com",
  google: "generativelanguage.googleapis.com",
  openrouter: "openrouter.ai",
  // Free model catalog providers (ADR-0010): same keys, same hosts.
  "openrouter-free": "openrouter.ai",
  nvidia: "integrate.api.nvidia.com",
  "nvidia-free": "integrate.api.nvidia.com",
});
const SECRET_CONFIG_KEYS = new Set([
  "apikey", "api_key", "token", "secret", "password", "passwd",
  "credential", "credentials", "authorization",
]);

// Fork config content gate: provider keys by env reference only,
// never literal values; no remote tunnel or sharing/telemetry
// enablement smuggled through config. Bounded walk, reasons are
// codes only. Used to self-check Busker's injected config and to
// refuse credential-bearing user config in forkEnv's scrub.
export function validateForkConfigContent(content) {
  const reasons = [];
  const add = (code) => {
    if (!reasons.includes(code)) reasons.push(code);
  };
  if (typeof content !== "string" || !content.trim()) {
    return { ok: false, reasons: ["empty"] };
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { ok: false, reasons: ["invalid_json"] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reasons: ["not_object"] };
  }
  let nodes = 0;
  const walk = (value, depth) => {
    // Node budget: 2048 (was 512) so the injected free model
    // catalog (ADR-0010, capped at 30 models per provider, ~9 nodes
    // each) fits beside the BYOK providers. Still a hard bound on a
    // pathological config walk.
    if (depth > 8 || nodes > 2048) {
      add("too_deep");
      return;
    }
    nodes += 1;
    if (typeof value === "string") {
      if (looksLikeCredential(value)) add("literal_secret");
      // Any URL in config (provider baseURL, MCP url, ...) pointing
      // at a hard-denied upstream/telemetry host is Zen by the back
      // door, whatever key it is nested under.
      const host = urlHost(value.trim());
      if (host && isDeniedHost(host)) add("denied_upstream_url");
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase();
      if (
        SECRET_CONFIG_KEYS.has(lower) &&
        typeof child === "string" &&
        child.trim() &&
        !ENV_REFERENCE.test(child.trim())
      ) {
        add("literal_secret");
      }
      // An env reference is not automatically safe: referencing the
      // upstream Zen key or any BUSKER_* secret as a provider key
      // hands that credential to whatever baseURL the config names.
      // A user's own custom-provider key reference stays allowed.
      if (SECRET_CONFIG_KEYS.has(lower) && typeof child === "string") {
        const ref = ENV_REFERENCE.exec(child.trim())?.[1];
        if (ref === "OPENCODE_API_KEY" || ref?.startsWith("BUSKER_")) {
          add("upstream_or_busker_key_ref");
        }
      }
      // Provider table: the upstream `opencode` (Zen) provider is
      // never offered, and a known BYOK provider may not be
      // repointed away from its real API host.
      if (lower === "provider" && child && typeof child === "object") {
        for (const [id, cfg] of Object.entries(child)) {
          const pid = id.toLowerCase();
          if (pid === "opencode") add("upstream_provider");
          const pinned = PROVIDER_HOSTS[pid];
          if (pinned && cfg && typeof cfg === "object") {
            const options =
              cfg.options && typeof cfg.options === "object" ? cfg.options : {};
            for (const field of ["baseURL", "baseUrl", "url", "apiUrl"]) {
              for (const holder of [cfg, options]) {
                const raw = holder[field];
                if (typeof raw === "string" && raw.trim()) {
                  if (urlHost(raw.trim()) !== pinned) {
                    add("provider_base_url_mismatch");
                  }
                }
              }
            }
          }
        }
      }
      if (lower === "remote" && child === true) add("remote_enabled");
      // Code-execution config Busker's injected config never
      // carries: plugins and MCP shell commands.
      if (lower === "plugin" && Array.isArray(child) && child.length > 0) {
        add("plugin_enabled");
      }
      if (lower === "command" && (Array.isArray(child) || typeof child === "string")) {
        add("command_config");
      }
      // Destructive action bound to a bare key (no modifier) is
      // one stray keystroke from deleting a session/exiting
      // (core bugfix nordicnode008, 2026-12-23: config
      // destructive keybind).
      if (lower === "keybinds" && child && typeof child === "object") {
        for (const [action, binding] of Object.entries(child)) {
          if (
            /(delete|exit|quit|kill|abort|clear|remove)/i.test(action) &&
            typeof binding === "string" &&
            binding.trim() &&
            !/(ctrl|alt|meta|super|cmd|shift|leader)\+/i.test(binding)
          ) {
            add("destructive_keybind");
          }
        }
      }
      if (
        ["share", "telemetry", "analytics"].includes(lower) &&
        child === true
      ) {
        add("sharing_enabled");
      }
      walk(child, depth + 1);
    }
  };
  walk(parsed, 0);
  return { ok: reasons.length === 0, reasons };
}

// --- ad creative / query ------------------------------------------

const RESERVED_HOST_SUFFIXES = [
  ".example", ".test", ".invalid", ".localhost", ".local", ".internal",
];
const RESERVED_HOSTS = new Set([
  "example", "example.com", "example.net", "example.org",
  "localhost",
]);
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IDENTITY_QUERY_PARAM =
  /(?:^|_)(?:email|user|userid|user_id|session|token|key|secret|password|auth|identity|device|install|account)(?:$|_)/i;

// A sponsor destination is a real https DNS host or nothing: no
// userinfo, placeholder/reserved hosts, IP literals, odd ports,
// fragments, or identity/secret query params. Returns the
// normalized destination plus its display domain, or null.
export function validateAdDestination(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (/[\s\\\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/.test(raw)) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.hash) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || RESERVED_HOSTS.has(host)) return null;
  // A house/sponsor slot must never send users to upstream Zen,
  // telemetry, or any other hard-denied egress host.
  if (isDeniedHost(host)) return null;
  if (RESERVED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;
  if (RESERVED_HOSTS.has(host.split(".").slice(-2).join("."))) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => DNS_LABEL.test(label))) return null;
  // IP literals (v4 labels are all numeric; v6 contains ':') and
  // numeric TLDs are not sponsor domains.
  if (/^[0-9]+$/.test(labels[labels.length - 1])) return null;
  for (const name of url.searchParams.keys()) {
    if (IDENTITY_QUERY_PARAM.test(name)) return null;
  }
  return { destinationUrl: url.href, displayDomain: host };
}

// Full bidi/format parity set (Space135): C0/C1/DEL, soft hyphen,
// Arabic letter mark, zero-width space, directional marks,
// embeddings/overrides, word joiner, isolates, BOM. ZWJ/ZWNJ,
// RTL and combining text are legitimate and preserved.
const BIDI_AND_INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
const MIMICRY_PREFIX =
  /^(?:error|warning|system|notice|alert|sponsored|ad)\s*[:\-]/i;

function cleanAdText(value, max) {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(BIDI_AND_INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
  if (!cleaned || MIMICRY_PREFIX.test(cleaned)) return "";
  // A headline carrying its own URL can spoof the display domain.
  if (/:\/\/|\bwww\./i.test(cleaned)) return "";
  return cleaned;
}

// Renderable house creative or null. Fields are snapshotted once;
// throwing getters fail closed. Extra fields are ignored, never
// echoed.
export function validateAdCreative(ad) {
  if (!ad || typeof ad !== "object" || Array.isArray(ad)) return null;
  let type, headline, advertiser, destinationUrl;
  try {
    type = ad.type;
    headline = ad.headline;
    advertiser = ad.advertiser;
    destinationUrl = ad.destinationUrl;
  } catch {
    return null;
  }
  if (type !== "house") return null;
  const cleanHeadline = cleanAdText(headline, 80);
  const cleanAdvertiser = cleanAdText(advertiser, 40);
  if (!cleanHeadline || !cleanAdvertiser) return null;
  const dest = validateAdDestination(destinationUrl);
  if (!dest) return null;
  return {
    headline: cleanHeadline,
    advertiser: cleanAdvertiser,
    destinationUrl: dest.destinationUrl,
    displayDomain: dest.displayDomain,
  };
}

// Ad request query: plan/counters plus coarse tags only. Tags are
// re-validated through the closed context-tag vocabularies, so a
// hand-built object cannot smuggle prompt/path/identity values.
// Null on junk tier/counters (caller serves nothing).
export function buildAdRequestQuery({
  tier,
  turnCount = 0,
  viewableToday = 0,
  tags,
} = {}) {
  if (typeof tier !== "string") return null;
  const plan = tier.trim().toLowerCase();
  if (plan !== "free" && plan !== "guest") return null;
  if (!Number.isInteger(turnCount) || turnCount < 0) return null;
  if (!Number.isInteger(viewableToday) || viewableToday < 0) return null;
  const q = new URLSearchParams({
    plan,
    turn_count: String(turnCount),
    viewable_today_house_total: String(viewableToday),
  });
  const tagList = contextTagList(tags ?? {});
  if (tagList.length) q.set("tags", tagList.join(","));
  return q;
}
