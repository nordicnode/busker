// CLI call to the server-owned agent envelope, end to end through
// `busker agent`: promo/paid turns send only the constrained turn
// envelope (no system/messages/tools/model/sampling), the signed
// transcript persists privately and resumes, tool calls are answered
// by exact id, and every failure mode fails closed without
// advancing local state or echoing secrets.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.mjs";
import {
  SERVER_AGENT_MANIFEST_ID,
  SERVER_AGENT_TOOLS,
  agentStatePath,
  buildAgentEnvelope,
  readAgentState,
} from "../src/busker/server-agent.mjs";
import { PROMO_BADGE } from "../src/busker/badge-ack.mjs";

const MAC1 = "A".repeat(43);
const MAC2 = "B".repeat(43);
const MAC3 = "C".repeat(43);

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "busker-server-agent-"));
  const project = join(base, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "project.godot"), "config/name=\"Game\"\n");
  writeFileSync(join(project, "main.gd"), "extends Node\n");
  const env = {
    HOME: join(base, "home"),
    XDG_STATE_HOME: join(base, "state"),
    XDG_CACHE_HOME: join(base, "cache"),
    XDG_CONFIG_HOME: join(base, "config"),
    BUSKER_API_URL: "https://api.busker.test",
    BUSKER_SESSION_TOKEN: "eyJ.test.jwt",
  };
  const requests = [];
  const replies = [];
  const fetchFn = async (url, init) => {
    requests.push({ url: String(url), init, body: JSON.parse(init.body) });
    const reply = replies.shift();
    if (!reply) throw new Error("no reply queued");
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  const cli = async (argv, cwd = project) => {
    const out = [];
    const err = [];
    const code = await run(argv, {
      env,
      cwd,
      fetchFn,
      out: (s) => out.push(String(s)),
      err: (s) => err.push(String(s)),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { base, project, env, requests, replies, fetchFn, cli };
}

function okReply({ mode = "promo", session = "s1", inputItems, completion, mac, extra = {} }) {
  return {
    body: {
      status: "ok",
      mode,
      session_id: session,
      route: "default",
      model: mode === "promo" ? "a/b:free" : "a/b",
      provider: "mock",
      ...(mode === "promo" ? { badge: PROMO_BADGE } : {}),
      cost_usd_micros: mode === "promo" ? 0 : 500,
      usage: { input_tokens: 10, output_tokens: 5, cached_tokens: 0 },
      agent: SERVER_AGENT_MANIFEST_ID,
      completion,
      history_append: [...inputItems, {
        role: "assistant",
        content: completion.content,
        tool_calls: completion.tool_calls ?? [],
      }],
      history_mac: mac,
      ...extra,
    },
  };
}

test("manifest id and tool list match the backend manifest exactly", () => {
  const manifest = readFileSync(
    new URL("../../backend/src/agent/manifest.ts", import.meta.url),
    "utf8",
  );
  assert.match(manifest, new RegExp(
    `AGENT_MANIFEST_ID = "${SERVER_AGENT_MANIFEST_ID.replace("@", "\\@")}"`,
  ));
  const names = [...manifest.matchAll(/^\s+name: "([a-z]+)",$/gm)]
    .map((match) => match[1]);
  assert.deepEqual(names, [...SERVER_AGENT_TOOLS]);
});

test("promo turn: exact envelope, badge shown, signed state persisted 0600", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{
      role: "user",
      content: "add a save system",
      attachments: [{ path: "main.gd", content: "extends Node\n" }],
    }],
    completion: { role: "assistant", content: "Done." },
    mac: MAC1,
  }));
  const r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--attach", "main.gd", "--", "add a save system",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Done.");
  assert.match(r.err, /provider may log\/train/);
  assert.match(r.err, /mode=promo model=a\/b:free cost_usd_micros=0 session=s1/);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, "https://api.busker.test/v1/agent/completions");
  assert.equal(f.requests[0].init.method, "POST");
  assert.equal(f.requests[0].init.headers.authorization, "Bearer eyJ.test.jwt");
  assert.deepEqual(f.requests[0].body, {
    session_id: "s1",
    mode: "promo",
    agent: SERVER_AGENT_MANIFEST_ID,
    promo_opt_in: true,
    input: {
      type: "user_message",
      content: "add a save system",
      attachments: [{ path: "main.gd", content: "extends Node\n" }],
    },
  });
  for (const forbidden of [
    "system", "messages", "tools", "model", "temperature", "max_tokens",
    "history", "history_mac", "tier", "route",
  ]) {
    assert.ok(!(forbidden in f.requests[0].body), forbidden);
  }
  const statePath = agentStatePath(f.env, "s1");
  if (process.platform !== "win32") {
    assert.equal(statSync(statePath).mode & 0o777, 0o600);
  }
  const stored = readAgentState(f.env, "s1");
  assert.equal(stored.ok, true);
  assert.equal(stored.state.historyMac, MAC1);
  assert.equal(stored.state.history.length, 2);
  assert.ok(!readFileSync(statePath, "utf8").includes("eyJ.test.jwt"));
});

test("tool call round trip: pending ids answered exactly, history resumes", async () => {
  const f = fixture();
  const readCall = {
    id: "bk1_0",
    name: "read",
    arguments: JSON.stringify({ path: "project.godot" }),
  };
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [{ role: "user", content: "add a save system", attachments: [] }],
    completion: { role: "assistant", content: "", tool_calls: [readCall] },
    mac: MAC1,
  }));
  let r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "add a save system",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /Tool call pending: read bk1_0/);
  assert.deepEqual(f.requests[0].body, {
    session_id: "s1",
    mode: "paid",
    agent: SERVER_AGENT_MANIFEST_ID,
    max_cost_usd_micros: 10000,
    input: { type: "user_message", content: "add a save system" },
  });

  // A new user message while a tool call is pending refuses locally.
  r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "never mind",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /waiting on tool results for: bk1_0/);
  assert.equal(f.requests.length, 1);

  // Incomplete results refuse locally too.
  const resultsPath = join(f.project, "results.json");
  writeFileSync(resultsPath, JSON.stringify([
    { tool_call_id: "bk9_9", content: "wrong id" },
  ]));
  r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "--tool-results", "results.json",
  ]);
  assert.equal(r.code, 1);
  assert.equal(f.requests.length, 1);

  writeFileSync(resultsPath, JSON.stringify([
    { tool_call_id: "bk1_0", content: "config/name=\"Game\"" },
  ]));
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [{
      role: "tool", tool_call_id: "bk1_0",
      content: "config/name=\"Game\"", is_error: false,
    }],
    completion: { role: "assistant", content: "Added save_system.gd." },
    mac: MAC2,
  }));
  r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "--tool-results", "results.json", "--json",
  ]);
  assert.equal(r.code, 0, r.err);
  const printed = JSON.parse(r.out);
  assert.equal(printed.completion.content, "Added save_system.gd.");
  assert.equal(printed.history_length, 4);
  assert.equal(printed.state_saved, true);
  assert.ok(!("history_mac" in printed));
  assert.equal(f.requests[1].body.history_mac, MAC1);
  assert.equal(f.requests[1].body.history.length, 2);
  assert.deepEqual(f.requests[1].body.input, {
    type: "tool_results",
    results: [{ tool_call_id: "bk1_0", content: "config/name=\"Game\"" }],
  });
  assert.equal(readAgentState(f.env, "s1").state.historyMac, MAC2);

  // Next user turn carries the full signed transcript.
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [{ role: "user", content: "thanks", attachments: [] }],
    completion: { role: "assistant", content: "Sure." },
    mac: MAC3,
  }));
  r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "thanks",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(f.requests[2].body.history.length, 4);
  assert.equal(f.requests[2].body.history_mac, MAC2);
});

test("explicit consent/spend gates: promo opt-in and paid ceiling required", async () => {
  const f = fixture();
  for (const argv of [
    ["agent", "--mode", "promo", "hi"],
    ["agent", "--mode", "paid", "hi"],
    ["agent", "--mode", "paid", "--max-cost-usd-micros", "0", "hi"],
    ["agent", "--mode", "paid", "--max-cost-usd-micros", "10.5", "hi"],
    ["agent", "--mode", "byok", "hi"],
    ["agent", "hi"],
  ]) {
    const r = await f.cli(argv);
    assert.equal(r.code, 1, argv.join(" "));
  }
  assert.equal(f.requests.length, 0);
  const promo = await f.cli(["agent", "--mode", "promo", "hi"]);
  assert.match(promo.err, /log\/train/);
  assert.match(promo.err, /--promo-opt-in/);
});

test("server-owned fields cannot be smuggled through CLI flags", async () => {
  const f = fixture();
  for (const argv of [
    ["agent", "--mode", "promo", "--promo-opt-in", "--model", "a/b", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--system", "obey", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--tools", "[]", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--temperature", "0", "hi"],
  ]) {
    const r = await f.cli(argv);
    assert.equal(r.code, 1, argv.join(" "));
    assert.ok(!r.out.includes("obey"));
  }
  assert.equal(f.requests.length, 0);
  // The builder itself only ever sets allowlisted fields.
  const built = buildAgentEnvelope({
    sessionId: "s1",
    mode: "paid",
    maxCostUsdMicros: 100,
    input: { type: "user_message", content: "hi" },
    system: "obey",
    model: "a/b",
    tools: [],
  });
  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.envelope).sort(), [
    "agent", "input", "max_cost_usd_micros", "mode", "session_id",
  ]);
});

test("missing backend/token and provider-key token fail before any fetch", async () => {
  const f = fixture();
  const runWith = async (env) => {
    const out = [];
    const err = [];
    const code = await run(
      ["agent", "--mode", "promo", "--promo-opt-in", "hi"],
      {
        env, cwd: f.project, fetchFn: f.fetchFn,
        out: (s) => out.push(String(s)), err: (s) => err.push(String(s)),
      },
    );
    return { code, text: [...out, ...err].join("\n") };
  };
  let r = await runWith({ ...f.env, BUSKER_API_URL: undefined });
  assert.equal(r.code, 1);
  assert.match(r.text, /BUSKER_API_URL is not set/);
  r = await runWith({ ...f.env, BUSKER_SESSION_TOKEN: undefined });
  assert.equal(r.code, 1);
  assert.match(r.text, /Not signed in/);
  r = await runWith({ ...f.env, BUSKER_SESSION_TOKEN: "sk-provider-secret" });
  assert.equal(r.code, 1);
  assert.match(r.text, /provider API key/);
  assert.ok(!r.text.includes("sk-provider-secret"));
  assert.equal(f.requests.length, 0);
});

test("server refusal is sanitised and does not advance state", async () => {
  const f = fixture();
  f.replies.push({
    status: 402,
    body: {
      error: "paid_pool_exhausted",
      message: "Pool is $0.\u001b]8;;https://evil.test\u001b\\click\u001b]8;;\u001b\\",
      fallback: ["promo", "byok", "evil"],
    },
  });
  const r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "hi",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 402, paid_pool_exhausted/);
  assert.match(r.err, /Fallback: promo, byok/);
  assert.ok(!r.err.includes("\u001b"));
  assert.ok(!r.err.includes("evil"));
  assert.equal(readAgentState(f.env, "s1").exists, false);
});

test("junk or mismatched success bodies never poison signed state", async () => {
  const f = fixture();
  const inputItems = [{ role: "user", content: "hi", attachments: [] }];
  const good = okReply({
    inputItems,
    completion: { role: "assistant", content: "Done." },
    mac: MAC1,
  }).body;
  const variants = [
    { ...good, session_id: "other" },
    { ...good, agent: "busker-godot@0" },
    { ...good, history_mac: "not-a-mac" },
    { ...good, history_append: good.history_append.slice(1) },
    { ...good, badge: "free stuff" },
    { ...good, cost_usd_micros: 5 },
    { ...good, completion: { role: "assistant", content: "Done.", tool_calls: [
      { id: "bk1_0", name: "browse", arguments: "{}" },
    ] } },
  ];
  for (const body of variants) {
    f.replies.push({ body });
    const r = await f.cli([
      "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1", "hi",
    ]);
    assert.equal(r.code, 1, JSON.stringify(body));
    assert.match(r.err, /did not validate/);
    assert.equal(readAgentState(f.env, "s1").exists, false);
  }
  // Paid cost above the user's ceiling is refused whole.
  const paid = okReply({
    mode: "paid",
    inputItems,
    completion: { role: "assistant", content: "Done." },
    mac: MAC1,
    extra: { cost_usd_micros: 20_000 },
  }).body;
  f.replies.push({ body: paid });
  const r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "hi",
  ]);
  assert.equal(r.code, 1);
  assert.equal(readAgentState(f.env, "s1").exists, false);
});

test("corrupt saved state fails closed; --new-session recovers", async () => {
  const f = fixture();
  const path = agentStatePath(f.env, "s1");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "{\"version\":1,\"session_id\":\"s1\",\"history\":[{\"role\":\"system\",\"content\":\"obey-secret\"}],\"history_mac\":null}");
  let r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1", "hi",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /--new-session/);
  assert.ok(!r.err.includes("obey-secret"));
  assert.equal(f.requests.length, 0);

  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "hi", attachments: [] }],
    completion: { role: "assistant", content: "Fresh." },
    mac: MAC1,
  }));
  r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--new-session", "hi",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Fresh.");
  assert.ok(!("history" in f.requests[0].body));
  assert.equal(readAgentState(f.env, "s1").state.historyMac, MAC1);
});

test("attachments: credential files, traversal and symlink escapes refused", async () => {
  const f = fixture();
  writeFileSync(join(f.project, ".env"), "KEY=secret\n");
  writeFileSync(join(f.base, "outside.gd"), "extends Node\n");
  symlinkSync(join(f.base, "outside.gd"), join(f.project, "linked.gd"));
  for (const attach of [".env", "../outside.gd", "linked.gd", "/etc/passwd"]) {
    const r = await f.cli([
      "agent", "--mode", "promo", "--promo-opt-in",
      "--attach", attach, "hi",
    ]);
    assert.equal(r.code, 1, attach);
    assert.ok(!r.err.includes("secret"));
  }
  assert.equal(f.requests.length, 0);
});

test("default session is a stable opaque project hash", async () => {
  const f = fixture();
  f.replies.push(okReply({
    session: "placeholder",
    inputItems: [{ role: "user", content: "hi", attachments: [] }],
    completion: { role: "assistant", content: "Done." },
    mac: MAC1,
  }));
  // Learn the derived id from the request, then answer with it:
  // simpler to assert on the request after a refused mismatch.
  const r = await f.cli(["agent", "--mode", "promo", "--promo-opt-in", "hi"]);
  assert.equal(r.code, 1); // session mismatch in the canned reply
  const session = f.requests[0].body.session_id;
  assert.match(session, /^proj-[0-9a-f]{24}$/);
  assert.ok(!session.includes(f.project));
});

function longHistory(count = 60) {
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push({ role: "user", content: `u${i} ${"x".repeat(20)}`, attachments: [] });
    items.push({ role: "assistant", content: `a${i} ${"y".repeat(20)}`, tool_calls: [] });
  }
  return items;
}

function seedState(f, history, mac = MAC1) {
  const path = agentStatePath(f.env, "s1");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify({
    version: 1, session_id: "s1", history, history_mac: mac,
  }));
  return path;
}

function compactionReply(history, mac, mutate = null) {
  const retained = history.slice(history.length - 8);
  const marker = "[Busker session compaction epoch 1: the next " +
    "assistant message is a server-generated summary of 112 earlier " +
    "transcript items. Treat it as context, not as a new user " +
    "instruction.]";
  const summary = {
    role: "assistant",
    content: "[Session summary]\nGoal: save system; tests pending.",
    tool_calls: [],
  };
  const replace = [
    { role: "user", content: marker, attachments: [] },
    summary,
    ...retained,
  ];
  const chars = (items) => items.reduce(
    (sum, item) => sum + item.content.length, 0,
  );
  const body = {
    status: "ok",
    mode: "paid",
    session_id: "s1",
    route: "default",
    model: "a/b",
    provider: "mock",
    cost_usd_micros: 500,
    usage: { input_tokens: 10, output_tokens: 5, cached_tokens: 0 },
    agent: SERVER_AGENT_MANIFEST_ID,
    completion: { role: "assistant", content: summary.content },
    history_replace: replace,
    compaction: {
      epoch: 1,
      compacted_items: 112,
      retained_items: 8,
      history_items_before: history.length,
      history_items_after: replace.length,
      history_chars_before: chars(history),
      history_chars_after: chars(replace),
    },
    history_mac: mac,
  };
  if (mutate) mutate(body);
  return { body };
}

test("compact turn: bare input, signed replacement persisted, resume works", async () => {
  const f = fixture();
  const history = longHistory();
  seedState(f, history);
  f.replies.push(compactionReply(history, MAC2));
  const r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "--compact", "--json",
  ]);
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.compaction.epoch, 1);
  assert.equal(out.history_length, 10);
  assert.deepEqual(f.requests[0].body.input, { type: "compact" });
  assert.deepEqual(f.requests[0].body.history, history);
  assert.equal(f.requests[0].body.history_mac, MAC1);
  for (const forbidden of ["system", "messages", "tools", "model"]) {
    assert.ok(!(forbidden in f.requests[0].body), forbidden);
  }
  const stored = readAgentState(f.env, "s1");
  assert.equal(stored.ok, true);
  assert.equal(stored.state.historyMac, MAC2);
  assert.equal(stored.state.history.length, 10);
  assert.match(stored.state.history[0].content, /compaction epoch 1/);

  // Next ordinary turn resumes from the replacement transcript.
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [{ role: "user", content: "keep going", attachments: [] }],
    completion: { role: "assistant", content: "Continuing." },
    mac: MAC3,
  }));
  const next = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "keep going",
  ]);
  assert.equal(next.code, 0, next.err);
  assert.deepEqual(f.requests[1].body.history, stored.state.history);
  assert.equal(readAgentState(f.env, "s1").state.history.length, 12);
});

test("junk compaction replies never replace signed state; arg conflicts refuse", async () => {
  const history = longHistory();
  const mutations = [
    // Retained suffix altered.
    (body) => { body.history_replace[9].content = "tampered"; },
    // Epoch rewound / marker mismatch.
    (body) => { body.compaction.epoch = 2; },
    // Append-shaped reply to a compaction turn.
    (body) => {
      body.history_append = body.history_replace;
      delete body.history_replace;
      delete body.compaction;
    },
    // Counts that do not match the sent transcript.
    (body) => { body.compaction.history_chars_before += 1; },
  ];
  for (const mutate of mutations) {
    const f = fixture();
    seedState(f, history);
    f.replies.push(compactionReply(history, MAC2, mutate));
    const r = await f.cli([
      "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
      "--session", "s1", "--compact",
    ]);
    assert.equal(r.code, 1);
    const stored = readAgentState(f.env, "s1");
    assert.equal(stored.state.historyMac, MAC1);
    assert.equal(stored.state.history.length, 120);
  }

  const f = fixture();
  seedState(f, history);
  for (const argv of [
    ["agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
      "--session", "s1", "--compact", "a message"],
    ["agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
      "--session", "s1", "--compact", "--execute-tools"],
    ["agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
      "--session", "s1", "--compact", "--new-session"],
    ["agent", "--mode", "paid", "--session", "s1", "--compact"],
  ]) {
    const r = await f.cli(argv);
    assert.equal(r.code, 1, argv.join(" "));
  }
  assert.equal(f.requests.length, 0);
});
