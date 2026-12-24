// Server-owned agent turn envelope for the sponsor-funded routes
// (promo and paid) of POST /v1/agent/completions.
//
// The client no longer writes the prompt. It sends one constrained
// turn: a user message (optionally with file attachments) or the
// results of tool calls the server issued, plus the prior transcript
// exactly as the server returned it and the server's HMAC over that
// transcript. The Worker prepends its own system prompt and tool set
// (manifest.ts), picks the model, validates the model's tool calls
// against the manifest, and signs the new transcript.
//
// Why a signed transcript rather than server-side history: plan 7.3
// keeps prompts/completions off Busker's servers (pass-through, no
// storage), and the session tracker is per-isolate memory. An HMAC
// over the canonical transcript, bound to the authenticated subject,
// the session id and the manifest version, gives the same guarantee
// for forgery without storing content: the client can replay or
// branch from a transcript the server produced, but cannot forge an
// assistant turn, inject history, edit an earlier turn, invent a
// tool call, or answer a tool call id the server never issued.
//
// Kept free of Cloudflare imports so it unit-tests under Node.

import {
  hasLoneSurrogate,
  hasUnsafeControls,
  isSaneProviderId,
  type ProviderMessage,
  type ProviderResult,
  type ProviderToolCall,
} from "../provider.ts";
import {
  AGENT_MANIFEST_ID,
  AGENT_SYSTEM_PROMPT,
  isManifestTool,
  validateToolCall,
} from "./manifest.ts";

export interface Attachment {
  path: string;
  content: string;
}
export interface ToolCallItem {
  id: string;
  name: string;
  /** JSON object string, kept byte-exact as first issued. */
  arguments: string;
}
export interface UserItem {
  role: "user";
  content: string;
  attachments: Attachment[];
}
export interface AssistantItem {
  role: "assistant";
  content: string;
  tool_calls: ToolCallItem[];
}
export interface ToolItem {
  role: "tool";
  tool_call_id: string;
  content: string;
  is_error: boolean;
}
export type HistoryItem = UserItem | AssistantItem | ToolItem;

export interface AgentEnvelope {
  sessionId: string;
  /** byok only when parsed with allowByok, for a $0 byok_direct
   * answer that never reaches a provider. */
  mode: "promo" | "paid" | "byok";
  tier: "free" | "guest";
  route: string;
  maxCostUsdMicros: number;
  promoOptIn: boolean;
  history: HistoryItem[];
  historyMac: string | null;
  /** The new turn, already normalised into transcript items. */
  input: HistoryItem[];
  /** BYOK only: the user's own provider model to confirm direct
   * routing for. Always null on the sponsored modes. */
  byokModel: string | null;
}

export interface EnvelopeRejection {
  reason: string;
  message: string;
}

export type EnvelopeParse =
  | { ok: true; envelope: AgentEnvelope }
  | { ok: false; rejection: EnvelopeRejection };

export const MAX_TRANSCRIPT_ITEMS = 256;
const MAX_ITEM_CHARS = 200_000;
const MAX_TOTAL_CHARS = 1_000_000;
const MAX_ATTACHMENTS = 32;
const MAX_TOOL_CALLS = 16;

const ALLOWED_FIELDS = new Set([
  "session_id", "mode", "agent", "tier", "route",
  "max_cost_usd_micros", "promo_opt_in", "history", "history_mac", "input",
]);
// Fields a generic chat / OpenAI-style client sends, each refused
// with its own reason so a mis-wired client learns why.
const SYSTEM_FIELDS = new Set([
  "system", "system_prompt", "instructions", "preamble",
]);
const TOOL_FIELDS = new Set([
  "tools", "tool_choice", "functions", "function_call",
  "parallel_tool_calls", "tool_config",
]);
const MODEL_FIELDS = new Set(["model", "models", "provider", "fallback_models"]);
const SAMPLING_FIELDS = new Set([
  "temperature", "top_p", "top_k", "min_p", "max_tokens",
  "max_completion_tokens", "max_output_tokens", "stop", "seed",
  "frequency_penalty", "presence_penalty", "repetition_penalty", "n",
  "logit_bias", "logprobs", "top_logprobs", "response_format", "stream",
  "stream_options", "reasoning", "reasoning_effort",
]);
const CHAT_FIELDS = new Set(["messages", "contents", "prompt"]);

export const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  client_system_prompt:
    "The system prompt is owned by the Busker server on sponsored routes; a request may not set or override it.",
  client_tools:
    `The tool set is fixed by the Busker server (manifest ${AGENT_MANIFEST_ID}); a request may not define tools.`,
  client_model:
    "The model is chosen by the Busker server on sponsored routes; a request may not name one.",
  client_sampling:
    "Sampling and length parameters are set by the Busker server; a request may not send them.",
  client_messages:
    "This endpoint is not a chat API: send a Busker turn envelope {session_id, mode, agent, input, history, history_mac}, not a message list.",
  unknown_field: "The request carries a field the Busker turn envelope does not have.",
  agent_version_unsupported:
    `This Busker build's agent manifest is not served here; update Busker (server manifest ${AGENT_MANIFEST_ID}).`,
  invalid_envelope: "The Busker turn envelope is malformed.",
  transcript_too_large:
    "The session transcript is over the size limit; start a new session.",
  history_unverified:
    "The transcript is not one this server issued for this account and session (missing or invalid history_mac).",
  turn_out_of_order:
    "This turn does not follow the transcript (pending tool calls must be answered before a new user message).",
  tool_call_unknown:
    "A tool result answers a tool call id this server never issued in the last turn.",
  tool_results_incomplete:
    "Every tool call from the last turn must be answered exactly once.",
};

function reject(reason: string, detail?: string): EnvelopeParse {
  const base: string = REJECTION_MESSAGES[reason] ??
    "The Busker turn envelope is malformed.";
  return {
    ok: false,
    rejection: { reason, message: detail ? `${base} ${detail}` : base },
  };
}

function plainObject(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function exactKeys(
  o: Record<string, unknown>,
  required: string[],
  optional: string[] = [],
): boolean {
  for (const key of Object.keys(o)) {
    if (!required.includes(key) && !optional.includes(key)) return false;
  }
  return required.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

function safeText(v: unknown, max = MAX_ITEM_CHARS): v is string {
  return typeof v === "string" && v.length <= max && !hasLoneSurrogate(v);
}

/** Attachment path: printable, no quotes/angle brackets/newlines
 * (it is rendered inside a <file path="..."> marker). */
function safePath(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= 1024 &&
    !/["<>\r\n\t]/.test(v) && !hasUnsafeControls(v);
}

/** Classify the top-level keys: the first forbidden family wins. */
function classifyTopLevel(
  raw: Record<string, unknown>,
  byok: boolean,
): EnvelopeParse | null {
  // BYOK names the user's own model (their key, their provider,
  // CLI-direct); it is never a sponsored dispatch.
  const keys = Object.keys(raw).filter((k) => !(byok && k === "model"));
  let chatHasSystem = false;
  try {
    for (const field of CHAT_FIELDS) {
      const list = raw[field];
      if (Array.isArray(list) && list.length <= 4096) {
        chatHasSystem ||= list.some((m) => {
          const role = plainObject(m)?.role;
          return role === "system" || role === "developer";
        });
      }
    }
  } catch {
    chatHasSystem = false;
  }
  if (chatHasSystem || keys.some((k) => SYSTEM_FIELDS.has(k))) {
    return reject("client_system_prompt");
  }
  if (keys.some((k) => TOOL_FIELDS.has(k))) return reject("client_tools");
  if (keys.some((k) => MODEL_FIELDS.has(k))) return reject("client_model");
  if (keys.some((k) => SAMPLING_FIELDS.has(k))) return reject("client_sampling");
  if (keys.some((k) => CHAT_FIELDS.has(k))) return reject("client_messages");
  const unknown = keys.find((k) => !ALLOWED_FIELDS.has(k));
  if (unknown !== undefined) {
    return reject(
      "unknown_field",
      isSaneProviderId(unknown, 64) ? `(${unknown})` : undefined,
    );
  }
  return null;
}

function parseHistoryItem(v: unknown): HistoryItem | null {
  const o = plainObject(v);
  if (!o) return null;
  const role = o.role;
  if (role === "user") {
    if (!exactKeys(o, ["role", "content"], ["attachments"])) return null;
    const attachments = parseAttachments(o.attachments);
    if (!safeText(o.content) || attachments === null) return null;
    return { role, content: o.content, attachments };
  }
  if (role === "assistant") {
    if (!exactKeys(o, ["role", "content"], ["tool_calls"])) return null;
    if (!safeText(o.content)) return null;
    const rawCalls = o.tool_calls === undefined ? [] : o.tool_calls;
    if (!Array.isArray(rawCalls) || rawCalls.length > MAX_TOOL_CALLS) {
      return null;
    }
    const calls: ToolCallItem[] = [];
    for (const c of [...rawCalls]) {
      const call = plainObject(c);
      if (!call || !exactKeys(call, ["id", "name", "arguments"])) return null;
      if (
        !isSaneProviderId(call.id, 128) || !isManifestTool(call.name) ||
        !safeText(call.arguments, 2 * MAX_ITEM_CHARS)
      ) {
        return null;
      }
      calls.push({ id: call.id, name: call.name, arguments: call.arguments });
    }
    return { role, content: o.content, tool_calls: calls };
  }
  if (role === "tool") {
    if (!exactKeys(o, ["role", "tool_call_id", "content"], ["is_error"])) {
      return null;
    }
    const isError = o.is_error === undefined ? false : o.is_error;
    if (
      !isSaneProviderId(o.tool_call_id, 128) || !safeText(o.content) ||
      typeof isError !== "boolean"
    ) {
      return null;
    }
    return {
      role,
      tool_call_id: o.tool_call_id,
      content: o.content,
      is_error: isError,
    };
  }
  return null;
}

function parseAttachments(v: unknown): Attachment[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_ATTACHMENTS) return null;
  const out: Attachment[] = [];
  for (const a of [...v]) {
    const o = plainObject(a);
    if (!o || !exactKeys(o, ["path", "content"])) return null;
    if (!safePath(o.path) || !safeText(o.content)) return null;
    out.push({ path: o.path, content: o.content });
  }
  return out;
}

function itemChars(item: HistoryItem): number {
  let n = item.content.length;
  if (item.role === "user") {
    for (const a of item.attachments) n += a.path.length + a.content.length;
  } else if (item.role === "assistant") {
    for (const c of item.tool_calls) n += c.arguments.length;
  }
  return n;
}

/** Pending tool call ids after walking a transcript, or null when
 * the transcript is not a sequence this server could have issued. */
function walkTranscript(items: HistoryItem[]): {
  pending: ToolCallItem[];
  last: HistoryItem["role"] | null;
} | null {
  let pending: ToolCallItem[] = [];
  let last: HistoryItem["role"] | null = null;
  for (const item of items) {
    if (item.role === "user") {
      if (pending.length > 0 || (last !== null && last !== "assistant")) {
        return null;
      }
    } else if (item.role === "assistant") {
      if (pending.length > 0 || (last !== "user" && last !== "tool")) {
        return null;
      }
      pending = [...item.tool_calls];
    } else {
      const idx = pending.findIndex((c) => c.id === item.tool_call_id);
      if (idx < 0) return null;
      pending.splice(idx, 1);
    }
    last = item.role;
  }
  return { pending, last };
}

/**
 * Strict parse of the sponsored (promo/paid) envelope. Pure and
 * synchronous; the transcript MAC is checked separately
 * (verifyTranscript) because it needs WebCrypto.
 */
export function parseAgentEnvelope(
  value: unknown,
  options: { allowByok?: boolean } = {},
): EnvelopeParse {
  try {
    return parseAgentEnvelopeInner(value, options.allowByok === true);
  } catch {
    return reject("invalid_envelope");
  }
}

function parseAgentEnvelopeInner(
  value: unknown,
  allowByok: boolean,
): EnvelopeParse {
  const raw = plainObject(value);
  if (!raw) return reject("invalid_envelope", "Body must be a JSON object.");
  let rawModeEarly: unknown;
  try { rawModeEarly = raw.mode; } catch { rawModeEarly = undefined; }
  const byok = allowByok && rawModeEarly === "byok";
  const refused = classifyTopLevel(raw, byok);
  if (refused) return refused;
  // Single-read snapshot of every field.
  const sessionId = raw.session_id;
  const mode = raw.mode;
  const agent = raw.agent;
  const tierValue = raw.tier;
  const routeValue = raw.route;
  const maxCostValue = raw.max_cost_usd_micros;
  const promoOptInValue = raw.promo_opt_in;
  const historyValue = raw.history;
  const macValue = raw.history_mac;
  const inputValue = raw.input;
  const byokModelValue = byok ? raw.model : undefined;
  if (agent !== AGENT_MANIFEST_ID) return reject("agent_version_unsupported");
  if (!isSaneProviderId(sessionId, 128)) {
    return reject("invalid_envelope", "session_id is required.");
  }
  if (mode !== "promo" && mode !== "paid" && !(byok && mode === "byok")) {
    return reject("invalid_envelope", "mode must be promo or paid.");
  }
  const byokModel = byokModelValue === undefined ? null : byokModelValue;
  if (byokModel !== null && !isSaneProviderId(byokModel)) {
    return reject("invalid_envelope");
  }
  const tier = tierValue === undefined ? "free" : tierValue;
  if (tier !== "free" && tier !== "guest") return reject("invalid_envelope");
  const route = routeValue === undefined ? "default" : routeValue;
  if (!isSaneProviderId(route, 128)) return reject("invalid_envelope");
  const maxCost = maxCostValue === undefined ? 0 : maxCostValue;
  if (
    !Number.isSafeInteger(maxCost) || (maxCost as number) < 0 ||
    (maxCost as number) > 100_000_000
  ) {
    return reject("invalid_envelope");
  }
  if (mode === "paid" && maxCost === 0) {
    return reject("invalid_envelope", "paid needs max_cost_usd_micros.");
  }
  // PASS 320: promo is $0-only.
  if (mode === "promo" && maxCost !== 0) return reject("invalid_envelope");
  if (promoOptInValue !== undefined && typeof promoOptInValue !== "boolean") {
    return reject("invalid_envelope");
  }
  const historyRaw = historyValue === undefined ? [] : historyValue;
  if (!Array.isArray(historyRaw)) return reject("invalid_envelope");
  if (historyRaw.length >= MAX_TRANSCRIPT_ITEMS) {
    return reject("transcript_too_large");
  }
  const history: HistoryItem[] = [];
  for (const item of [...historyRaw]) {
    if (history.length >= MAX_TRANSCRIPT_ITEMS) return reject("transcript_too_large");
    const parsed = parseHistoryItem(item);
    if (!parsed) {
      // A system turn in history is a client-written prompt.
      const role = plainObject(item)?.role;
      return role === "system" || role === "developer"
        ? reject("client_system_prompt")
        : reject("invalid_envelope", "history item is malformed.");
    }
    history.push(parsed);
  }
  const mac = macValue === undefined ? null : macValue;
  if (mac !== null && (typeof mac !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(mac))) {
    return reject("history_unverified");
  }
  // History must be exactly what the server returned: empty (first
  // turn, no MAC) or ending on an assistant turn, with a MAC.
  if ((history.length === 0) !== (mac === null)) return reject("history_unverified");
  const walk = walkTranscript(history);
  if (!walk || (history.length > 0 && walk.last !== "assistant")) {
    return reject("history_unverified");
  }
  const inputObj = plainObject(inputValue);
  if (!inputObj) return reject("invalid_envelope", "input is required.");
  const input: HistoryItem[] = [];
  if (inputObj.type === "user_message") {
    if (!exactKeys(inputObj, ["type", "content"], ["attachments"])) {
      return reject("invalid_envelope", "input has unknown fields.");
    }
    const attachments = parseAttachments(inputObj.attachments);
    const content = inputObj.content;
    if (!safeText(content) || attachments === null) {
      return reject("invalid_envelope", "input is malformed.");
    }
    // PASS 287: a blank user turn never reserves or spends.
    if (content.trim().length === 0) {
      return reject("invalid_envelope", "input.content is empty.");
    }
    if (walk.pending.length > 0) return reject("turn_out_of_order");
    input.push({ role: "user", content, attachments });
  } else if (inputObj.type === "tool_results") {
    if (!exactKeys(inputObj, ["type", "results"])) {
      return reject("invalid_envelope", "input has unknown fields.");
    }
    const results = inputObj.results;
    if (!Array.isArray(results) || results.length === 0 ||
        results.length > MAX_TOOL_CALLS) {
      return reject("invalid_envelope", "input.results is malformed.");
    }
    if (walk.pending.length === 0) return reject("tool_call_unknown");
    const byId = new Map<string, ToolItem>();
    for (const r of [...results]) {
      const o = plainObject(r);
      if (!o || !exactKeys(o, ["tool_call_id", "content"], ["is_error"])) {
        return reject("invalid_envelope", "tool result is malformed.");
      }
      const isError = o.is_error === undefined ? false : o.is_error;
      if (!isSaneProviderId(o.tool_call_id, 128) || !safeText(o.content) ||
          typeof isError !== "boolean") {
        return reject("invalid_envelope", "tool result is malformed.");
      }
      if (!walk.pending.some((c) => c.id === o.tool_call_id)) {
        return reject("tool_call_unknown");
      }
      if (byId.has(o.tool_call_id)) return reject("tool_results_incomplete");
      byId.set(o.tool_call_id, {
        role: "tool",
        tool_call_id: o.tool_call_id,
        content: o.content,
        is_error: isError,
      });
    }
    if (byId.size !== walk.pending.length) return reject("tool_results_incomplete");
    // Canonical order = issue order, so the transcript is the same
    // bytes however the client ordered its results.
    for (const call of walk.pending) input.push(byId.get(call.id) as ToolItem);
  } else {
    return reject("invalid_envelope", "input.type must be user_message or tool_results.");
  }
  if (history.length + input.length + 1 > MAX_TRANSCRIPT_ITEMS) {
    return reject("transcript_too_large");
  }
  let total = 0;
  for (const item of [...history, ...input]) {
    total += itemChars(item);
    if (total > MAX_TOTAL_CHARS) return reject("transcript_too_large");
  }
  return {
    ok: true,
    envelope: {
      sessionId,
      mode,
      tier,
      route,
      maxCostUsdMicros: maxCost as number,
      promoOptIn: promoOptInValue === true,
      history,
      historyMac: mac,
      input,
      byokModel,
    },
  };
}

// ---- Transcript MAC ----

export interface TranscriptSigner {
  sign(payload: string): Promise<string>;
  verify(payload: string, mac: string): Promise<boolean>;
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=");
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function signerFromKeyBytes(keyBytes: Uint8Array): TranscriptSigner {
  const keyPromise = crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const enc = new TextEncoder();
  return {
    async sign(payload) {
      const sig = await crypto.subtle.sign("HMAC", await keyPromise, enc.encode(payload));
      return base64url(new Uint8Array(sig));
    },
    async verify(payload, mac) {
      const bytes = fromBase64url(mac);
      if (!bytes || bytes.length !== 32) return false;
      // subtle.verify compares in constant time.
      return crypto.subtle.verify("HMAC", await keyPromise, bytes, enc.encode(payload));
    },
  };
}

/**
 * Transcript signer keyed from the session JWT secret with domain
 * separation (HMAC(secret, label)), so no new secret is needed and
 * a transcript MAC can never be confused with a JWT signature.
 * Missing/short secret = null; callers fall back to an ephemeral
 * random key, which can only fail verification, never forge.
 */
export async function createTranscriptSigner(
  secret: string | undefined,
): Promise<TranscriptSigner | null> {
  if (typeof secret !== "string" || secret.length < 16) return null;
  const enc = new TextEncoder();
  const master = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const derived = await crypto.subtle.sign(
    "HMAC",
    master,
    enc.encode("busker/agent-transcript/v1"),
  );
  return signerFromKeyBytes(new Uint8Array(derived));
}

let ephemeral: TranscriptSigner | null = null;
/** Per-isolate random key: used only when no secret is wired (unit
 * tests, or a Worker whose auth is off anyway). Fails closed: a
 * transcript from another isolate simply does not verify. */
export function ephemeralTranscriptSigner(): TranscriptSigner {
  if (!ephemeral) {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    ephemeral = signerFromKeyBytes(bytes);
  }
  return ephemeral;
}

/** Canonical bytes the MAC covers: version, manifest, account,
 * session, and the transcript in normalised form. */
export function transcriptPayload(
  owner: string,
  sessionId: string,
  items: HistoryItem[],
): string {
  return JSON.stringify([
    "busker-agent-transcript",
    1,
    AGENT_MANIFEST_ID,
    owner,
    sessionId,
    items.map(canonicalItem),
  ]);
}

/** Fixed key order and every key present, so equivalent client
 * spellings (omitted defaults) map to the same bytes. */
function canonicalItem(item: HistoryItem): HistoryItem {
  if (item.role === "user") {
    return {
      role: "user",
      content: item.content,
      attachments: item.attachments.map((a) => ({ path: a.path, content: a.content })),
    };
  }
  if (item.role === "assistant") {
    return {
      role: "assistant",
      content: item.content,
      tool_calls: item.tool_calls.map((c) => ({
        id: c.id,
        name: c.name,
        arguments: c.arguments,
      })),
    };
  }
  return {
    role: "tool",
    tool_call_id: item.tool_call_id,
    content: item.content,
    is_error: item.is_error,
  };
}

export async function verifyTranscript(
  envelope: AgentEnvelope,
  owner: string,
  signer: TranscriptSigner,
): Promise<boolean> {
  try {
    if (envelope.history.length === 0) return envelope.historyMac === null;
    if (envelope.historyMac === null) return false;
    return await signer.verify(
      transcriptPayload(owner, envelope.sessionId, envelope.history),
      envelope.historyMac,
    );
  } catch {
    return false;
  }
}

// ---- Provider prompt ----

function renderUser(item: UserItem): string {
  let out = item.content;
  for (const a of item.attachments) {
    out += `\n\n<file path="${a.path}">\n${a.content}\n</file>`;
  }
  return out;
}

/** Server-built prompt: fixed system head, then the append-only
 * transcript. Deterministic, so each turn is a cache-prefix
 * extension of the last (docs/CACHING.md). */
export function providerMessages(envelope: AgentEnvelope): ProviderMessage[] {
  const out: ProviderMessage[] = [{ role: "system", content: AGENT_SYSTEM_PROMPT }];
  for (const item of [...envelope.history, ...envelope.input]) {
    if (item.role === "user") {
      out.push({ role: "user", content: renderUser(item) });
    } else if (item.role === "assistant") {
      out.push(
        item.tool_calls.length > 0
          ? {
              role: "assistant",
              content: item.content,
              tool_calls: item.tool_calls.map((c) => ({ ...c })),
            }
          : { role: "assistant", content: item.content },
      );
    } else {
      out.push({
        role: "tool",
        tool_call_id: item.tool_call_id,
        content: item.is_error ? `[tool error]\n${item.content}` : item.content,
      });
    }
  }
  return out;
}

export type TurnOutcome =
  | {
      ok: true;
      assistant: AssistantItem;
      historyAppend: HistoryItem[];
      historyMac: string;
    }
  | { ok: false; error: "invalid_tool_call" | "agent_state_unavailable" };

/**
 * Validate the model's tool calls against the manifest, re-issue
 * them under server ids, and sign the extended transcript. Any
 * unknown tool or malformed argument refuses the whole turn.
 */
export async function finishTurn(
  envelope: AgentEnvelope,
  result: ProviderResult,
  owner: string,
  signer: TranscriptSigner,
): Promise<TurnOutcome> {
  const calls = result.toolCalls ?? [];
  if (calls.length > MAX_TOOL_CALLS) return { ok: false, error: "invalid_tool_call" };
  const position = envelope.history.length + envelope.input.length;
  const toolCalls: ToolCallItem[] = [];
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i] as ProviderToolCall;
    if (!validateToolCall(call.name, call.arguments)) {
      return { ok: false, error: "invalid_tool_call" };
    }
    // Server-issued id: unique within the transcript (position of
    // the assistant turn + index), covered by the MAC.
    toolCalls.push({ id: `bk${position}_${i}`, name: call.name, arguments: call.arguments });
  }
  const assistant: AssistantItem = {
    role: "assistant",
    content: result.text,
    tool_calls: toolCalls,
  };
  const historyAppend = [...envelope.input, assistant].map(canonicalItem);
  try {
    const historyMac = await signer.sign(
      transcriptPayload(owner, envelope.sessionId, [
        ...envelope.history,
        ...historyAppend,
      ]),
    );
    return { ok: true, assistant, historyAppend, historyMac };
  } catch {
    return { ok: false, error: "agent_state_unavailable" };
  }
}
