// Local execution of server-issued agent tool calls, end to end
// through `busker agent --execute-tools`: pending calls run inside
// the project directory, results continue the signed transcript,
// mutations/shell need explicit --approve-tools, paths stay
// confined, and a failed results-send re-sends cached results
// instead of re-executing.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.mjs";
import {
  SERVER_AGENT_MANIFEST_ID,
  readAgentState,
} from "../src/busker/server-agent.mjs";
import {
  executeAgentToolCalls,
  parseToolArguments,
  scrubbedShellEnv,
} from "../src/busker/agent-tools.mjs";
import { PROMO_BADGE } from "../src/busker/badge-ack.mjs";

const MACS = ["A", "B", "C", "D", "E", "F", "G", "H"].map((c) => c.repeat(43));

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "busker-agent-tools-"));
  const project = join(base, "project");
  mkdirSync(join(project, "scripts"), { recursive: true });
  writeFileSync(join(project, "project.godot"), "config/name=\"Game\"\n");
  writeFileSync(join(project, "main.gd"), "extends Node\n\nfunc _ready():\n\tpass\n");
  writeFileSync(join(project, "scripts", "save.gd"), "extends Node\n# TODO save\n");
  const env = {
    HOME: join(base, "home"),
    XDG_STATE_HOME: join(base, "state"),
    XDG_CACHE_HOME: join(base, "cache"),
    XDG_CONFIG_HOME: join(base, "config"),
    PATH: process.env.PATH,
    BUSKER_API_URL: "https://api.busker.test",
    BUSKER_SESSION_TOKEN: "eyJ.test.jwt",
    ANTHROPIC_API_KEY: "sk-should-never-reach-shell",
  };
  const requests = [];
  const replies = [];
  const fetchFn = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) });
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
  return { base, project, env, requests, replies, cli };
}

function okReply({ inputItems, completion, mac, mode = "promo", session = "s1" }) {
  return {
    body: {
      status: "ok",
      mode,
      session_id: session,
      model: mode === "promo" ? "a/b:free" : "a/b",
      provider: "mock",
      ...(mode === "promo" ? { badge: PROMO_BADGE } : {}),
      cost_usd_micros: mode === "promo" ? 0 : 500,
      agent: SERVER_AGENT_MANIFEST_ID,
      completion,
      history_append: [...inputItems, {
        role: "assistant",
        content: completion.content,
        tool_calls: completion.tool_calls ?? [],
      }],
      history_mac: mac,
    },
  };
}

const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
const toolItem = (id, content, isError = false) => ({
  role: "tool", tool_call_id: id, content, is_error: isError,
});

test("execute loop: read + glob run locally, results continue, final answer prints", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "inspect the project", attachments: [] }],
    completion: {
      role: "assistant",
      content: "",
      tool_calls: [
        call("bk1_0", "read", { path: "project.godot" }),
        call("bk1_1", "glob", { pattern: "**/*.gd" }),
        call("bk1_2", "grep", { pattern: "TODO", include: "*.gd" }),
        call("bk1_3", "todowrite", {
          todos: [{ content: "inspect", status: "in_progress" }],
        }),
      ],
    },
    mac: MACS[0],
  }));
  // The results turn: contents are whatever the executor produced;
  // echo them back from the actual request when it arrives.
  const originalPush = f.replies.push.bind(f.replies);
  originalPush(okReply({
    inputItems: [
      toolItem("bk1_0", "1: config/name=\"Game\"\n2: "),
      toolItem("bk1_1", "main.gd\nscripts/save.gd"),
      toolItem("bk1_2", "scripts/save.gd:2: # TODO save"),
      toolItem("bk1_3", "[~] inspect"),
    ],
    completion: { role: "assistant", content: "Inspected." },
    mac: MACS[1],
  }));
  const r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-tools", "inspect the project",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Inspected.");
  assert.match(r.err, /Tool call executed: read bk1_0/);
  assert.match(r.err, /tool_steps=1/);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests[1].body.input, {
    type: "tool_results",
    results: [
      { tool_call_id: "bk1_0", content: "1: config/name=\"Game\"\n2: " },
      { tool_call_id: "bk1_1", content: "main.gd\nscripts/save.gd" },
      { tool_call_id: "bk1_2", content: "scripts/save.gd:2: # TODO save" },
      { tool_call_id: "bk1_3", content: "[~] inspect" },
    ],
  });
  assert.equal(f.requests[1].body.history_mac, MACS[0]);
  assert.equal(readAgentState(f.env, "s1").state.historyMac, MACS[1]);
});

test("approval gate: write batch runs nothing without --approve-tools, then --execute-pending runs it", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "add a save system", attachments: [] }],
    completion: {
      role: "assistant",
      content: "",
      tool_calls: [
        call("bk1_0", "read", { path: "main.gd" }),
        call("bk1_1", "write", {
          path: "scripts/save_system.gd",
          content: "extends Node\nfunc save_game(): pass\n",
        }),
      ],
    },
    mac: MACS[0],
  }));
  let r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-tools", "add a save system",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Nothing in that batch ran/);
  assert.match(r.err, /--execute-pending --approve-tools/);
  // Even the read-only call in the batch did not run/send.
  assert.equal(f.requests.length, 1);
  assert.equal(existsSync(join(f.project, "scripts", "save_system.gd")), false);

  f.replies.push(okReply({
    inputItems: [
      toolItem("bk1_0", "1: extends Node\n2: \n3: func _ready():\n4: \tpass\n5: "),
      toolItem("bk1_1", "Wrote scripts/save_system.gd (36 bytes)."),
    ],
    completion: { role: "assistant", content: "Save system added." },
    mac: MACS[1],
  }));
  r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-pending", "--approve-tools",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Save system added.");
  assert.equal(
    readFileSync(join(f.project, "scripts", "save_system.gd"), "utf8"),
    "extends Node\nfunc save_game(): pass\n",
  );
  assert.equal(f.requests.length, 2);
});

test("edit, patch and shell execute with approval; shell env is scrubbed", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "wire it up", attachments: [] }],
    completion: {
      role: "assistant",
      content: "",
      tool_calls: [
        call("bk1_0", "edit", {
          path: "main.gd",
          oldString: "\tpass",
          newString: "\tSaveSystem.save_game()",
        }),
        call("bk1_1", "patch", {
          patchText: [
            "*** Begin Patch",
            "*** Update File: scripts/save.gd",
            "@@",
            " extends Node",
            "-# TODO save",
            "+# save done",
            "*** Add File: scripts/extra.gd",
            "+extends Node",
            "*** End Patch",
          ].join("\n"),
        }),
        call("bk1_2", "shell", {
          command: "echo key=$ANTHROPIC_API_KEY token=$BUSKER_SESSION_TOKEN; ls scripts",
        }),
      ],
    },
    mac: MACS[0],
  }));
  f.replies.push(okReply({
    inputItems: [
      toolItem("bk1_0", "Edited main.gd (1 replacement)."),
      toolItem("bk1_1", "Patch applied: wrote scripts/save.gd, wrote scripts/extra.gd."),
      toolItem("bk1_2", "exit_code: 0\nkey= token=\nextra.gd\nsave.gd"),
    ],
    completion: { role: "assistant", content: "Wired." },
    mac: MACS[1],
  }));
  const r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--approve-tools", "wire it up",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Wired.");
  assert.match(readFileSync(join(f.project, "main.gd"), "utf8"), /SaveSystem\.save_game\(\)/);
  assert.match(readFileSync(join(f.project, "scripts", "save.gd"), "utf8"), /save done/);
  assert.equal(existsSync(join(f.project, "scripts", "extra.gd")), true);
  const sent = JSON.stringify(f.requests[1].body);
  assert.ok(!sent.includes("sk-should-never-reach-shell"));
  assert.ok(!sent.includes("eyJ.test.jwt"));
  assert.deepEqual(scrubbedShellEnv(f.env), {
    HOME: f.env.HOME,
    PATH: f.env.PATH,
  });
});

test("confinement: escapes, credential files and symlink escapes are refused as tool errors", async () => {
  const f = fixture();
  writeFileSync(join(f.project, ".env"), "KEY=secret\n");
  writeFileSync(join(f.base, "outside.gd"), "extends Node\n");
  symlinkSync(join(f.base, "outside.gd"), join(f.project, "linked.gd"));
  const calls = [
    call("c1", "read", { path: "../outside.gd" }),
    call("c2", "read", { path: ".env" }),
    call("c3", "read", { path: "linked.gd" }),
    call("c4", "read", { path: "/etc/passwd" }),
    call("c5", "write", { path: "../evil.gd", content: "x" }),
    call("c6", "write", { path: ".git/config", content: "x" }),
    call("c7", "shell", { command: "pwd", workdir: ".." }),
    call("c8", "read", { path: "missing.gd" }),
  ];
  const { results } = await executeAgentToolCalls(calls, {
    cwd: f.project, env: f.env, approveTools: true,
  });
  assert.equal(results.length, calls.length);
  for (const result of results) {
    assert.equal(result.is_error, true, JSON.stringify(result));
    assert.ok(!result.content.includes("secret"));
  }
  assert.equal(existsSync(join(f.base, "evil.gd")), false);
  // Schema junk never reaches the filesystem.
  assert.equal(parseToolArguments("read", JSON.stringify({ path: "x", bogus: 1 })), null);
  assert.equal(parseToolArguments("shell", JSON.stringify({ command: 42 })), null);
  assert.equal(parseToolArguments("edit", JSON.stringify({
    path: "x", oldString: "a", newString: "a",
  })), null);
});

test("patch delete moves the file to recoverable Busker trash, never unlinks", async () => {
  const f = fixture();
  writeFileSync(join(f.project, "old.gd"), "extends Node\n");
  const { results } = await executeAgentToolCalls([
    call("c1", "patch", {
      patchText: "*** Begin Patch\n*** Delete File: old.gd\n*** End Patch",
    }),
    call("c2", "patch", {
      patchText: [
        "--- a/main.gd",
        "+++ b/main.gd",
        "@@ -1,4 +1,4 @@",
        " extends Node",
        " ",
        " func _ready():",
        "-\tpass",
        "+\tqueue_free()",
      ].join("\n"),
    }),
  ], { cwd: f.project, env: f.env, approveTools: true });
  assert.equal(results[0].is_error, undefined, results[0].content);
  assert.match(results[0].content, /deleted old\.gd \(recoverable in Busker trash\)/);
  assert.equal(existsSync(join(f.project, "old.gd")), false);
  const trash = join(f.env.XDG_STATE_HOME, "busker", "agent-trash");
  const { readdirSync } = await import("node:fs");
  const trashed = readdirSync(trash);
  assert.equal(trashed.length, 1);
  assert.equal(readFileSync(join(trash, trashed[0]), "utf8"), "extends Node\n");
  assert.equal(results[1].is_error, undefined, results[1].content);
  assert.match(readFileSync(join(f.project, "main.gd"), "utf8"), /queue_free/);
});

test("failed results-send caches results; --execute-pending re-sends without re-executing shell", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "count runs", attachments: [] }],
    completion: {
      role: "assistant",
      content: "",
      tool_calls: [
        call("bk1_0", "shell", {
          command: "echo ran >> runs.txt; wc -l < runs.txt",
        }),
      ],
    },
    mac: MACS[0],
  }));
  f.replies.push(new Error("network down"));
  let r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--approve-tools", "count runs",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /already executed locally/);
  assert.equal(readFileSync(join(f.project, "runs.txt"), "utf8"), "ran\n");

  f.replies.push(okReply({
    inputItems: [toolItem("bk1_0", "exit_code: 0\n1")],
    completion: { role: "assistant", content: "Ran once." },
    mac: MACS[1],
  }));
  r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-pending", "--approve-tools",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /cached tool results/);
  // Shell did not run a second time.
  assert.equal(readFileSync(join(f.project, "runs.txt"), "utf8"), "ran\n");
  assert.deepEqual(f.requests[2].body.input, f.requests[1].body.input);
});

test("step cap leaves calls pending for --execute-pending; no pending is a clean error", async () => {
  const f = fixture();
  f.replies.push(okReply({
    inputItems: [{ role: "user", content: "loop", attachments: [] }],
    completion: {
      role: "assistant", content: "",
      tool_calls: [call("bk1_0", "read", { path: "main.gd" })],
    },
    mac: MACS[0],
  }));
  f.replies.push(okReply({
    inputItems: [toolItem("bk1_0", "1: extends Node\n2: \n3: func _ready():\n4: \tpass\n5: ")],
    completion: {
      role: "assistant", content: "",
      tool_calls: [call("bk2_0", "read", { path: "project.godot" })],
    },
    mac: MACS[1],
  }));
  let r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-tools", "--max-tool-steps", "1", "loop",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Tool step limit \(1\)/);

  f.replies.push(okReply({
    inputItems: [toolItem("bk2_0", "1: config/name=\"Game\"\n2: ")],
    completion: { role: "assistant", content: "Done looping." },
    mac: MACS[2],
  }));
  r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-pending",
  ]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "Done looping.");

  r = await f.cli([
    "agent", "--mode", "promo", "--promo-opt-in", "--session", "s1",
    "--execute-pending",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no pending tool calls/);
});

test("paid loop: per-turn ceiling applies to every continuation turn", async () => {
  const f = fixture();
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [{ role: "user", content: "inspect", attachments: [] }],
    completion: {
      role: "assistant", content: "",
      tool_calls: [call("bk1_0", "read", { path: "main.gd" })],
    },
    mac: MACS[0],
  }));
  f.replies.push(okReply({
    mode: "paid",
    inputItems: [toolItem("bk1_0", "1: extends Node\n2: \n3: func _ready():\n4: \tpass\n5: ")],
    completion: { role: "assistant", content: "Paid done." },
    mac: MACS[1],
  }));
  const r = await f.cli([
    "agent", "--mode", "paid", "--max-cost-usd-micros", "10000",
    "--session", "s1", "--execute-tools", "--json", "inspect",
  ]);
  assert.equal(r.code, 0, r.err);
  const printed = JSON.parse(r.out);
  assert.equal(printed.status, "ok");
  assert.equal(printed.total_cost_usd_micros, 1000);
  assert.equal(printed.tool_steps, 1);
  assert.deepEqual(printed.executed_tool_calls, [
    { id: "bk1_0", name: "read", is_error: false },
  ]);
  for (const request of f.requests) {
    assert.equal(request.body.max_cost_usd_micros, 10000);
  }
});

test("arg parsing: execute flags validate combinations", async () => {
  const f = fixture();
  for (const argv of [
    ["agent", "--mode", "promo", "--promo-opt-in", "--execute-pending", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--execute-pending", "--new-session"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--max-tool-steps", "2", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--execute-tools", "--max-tool-steps", "0", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--execute-tools", "--max-tool-steps", "33", "hi"],
    ["agent", "--mode", "promo", "--promo-opt-in", "--execute-tools", "--execute-tools", "hi"],
  ]) {
    const r = await f.cli(argv);
    assert.equal(r.code, 1, argv.join(" "));
  }
  assert.equal(f.requests.length, 0);
});
