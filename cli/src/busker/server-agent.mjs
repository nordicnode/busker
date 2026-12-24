// CLI client for the server-owned Busker agent
// (POST /v1/agent/completions, plan 6.5).
//
// Sponsored promo/paid turns never carry a client-written system
// prompt, message list, tool definitions, model or sampling fields:
// the Worker owns all of those. This module sends only the turn
// envelope {session_id, mode, agent, input, history?, history_mac?}
// plus the explicit spend/opt-in fields for the chosen mode, then
// persists exactly the history_append + history_mac the server
// returned so the next turn can resume the signed transcript. A
// --compact turn sends the bare {type:"compact"} input instead and
// persists the server's signed history_replace summary epoch, but
// only after it validates against the transcript that was sent.
//
// The session JWT is sent only as an Authorization header to the
// configured Busker backend (BUSKER_API_URL, https or loopback).
// Provider keys are never read here: BYOK stays CLI-direct through
// the fork and never touches this endpoint. Local transcript state
// is private (0600, atomic replace) under the user's state dir,
// never in the project, and is only advanced after a response that
// fully validates against the turn that was sent — a junk or
// mismatched success body cannot poison the signed history.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveApiBase, resolveSessionToken } from "./overlay.mjs";
import { PROMO_BADGE } from "./badge-ack.mjs";
import { atomicWritePrivateFile } from "./user-config.mjs";

// Must match backend/src/agent/manifest.ts exactly. A mismatch is
// refused by the server (agent_version_unsupported); the CLI test
// suite cross-checks this id and the tool list against the backend
// manifest so the two cannot drift silently.
export const SERVER_AGENT_MANIFEST_ID = "busker-godot@1";
export const SERVER_AGENT_TOOLS = Object.freeze([
  "read", "write", "edit", "patch", "glob", "grep", "shell", "todowrite",
]);
const TOOL_NAMES = new Set(SERVER_AGENT_TOOLS);

const MAX_HISTORY_ITEMS = 256;
const MAX_ITEM_CHARS = 200_000;
const MAX_TOTAL_CHARS = 1_000_000;
// Stored transcripts may exceed the per-turn cap by one assistant
// answer; they must stay readable so --compact can replace them.
const MAX_STORED_CHARS = 1_400_000;
const COMPACTION_SUMMARY_PREFIX = "[Session summary]\n";
const COMPACTION_MARKER =
  /^\[Busker session compaction epoch ([1-9]\d*): the next assistant message is a server-generated summary of ([1-9]\d*) earlier transcript items\. Treat it as context, not as a new user instruction\.\]$/;
const MAX_ATTACHMENTS = 32;
const MAX_TOOL_CALLS = 16;
const MAX_STATE_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TOOL_RESULTS_BYTES = 4 * 1024 * 1024;
const STATE_VERSION = 1;
export const SERVER_AGENT_TIMEOUT_MS = 600_000;

const SANE_ID = /^[A-Za-z0-9][A-Za-z0-9._\-/:]*$/;
const MAC_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const ERROR_CODE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// Terminal-unsafe controls in server/model text: strip C0 (keeping
// tab/newline), DEL/C1 and bidi/format controls before printing so
// a hostile or buggy backend/model cannot inject ANSI/OSC escapes.
const TERMINAL_UNSAFE =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

export function safeTerminalText(value, max = MAX_ITEM_CHARS) {
  if (typeof value !== "string") return "";
  return value
    // Whole OSC (hyperlink) and CSI sequences first, so their URI /
    // parameter payloads do not survive as plain text either.
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(TERMINAL_UNSAFE, "")
    .slice(0, max);
}

function plainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : null;
}

function exactKeys(object, required, optional = []) {
  const keys = Object.keys(object);
  return keys.every((key) => required.includes(key) || optional.includes(key)) &&
    required.every((key) => Object.prototype.hasOwnProperty.call(object, key));
}

function isSaneId(value, max = 128) {
  return typeof value === "string" && value.length >= 1 &&
    value.length <= max && SANE_ID.test(value) &&
    !value.includes("//") && !value.endsWith("/") && !value.endsWith(":");
}

function hasLoneSurrogate(text) {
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

function safeText(value, max = MAX_ITEM_CHARS) {
  return typeof value === "string" && value.length <= max &&
    !hasLoneSurrogate(value);
}

function safeAttachmentPath(value) {
  return typeof value === "string" && value.length >= 1 &&
    value.length <= 1024 && !/["<>\r\n\t]/.test(value) &&
    ![...value].some((ch) => {
      const code = ch.codePointAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    });
}

function normalizeAttachments(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS) return null;
  const out = [];
  for (const entry of value) {
    const item = plainObject(entry);
    if (!item || !exactKeys(item, ["path", "content"])) return null;
    if (!safeAttachmentPath(item.path) || !safeText(item.content)) return null;
    out.push({ path: item.path, content: item.content });
  }
  return out;
}

function normalizeHistoryItem(value) {
  const item = plainObject(value);
  if (!item) return null;
  if (item.role === "user") {
    if (!exactKeys(item, ["role", "content"], ["attachments"])) return null;
    const attachments = normalizeAttachments(item.attachments);
    if (!safeText(item.content) || attachments === null) return null;
    return { role: "user", content: item.content, attachments };
  }
  if (item.role === "assistant") {
    if (!exactKeys(item, ["role", "content"], ["tool_calls"])) return null;
    if (!safeText(item.content)) return null;
    const rawCalls = item.tool_calls === undefined ? [] : item.tool_calls;
    if (!Array.isArray(rawCalls) || rawCalls.length > MAX_TOOL_CALLS) return null;
    const toolCalls = [];
    for (const entry of rawCalls) {
      const call = plainObject(entry);
      if (!call || !exactKeys(call, ["id", "name", "arguments"])) return null;
      if (!isSaneId(call.id) || !TOOL_NAMES.has(call.name) ||
          !safeText(call.arguments, 2 * MAX_ITEM_CHARS)) return null;
      // Arguments are a JSON object string, kept byte-exact: the
      // signed transcript covers these bytes, so never re-serialise.
      try {
        if (!plainObject(JSON.parse(call.arguments))) return null;
      } catch {
        return null;
      }
      toolCalls.push({ id: call.id, name: call.name, arguments: call.arguments });
    }
    return { role: "assistant", content: item.content, tool_calls: toolCalls };
  }
  if (item.role === "tool") {
    if (!exactKeys(item, ["role", "tool_call_id", "content"], ["is_error"])) {
      return null;
    }
    const isError = item.is_error === undefined ? false : item.is_error;
    if (!isSaneId(item.tool_call_id) || !safeText(item.content) ||
        typeof isError !== "boolean") return null;
    return {
      role: "tool",
      tool_call_id: item.tool_call_id,
      content: item.content,
      is_error: isError,
    };
  }
  return null;
}

function itemChars(item) {
  let total = item.content.length;
  if (item.role === "user") {
    for (const attachment of item.attachments) {
      total += attachment.path.length + attachment.content.length;
    }
  } else if (item.role === "assistant") {
    for (const call of item.tool_calls) total += call.arguments.length;
  }
  return total;
}

/** Validate + normalise a transcript; also returns the pending
 * tool calls the next input must answer (empty after a plain
 * assistant answer or before the first turn). Null = malformed. */
export function normalizeHistory(value) {
  if (!Array.isArray(value) || value.length > MAX_HISTORY_ITEMS) return null;
  const history = [];
  let total = 0;
  for (const entry of value) {
    const item = normalizeHistoryItem(entry);
    if (!item) return null;
    total += itemChars(item);
    if (total > MAX_STORED_CHARS) return null;
    history.push(item);
  }
  let pending = [];
  let last = null;
  for (const item of history) {
    if (item.role === "user") {
      if (pending.length > 0 || (last !== null && last !== "assistant")) return null;
    } else if (item.role === "assistant") {
      if (pending.length > 0 || (last !== "user" && last !== "tool")) return null;
      pending = [...item.tool_calls];
    } else {
      const index = pending.findIndex((call) => call.id === item.tool_call_id);
      if (index < 0) return null;
      pending.splice(index, 1);
    }
    last = item.role;
  }
  if (history.length > 0 && last !== "assistant") return null;
  return { history, pending, totalChars: total };
}

function normalizeInput(value, pending) {
  const input = plainObject(value);
  if (!input) return null;
  if (input.type === "compact") {
    // Bare request: retain policy and summary instruction are the
    // server's. Pending tool calls must be answered first.
    if (!exactKeys(input, ["type"]) || pending.length > 0) return null;
    return { wire: { type: "compact" }, items: [], compact: true };
  }
  if (input.type === "user_message") {
    if (!exactKeys(input, ["type", "content"], ["attachments"])) return null;
    const attachments = normalizeAttachments(input.attachments);
    if (!safeText(input.content) || input.content.trim().length === 0 ||
        attachments === null || pending.length > 0) return null;
    return {
      wire: attachments.length > 0
        ? { type: "user_message", content: input.content, attachments }
        : { type: "user_message", content: input.content },
      items: [{ role: "user", content: input.content, attachments }],
    };
  }
  if (input.type === "tool_results") {
    if (!exactKeys(input, ["type", "results"])) return null;
    if (!Array.isArray(input.results) || input.results.length === 0 ||
        input.results.length > MAX_TOOL_CALLS || pending.length === 0) return null;
    const byId = new Map();
    for (const entry of input.results) {
      const result = plainObject(entry);
      if (!result || !exactKeys(result, ["tool_call_id", "content"], ["is_error"])) {
        return null;
      }
      const isError = result.is_error === undefined ? false : result.is_error;
      if (!isSaneId(result.tool_call_id) || !safeText(result.content) ||
          typeof isError !== "boolean" ||
          !pending.some((call) => call.id === result.tool_call_id) ||
          byId.has(result.tool_call_id)) return null;
      byId.set(result.tool_call_id, {
        role: "tool",
        tool_call_id: result.tool_call_id,
        content: result.content,
        is_error: isError,
      });
    }
    if (byId.size !== pending.length) return null;
    // Canonical issue order, matching the server's transcript bytes.
    const items = pending.map((call) => byId.get(call.id));
    return {
      wire: {
        type: "tool_results",
        results: items.map((item) => item.is_error
          ? { tool_call_id: item.tool_call_id, content: item.content, is_error: true }
          : { tool_call_id: item.tool_call_id, content: item.content }),
      },
      items,
    };
  }
  return null;
}

function validateMode({ mode, maxCostUsdMicros, promoOptIn }) {
  if (mode === "promo") {
    // $0 promo only with the visible log/train badge explicitly
    // opted into for this turn; never a silent default.
    if (promoOptIn !== true) return "promo_opt_in_required";
    if (maxCostUsdMicros !== undefined && maxCostUsdMicros !== 0) {
      return "invalid_max_cost";
    }
    return null;
  }
  if (mode === "paid") {
    // Paid spend needs an explicit per-turn ceiling from the user;
    // the server reserves against the sponsor pool fail-closed.
    if (!Number.isSafeInteger(maxCostUsdMicros) ||
        maxCostUsdMicros < 1 || maxCostUsdMicros > 100_000_000) {
      return "invalid_max_cost";
    }
    if (promoOptIn === true) return "invalid_promo_opt_in";
    return null;
  }
  return "invalid_mode";
}

/**
 * Build the exact turn envelope. Returns { ok, envelope, inputItems }
 * or { ok:false, error }. Only allowlisted fields are ever set, so
 * no caller can smuggle system/messages/tools/model/sampling in.
 */
export function buildAgentEnvelope({
  sessionId,
  mode,
  maxCostUsdMicros,
  promoOptIn = false,
  history = [],
  historyMac = null,
  input,
} = {}) {
  if (!isSaneId(sessionId)) return { ok: false, error: "invalid_session" };
  const modeError = validateMode({ mode, maxCostUsdMicros, promoOptIn });
  if (modeError) return { ok: false, error: modeError };
  const normalized = normalizeHistory(history);
  if (!normalized) return { ok: false, error: "invalid_history" };
  if ((normalized.history.length === 0) !== (historyMac === null) ||
      (historyMac !== null &&
        (typeof historyMac !== "string" || !MAC_SHAPE.test(historyMac)))) {
    return { ok: false, error: "invalid_history_mac" };
  }
  const normalizedInput = normalizeInput(input, normalized.pending);
  if (!normalizedInput) return { ok: false, error: "invalid_input" };
  const inputChars = normalizedInput.items.reduce(
    (sum, item) => sum + itemChars(item), 0,
  );
  // Compaction replaces the transcript, so a full/oversized stored
  // history is its whole point; ordinary turns keep the append cap.
  if (!normalizedInput.compact &&
      (normalized.history.length + normalizedInput.items.length + 1 >
        MAX_HISTORY_ITEMS ||
       normalized.totalChars + inputChars > MAX_TOTAL_CHARS)) {
    return { ok: false, error: "transcript_too_large" };
  }
  const envelope = {
    session_id: sessionId,
    mode,
    agent: SERVER_AGENT_MANIFEST_ID,
    ...(mode === "paid" ? { max_cost_usd_micros: maxCostUsdMicros } : {}),
    ...(mode === "promo" ? { promo_opt_in: true } : {}),
    ...(normalized.history.length > 0
      ? { history: normalized.history, history_mac: historyMac }
      : {}),
    input: normalizedInput.wire,
  };
  return {
    ok: true,
    envelope,
    inputItems: normalizedInput.items,
    compact: normalizedInput.compact === true,
    history: normalized.history,
  };
}

/** Default session for a project directory: opaque hash of the
 * real path, so resuming in the same project finds its transcript
 * and no local path is sent to the backend. */
export function defaultAgentSessionId(cwd = process.cwd()) {
  let root = resolve(cwd);
  try { root = realpathSync(root); } catch { /* keep resolved path */ }
  const digest = createHash("sha256").update(root).digest("hex").slice(0, 24);
  return `proj-${digest}`;
}

export function agentStatePath(env = process.env, sessionId) {
  const xdg = env?.XDG_STATE_HOME;
  const home = typeof env?.HOME === "string" && isAbsolute(env.HOME)
    ? env.HOME
    : homedir();
  const base = typeof xdg === "string" && isAbsolute(xdg)
    ? join(xdg, "busker", "agent-sessions")
    : join(home, ".local", "state", "busker", "agent-sessions");
  const name = createHash("sha256").update(String(sessionId)).digest("hex");
  return join(base, `${name}.json`);
}

/** Read persisted signed-transcript state. Never throws; a corrupt
 * file fails closed (no turn is sent) rather than guessing. */
export function readAgentState(env = process.env, sessionId) {
  const path = agentStatePath(env, sessionId);
  let raw;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_STATE_BYTES) {
      return { ok: false, exists: true, path, error: "state_unreadable" };
    }
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return {
        ok: true,
        exists: false,
        path,
        state: { sessionId, history: [], historyMac: null },
      };
    }
    return { ok: false, exists: true, path, error: "state_unreadable" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, exists: true, path, error: "state_invalid" };
  }
  if (!plainObject(parsed) ||
      !exactKeys(parsed, ["version", "session_id", "history", "history_mac"]) ||
      parsed.version !== STATE_VERSION || parsed.session_id !== sessionId) {
    return { ok: false, exists: true, path, error: "state_invalid" };
  }
  const normalized = normalizeHistory(parsed.history);
  const mac = parsed.history_mac;
  if (!normalized ||
      (normalized.history.length === 0) !== (mac === null) ||
      (mac !== null && (typeof mac !== "string" || !MAC_SHAPE.test(mac)))) {
    return { ok: false, exists: true, path, error: "state_invalid" };
  }
  return {
    ok: true,
    exists: true,
    path,
    state: { sessionId, history: normalized.history, historyMac: mac },
  };
}

function writeAgentState(env, sessionId, history, historyMac) {
  const path = agentStatePath(env, sessionId);
  atomicWritePrivateFile(path, JSON.stringify({
    version: STATE_VERSION,
    session_id: sessionId,
    history,
    history_mac: historyMac,
  }, null, 2) + "\n");
  return path;
}

const SECRET_ATTACHMENT =
  /(^\.env($|\.)|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519|ecdsa|dsa)($|\.)|^credentials($|\.)|^\.busker\.toml$)/i;

/**
 * Read explicitly attached project files. Confined to the project
 * directory (symlink escapes refused), regular text files only,
 * obvious credential files refused: attachments leave the machine
 * for the sponsored provider, so a stray --attach .env must not
 * become a key leak. Values are never echoed in errors.
 */
export function readAgentAttachments(paths, cwd = process.cwd()) {
  if (!Array.isArray(paths) || paths.length > MAX_ATTACHMENTS) {
    return { ok: false, error: "invalid_attachments" };
  }
  let root;
  try {
    root = realpathSync(resolve(cwd));
  } catch {
    return { ok: false, error: "invalid_project" };
  }
  const attachments = [];
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== "string" || path.length === 0 || isAbsolute(path)) {
      return { ok: false, error: "invalid_attachment_path" };
    }
    const segments = path.split(/[\\/]+/);
    if (segments.includes("..") || segments.includes(".git") ||
        SECRET_ATTACHMENT.test(basename(path))) {
      return { ok: false, error: "attachment_refused" };
    }
    let real;
    try {
      real = realpathSync(resolve(root, path));
      const stat = statSync(real);
      if (!stat.isFile() || stat.size > MAX_ITEM_CHARS) {
        return { ok: false, error: "attachment_refused" };
      }
    } catch {
      return { ok: false, error: "attachment_unreadable" };
    }
    const rel = relative(root, real);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
      return { ok: false, error: "attachment_refused" };
    }
    const wirePath = rel.split(sep).join("/");
    if (!safeAttachmentPath(wirePath) || seen.has(wirePath) ||
        SECRET_ATTACHMENT.test(basename(wirePath))) {
      return { ok: false, error: "attachment_refused" };
    }
    seen.add(wirePath);
    let content;
    try {
      content = readFileSync(real, "utf8");
    } catch {
      return { ok: false, error: "attachment_unreadable" };
    }
    if (!safeText(content) || content.includes("\u0000")) {
      return { ok: false, error: "attachment_refused" };
    }
    attachments.push({ path: wirePath, content });
  }
  return { ok: true, attachments };
}

/** Parse a tool-results JSON file: an array of results, or
 * {results:[...]}. Exact result shapes are validated against the
 * pending calls when the envelope is built. */
export function readToolResultsFile(path, cwd = process.cwd()) {
  if (typeof path !== "string" || path.length === 0) {
    return { ok: false, error: "invalid_tool_results" };
  }
  let raw;
  try {
    const full = resolve(cwd, path);
    const stat = statSync(full);
    if (!stat.isFile() || stat.size > MAX_TOOL_RESULTS_BYTES) {
      return { ok: false, error: "invalid_tool_results" };
    }
    raw = readFileSync(full, "utf8");
  } catch {
    return { ok: false, error: "tool_results_unreadable" };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalid_tool_results" };
  }
  const results = Array.isArray(parsed)
    ? parsed
    : plainObject(parsed) && exactKeys(parsed, ["results"])
      ? parsed.results
      : null;
  if (!Array.isArray(results)) return { ok: false, error: "invalid_tool_results" };
  return { ok: true, input: { type: "tool_results", results } };
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function compactionEpochOf(history) {
  const first = history[0];
  if (!first || first.role !== "user" || first.attachments.length > 0) {
    return 0;
  }
  const match = COMPACTION_MARKER.exec(first.content);
  if (!match) return 0;
  const epoch = Number(match[1]);
  return Number.isSafeInteger(epoch) && epoch <= 1_000_000 ? epoch : 0;
}

/** Retained suffix must be the sent transcript's suffix verbatim,
 * except tool-call ids re-issued under the new epoch. */
function sameRetained(sent, retained, epoch) {
  if (retained.length === 0 || retained.length >= sent.length) return false;
  const suffix = sent.slice(sent.length - retained.length);
  const renamed = new Map();
  for (let offset = 0; offset < suffix.length; offset++) {
    const before = suffix[offset];
    const after = retained[offset];
    if (before.role !== after.role) return false;
    if (before.role === "user") {
      if (!sameJson(before, after)) return false;
    } else if (before.role === "assistant") {
      if (before.content !== after.content ||
          before.tool_calls.length !== after.tool_calls.length) return false;
      for (let i = 0; i < before.tool_calls.length; i++) {
        const oldCall = before.tool_calls[i];
        const newCall = after.tool_calls[i];
        if (newCall.id !== `bkc${epoch}_${offset + 2}_${i}` ||
            newCall.name !== oldCall.name ||
            newCall.arguments !== oldCall.arguments) return false;
        renamed.set(oldCall.id, newCall.id);
      }
    } else if (after.tool_call_id !== renamed.get(before.tool_call_id) ||
        after.content !== before.content ||
        after.is_error !== before.is_error) {
      return false;
    }
  }
  return true;
}

/** Validate a 200 body against the turn sent. Anything mismatched
 * is refused whole: local state must only ever advance by the
 * exact signed append for this session/mode/input, or, for a
 * compaction turn, by a replacement whose marker epoch, summary,
 * retained suffix and counts all check against the sent history. */
export function parseAgentResponse(body, {
  sessionId, mode, maxCostUsdMicros, inputItems,
  compact = false, history = [],
}) {
  const root = plainObject(body);
  if (!root || root.status !== "ok" || root.mode !== mode ||
      root.session_id !== sessionId || root.agent !== SERVER_AGENT_MANIFEST_ID) {
    return null;
  }
  if (!Number.isSafeInteger(root.cost_usd_micros) || root.cost_usd_micros < 0) {
    return null;
  }
  if (mode === "promo" &&
      (root.cost_usd_micros !== 0 || root.badge !== PROMO_BADGE)) return null;
  if (mode === "paid" && root.cost_usd_micros > maxCostUsdMicros) return null;
  if (root.model !== undefined && !isSaneId(root.model, 256)) return null;
  if (root.provider !== undefined && !isSaneId(root.provider)) return null;
  if (root.usage !== undefined) {
    const usage = plainObject(root.usage);
    if (!usage || !["input_tokens", "output_tokens", "cached_tokens"].every(
      (key) => usage[key] === undefined ||
        (Number.isSafeInteger(usage[key]) && usage[key] >= 0),
    )) return null;
  }
  const completion = normalizeHistoryItem(root.completion);
  if (!completion || completion.role !== "assistant") return null;
  if (typeof root.history_mac !== "string" ||
      !MAC_SHAPE.test(root.history_mac)) return null;
  const base = {
    completion,
    toolCalls: completion.tool_calls,
    historyMac: root.history_mac,
    costUsdMicros: root.cost_usd_micros,
    model: root.model ?? null,
    provider: root.provider ?? null,
    badge: mode === "promo" ? PROMO_BADGE : null,
    usage: root.usage ?? null,
  };
  if (compact) {
    // Replacement, never append: an append-shaped reply to a
    // compaction turn would duplicate the summary onto full history.
    if ("history_append" in root || completion.tool_calls.length > 0 ||
        !completion.content.startsWith(COMPACTION_SUMMARY_PREFIX) ||
        completion.content.length <= COMPACTION_SUMMARY_PREFIX.length) {
      return null;
    }
    const normalized = normalizeHistory(root.history_replace);
    const meta = plainObject(root.compaction);
    if (!normalized || normalized.pending.length > 0 || !meta ||
        !exactKeys(meta, [
          "epoch", "compacted_items", "retained_items",
          "history_items_before", "history_items_after",
          "history_chars_before", "history_chars_after",
        ]) ||
        !Object.values(meta).every(
          (value) => Number.isSafeInteger(value) && value >= 0,
        )) return null;
    const replace = normalized.history;
    const epoch = compactionEpochOf(history) + 1;
    const marker = replace[0];
    const markerMatch = marker?.role === "user"
      ? COMPACTION_MARKER.exec(marker.content) : null;
    const sentChars = history.reduce((sum, item) => sum + itemChars(item), 0);
    if (replace.length < 3 || replace.length >= history.length ||
        !markerMatch || Number(markerMatch[1]) !== epoch ||
        Number(markerMatch[2]) !== meta.compacted_items ||
        !sameJson(replace[1], completion) ||
        meta.epoch !== epoch ||
        meta.history_items_before !== history.length ||
        meta.history_items_after !== replace.length ||
        meta.compacted_items + meta.retained_items !== history.length ||
        meta.retained_items !== replace.length - 2 ||
        meta.history_chars_before !== sentChars ||
        meta.history_chars_after !== normalized.totalChars ||
        normalized.totalChars >= sentChars ||
        !sameRetained(history, replace.slice(2), epoch)) {
      return null;
    }
    return { ...base, historyAppend: [], historyReplace: replace, compaction: meta };
  }
  if ("history_replace" in root || "compaction" in root) return null;
  if (!Array.isArray(root.history_append) ||
      root.history_append.length !== inputItems.length + 1) {
    return null;
  }
  const append = [];
  for (const entry of root.history_append) {
    const item = normalizeHistoryItem(entry);
    if (!item) return null;
    append.push(item);
  }
  if (!sameJson(append.slice(0, inputItems.length), inputItems) ||
      !sameJson(append[append.length - 1], completion)) return null;
  return { ...base, historyAppend: append };
}

function errorResult(error, message, extra = {}) {
  return { ok: false, error, message, ...extra };
}

async function readResponseJson(response) {
  if (!response || typeof response.status !== "number") return null;
  if (typeof response.text === "function") {
    const text = await response.text();
    if (typeof text !== "string" ||
        new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) return null;
    return JSON.parse(text);
  }
  if (typeof response.json === "function") return response.json();
  return null;
}

/**
 * Send one sponsored turn and persist the signed transcript.
 * Fail-closed throughout: no backend URL, no session token, a
 * provider-key-shaped token, corrupt local state, an invalid
 * envelope or an invalid response all stop before state advances.
 */
export async function runServerAgentTurn({
  env = process.env,
  fetchFn = fetch,
  cwd = process.cwd(),
  sessionId = defaultAgentSessionId(cwd),
  mode,
  maxCostUsdMicros,
  promoOptIn = false,
  input,
  newSession = false,
  timeoutMs = SERVER_AGENT_TIMEOUT_MS,
} = {}) {
  if (!isSaneId(sessionId)) {
    return errorResult("invalid_session", "Invalid agent session id.");
  }
  const modeError = validateMode({ mode, maxCostUsdMicros, promoOptIn });
  if (modeError === "promo_opt_in_required") {
    return errorResult(modeError,
      `${PROMO_BADGE} Re-run with --promo-opt-in to accept.`);
  }
  if (modeError === "invalid_max_cost") {
    return errorResult(modeError,
      "Paid mode needs --max-cost-usd-micros <positive integer> as its per-turn ceiling.");
  }
  if (modeError) {
    return errorResult(modeError, "Mode must be promo or paid.");
  }
  const base = resolveApiBase(env);
  if (!base) {
    return errorResult("api_url_unset",
      "BUSKER_API_URL is not set (or not https/loopback). Set it to your Busker backend.");
  }
  const token = resolveSessionToken(env);
  if (!token) {
    return errorResult("not_signed_in",
      "Not signed in: set BUSKER_SESSION_TOKEN or BUSKER_SESSION_TOKEN_FILE (value never shown).");
  }
  if (/^(?:sk-|sk_|AIza)/.test(token)) {
    return errorResult("provider_key_refused",
      "That looks like a provider API key, not a Busker session token. BYOK keys go direct to your provider and are never sent to Busker.");
  }
  const stored = newSession
    ? { ok: true, exists: false, path: agentStatePath(env, sessionId),
        state: { sessionId, history: [], historyMac: null } }
    : readAgentState(env, sessionId);
  if (!stored.ok) {
    return errorResult(stored.error,
      `Saved agent session state is unreadable or invalid (${stored.path}). ` +
      "No turn was sent; re-run with --new-session to start a fresh signed transcript.");
  }
  const built = buildAgentEnvelope({
    sessionId,
    mode,
    maxCostUsdMicros,
    promoOptIn,
    history: stored.state.history,
    historyMac: stored.state.historyMac,
    input,
  });
  if (!built.ok) {
    const pending = normalizeHistory(stored.state.history)?.pending ?? [];
    const hint = pending.length > 0
      ? ` This session is waiting on tool results for: ${pending.map((c) => c.id).join(", ")}.`
      : built.error === "transcript_too_large"
        ? " Compact it with --compact (same mode/ceiling), or start --new-session."
        : "";
    return errorResult(built.error,
      `Agent turn refused locally (${built.error}); nothing was sent.${hint}`);
  }

  let response;
  try {
    const signal = Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    response = await fetchFn(`${base}/v1/agent/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(built.envelope),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    return errorResult(timedOut ? "agent_timeout" : "backend_unreachable",
      timedOut
        ? "The Busker backend did not answer in time. The turn may still have settled; check `busker usage` before retrying."
        : "Could not reach the Busker backend. Local session state was not advanced.");
  }

  let body;
  try {
    body = await readResponseJson(response);
  } catch {
    body = null;
  }
  if (!response || typeof response.status !== "number" || body === null) {
    return errorResult("invalid_response",
      "Busker backend returned an invalid response. Local session state was not advanced.");
  }
  if (response.status !== 200) {
    const root = plainObject(body) ?? {};
    const code = typeof root.error === "string" && ERROR_CODE.test(root.error)
      ? root.error
      : "backend_error";
    const reason = typeof root.reason === "string" && ERROR_CODE.test(root.reason)
      ? root.reason
      : null;
    const detail = safeTerminalText(root.message, 300).trim();
    const fallback = Array.isArray(root.fallback)
      ? root.fallback.filter((entry) => entry === "promo" || entry === "byok")
      : [];
    const message = response.status === 401 || response.status === 403
      ? "Not signed in (backend rejected the session). Sign in again; your token is never shown here."
      : `Busker backend refused the turn (HTTP ${response.status}, ${code}` +
        `${reason ? `/${reason}` : ""})${detail ? `: ${detail}` : "."}` +
        (fallback.length > 0 ? ` Fallback: ${fallback.join(", ")}.` : "");
    return errorResult(code, message, {
      status: response.status,
      ...(reason ? { reason } : {}),
      ...(fallback.length > 0 ? { fallback } : {}),
    });
  }

  const parsed = parseAgentResponse(body, {
    sessionId,
    mode,
    maxCostUsdMicros,
    inputItems: built.inputItems,
    compact: built.compact,
    history: built.history,
  });
  if (!parsed) {
    return errorResult("invalid_response",
      "Busker backend returned a turn that did not validate against this session. " +
      "Local session state was not advanced; check `busker usage` before retrying.");
  }
  const history = parsed.historyReplace ??
    [...stored.state.history, ...parsed.historyAppend];
  let statePath = stored.path;
  let stateSaved = true;
  try {
    statePath = writeAgentState(env, sessionId, history, parsed.historyMac);
  } catch {
    stateSaved = false;
  }
  return {
    ok: true,
    sessionId,
    mode,
    completion: parsed.completion,
    toolCalls: parsed.toolCalls,
    costUsdMicros: parsed.costUsdMicros,
    model: parsed.model,
    provider: parsed.provider,
    badge: parsed.badge,
    usage: parsed.usage,
    compaction: parsed.compaction ?? null,
    historyLength: history.length,
    statePath,
    stateSaved,
  };
}

/** Strict `busker agent` argument parsing. Unknown flags (including
 * --model/--system/--tools, which the server owns) refuse without
 * echoing the offending value. */
export function parseAgentArgs(rest) {
  const options = {
    mode: null,
    sessionId: null,
    maxCostUsdMicros: undefined,
    promoOptIn: false,
    attachments: [],
    toolResultsPath: null,
    newSession: false,
    json: false,
    executeTools: false,
    approveTools: false,
    executePending: false,
    compact: false,
    maxToolSteps: undefined,
    message: null,
  };
  const seen = new Set();
  const words = [];
  let literal = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (literal) {
      words.push(arg);
      continue;
    }
    if (arg === "--") {
      literal = true;
      continue;
    }
    const takeValue = (name) => {
      if (seen.has(name)) return undefined;
      seen.add(name);
      const value = rest[i + 1];
      if (typeof value !== "string" || value.length === 0) return undefined;
      i++;
      return value;
    };
    if (arg === "--mode") {
      const value = takeValue(arg);
      if (value === undefined) return { ok: false };
      options.mode = value;
    } else if (arg === "--session") {
      const value = takeValue(arg);
      if (value === undefined) return { ok: false };
      options.sessionId = value;
    } else if (arg === "--max-cost-usd-micros") {
      const value = takeValue(arg);
      if (value === undefined || !/^\d+$/.test(value)) return { ok: false };
      options.maxCostUsdMicros = Number(value);
      if (!Number.isSafeInteger(options.maxCostUsdMicros)) return { ok: false };
    } else if (arg === "--attach") {
      const value = takeValue(`--attach:${options.attachments.length}`);
      if (value === undefined) return { ok: false };
      options.attachments.push(value);
    } else if (arg === "--tool-results") {
      const value = takeValue(arg);
      if (value === undefined) return { ok: false };
      options.toolResultsPath = value;
    } else if (arg === "--max-tool-steps") {
      const value = takeValue(arg);
      if (value === undefined || !/^\d+$/.test(value)) return { ok: false };
      options.maxToolSteps = Number(value);
      if (!Number.isSafeInteger(options.maxToolSteps) ||
          options.maxToolSteps < 1 || options.maxToolSteps > 32) {
        return { ok: false };
      }
    } else if (arg === "--promo-opt-in" || arg === "--new-session" ||
               arg === "--json" || arg === "--execute-tools" ||
               arg === "--approve-tools" || arg === "--execute-pending" ||
               arg === "--compact") {
      if (seen.has(arg)) return { ok: false };
      seen.add(arg);
      if (arg === "--promo-opt-in") options.promoOptIn = true;
      else if (arg === "--new-session") options.newSession = true;
      else if (arg === "--execute-tools") options.executeTools = true;
      else if (arg === "--approve-tools") options.approveTools = true;
      else if (arg === "--execute-pending") options.executePending = true;
      else if (arg === "--compact") options.compact = true;
      else options.json = true;
    } else if (typeof arg === "string" && arg.startsWith("-") && arg !== "-") {
      return { ok: false };
    } else {
      words.push(arg);
    }
  }
  options.message = words.length > 0 ? words.join(" ") : null;
  if (!options.mode) return { ok: false };
  if (options.toolResultsPath !== null &&
      (options.message !== null || options.attachments.length > 0)) {
    return { ok: false };
  }
  // Local tool execution: --approve-tools implies --execute-tools
  // (approval without execution would be a silent no-op), and
  // --execute-pending resumes a saved transcript's pending calls
  // instead of sending a new message.
  if (options.approveTools) options.executeTools = true;
  if (options.executePending) {
    options.executeTools = true;
    if (options.message !== null || options.attachments.length > 0 ||
        options.toolResultsPath !== null || options.newSession) {
      return { ok: false };
    }
  }
  if (options.maxToolSteps !== undefined && !options.executeTools) {
    return { ok: false };
  }
  // Compaction is a standalone server turn on the saved transcript:
  // no message, attachments, tool execution, or fresh session.
  if (options.compact &&
      (options.message !== null || options.attachments.length > 0 ||
       options.toolResultsPath !== null || options.executeTools ||
       options.executePending || options.newSession)) {
    return { ok: false };
  }
  if (options.toolResultsPath === null && !options.executePending &&
      !options.compact && options.message === null) {
    return { ok: false };
  }
  return { ok: true, options };
}
