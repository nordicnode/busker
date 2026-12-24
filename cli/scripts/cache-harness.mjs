// Cache prefix-stability harness (B-018, docs/CACHING.md).
//
// Provider prefix caches reuse a request only when it starts with the
// exact same tokens as a stored prefix. This harness measures how
// prefix-stable the fork's real request construction is, without any
// real provider, key, or spend:
//
//   node cli/scripts/cache-harness.mjs [--turns 6] [--json] [--keep]
//     [--root <dir>]
//
// --root pins the project/home dirs under <dir> (kept, not deleted)
// so two runs in different roots can compare system-prompt hashes:
// the shared head must be identical across project paths
// (docs/CACHING.md). Without it, a fresh temp dir is used.
//
// It starts a local mock OpenAI-compatible provider, runs a scripted
// multi-turn `busker run` session against it (the mock answers each
// turn with an `execute` tool call editing hello.txt, then final text
// after the tool result — the pattern proven in PR #10), captures
// every request body, and computes exact common-prefix bytes between
// consecutive requests plus a simulated exact-prefix cache hit ratio
// hit/(hit+miss). Token counts are a bytes/4 estimate, labelled as
// such; the byte prefixes are exact.
//
// This script is MANUAL, not CI: it needs bun plus the upstream
// workspace deps installed (`bun install --filter @opencode/cli` in
// cli/upstream), which CI does not install. CI runs the unit tests
// for the prefix/hit-ratio computation on fixture bodies
// (cli/test/cache-harness.test.mjs). No network beyond 127.0.0.1,
// no real keys (the mock apiKey below is a dummy string).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { measurePrefixCache } from "../src/busker/route-pin.mjs";

// ---------- pure computation (unit-tested on fixtures) ----------

/** Exact common-prefix length, in UTF-8 bytes, of two strings. */
export function commonPrefixBytes(a, b) {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  const n = Math.min(ba.length, bb.length);
  let i = 0;
  while (i < n && ba[i] === bb[i]) i++;
  return i;
}

/** Rough token estimate for a byte count. Estimate only, never exact. */
export function estimateTokens(bytes) {
  return Math.ceil(bytes / 4);
}

function snippetAround(text, byteIndex, radius = 60) {
  const buf = Buffer.from(text, "utf8");
  const start = Math.max(0, byteIndex - radius);
  const end = Math.min(buf.length, byteIndex + radius);
  return buf.subarray(start, end).toString("utf8");
}

/**
 * Analyse a sequence of raw request bodies under exact-prefix caching.
 * A request's simulated hit is its longest common prefix with ANY
 * earlier request (providers store prefix units, not just the last
 * request). The first request is cold by definition: hit 0.
 */
export function analyzeBodies(bodies) {
  const requests = bodies.map((body, index) => {
    const bytes = Buffer.byteLength(body, "utf8");
    let hitBytes = 0;
    for (let j = 0; j < index; j++) {
      hitBytes = Math.max(hitBytes, commonPrefixBytes(bodies[j], body));
    }
    return {
      index,
      bytes,
      estTokens: estimateTokens(bytes),
      hitBytes,
      hitEstTokens: estimateTokens(hitBytes),
      hitRatio: bytes === 0 ? 0 : hitBytes / bytes,
    };
  });
  const pairs = [];
  for (let i = 1; i < bodies.length; i++) {
    const common = commonPrefixBytes(bodies[i - 1], bodies[i]);
    pairs.push({
      from: i - 1,
      to: i,
      commonBytes: common,
      prevBytes: requests[i - 1].bytes,
      nextBytes: requests[i].bytes,
      // True append-only growth: previous body is a strict prefix.
      appendOnly: common === requests[i - 1].bytes && requests[i].bytes > common,
      divergenceAt: common < Math.min(requests[i - 1].bytes, requests[i].bytes) ? common : null,
      prevSnippet: snippetAround(bodies[i - 1], common),
      nextSnippet: snippetAround(bodies[i], common),
    });
  }
  const sum = (rows, key) => rows.reduce((acc, r) => acc + r[key], 0);
  const ratio = (rows) => {
    const total = sum(rows, "estTokens");
    return total === 0 ? 0 : sum(rows, "hitEstTokens") / total;
  };
  return {
    requests,
    pairs,
    cumulative: {
      hitEstTokens: sum(requests, "hitEstTokens"),
      totalEstTokens: sum(requests, "estTokens"),
      ratio: ratio(requests),
    },
    // Hit ratio over requests from `fromIndex` onward (gate: turns 5-20).
    ratioFrom: (fromIndex) => ratio(requests.slice(fromIndex)),
  };
}

/**
 * Canonical prompt serialization: system, then tools, then history.
 * Chat providers do not cache raw JSON bytes; they render messages
 * and tools into a token sequence, conventionally with tool
 * definitions in the head. The fork's wire JSON puts `tools` AFTER
 * `messages`, so raw-body prefix is a pessimistic lower bound: every
 * turn diverges where history grows, and the unchanged tool block
 * after that point counts as a miss. Canonical order is the better
 * proxy for provider prefix caching. Report both, never just one.
 */
export function canonicalBody(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
  const [system, ...history] = messages;
  return JSON.stringify([parsed.model ?? null, system ?? null, tools, ...history]);
}

/** Structural facts about one parsed request body, for cause-hunting. */
export function describeBody(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { parseable: false };
  }
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
  const system = messages.find((m) => m && m.role === "system");
  const systemText = typeof system?.content === "string" ? system.content : JSON.stringify(system?.content ?? "");
  return {
    parseable: true,
    model: parsed.model ?? null,
    messageCount: messages.length,
    roles: messages.map((m) => m?.role ?? "?"),
    toolNames: tools.map((t) => t?.function?.name ?? t?.name ?? "?"),
    systemBytes: Buffer.byteLength(systemText, "utf8"),
    systemHash: createHash("sha256").update(systemText).digest("hex").slice(0, 12),
    topLevelKeys: Object.keys(parsed),
  };
}

// ---------- mock provider ----------

function sseChunk(model, delta, finishReason) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function sseUsage(model) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: [],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  })}\n\n`;
}

/**
 * Mock OpenAI-compatible chat provider. Captures every raw body.
 * Behaviour: auxiliary requests (no tools, e.g. title generation) get
 * plain text. Main requests get one `execute` tool call editing
 * hello.txt (appending `line<N>` for turn N); once the tool result
 * for that call is in history, the next main request gets final text.
 */
export function createMockProvider(captured) {
  let pendingCallId = null;
  let pendingTurn = null;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      captured.push({ url: req.url, raw });
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        // fall through with empty body; still answer something valid
      }
      const model = body.model ?? "mock-1";
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const tools = Array.isArray(body.tools) ? body.tools : [];
      res.writeHead(200, { "content-type": "text/event-stream" });

      const toolResultArrived =
        pendingCallId !== null &&
        messages.some((m) => m?.role === "tool" && m?.tool_call_id === pendingCallId);

      if (tools.length === 0 || body.tool_choice === "none") {
        res.end(sseChunk(model, { role: "assistant", content: "Cache harness session" }, null) +
          sseChunk(model, {}, "stop") + sseUsage(model) + "data: [DONE]\n\n");
        return;
      }
      if (toolResultArrived) {
        const turn = pendingTurn;
        pendingCallId = null;
        pendingTurn = null;
        res.end(sseChunk(model, { role: "assistant", content: `Edited hello.txt for turn ${turn}.` }, null) +
          sseChunk(model, {}, "stop") + sseUsage(model) + "data: [DONE]\n\n");
        return;
      }
      const userTexts = messages
        .filter((m) => m?.role === "user")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")));
      const match = userTexts.join("\n").match(/turn (\d+)/gi);
      const turn = match ? Number(match[match.length - 1].match(/\d+/)[0]) : 1;
      pendingTurn = turn;
      pendingCallId = `call_turn${turn}`;
      const code =
        `return await tools.edit({path:"hello.txt",` +
        `oldString:${JSON.stringify(`line${turn - 1}`)},` +
        `newString:${JSON.stringify(`line${turn - 1}\nline${turn}`)}})`;
      const delta = {
        role: "assistant",
        tool_calls: [{
          index: 0,
          id: pendingCallId,
          type: "function",
          function: { name: "execute", arguments: JSON.stringify({ code }) },
        }],
      };
      res.end(sseChunk(model, delta, null) +
        sseChunk(model, {}, "tool_calls") + sseUsage(model) + "data: [DONE]\n\n");
    });
  });
  return server;
}

// ---------- harness run (manual; needs bun + upstream deps) ----------

function runBuskerTurn({ buskerBin, projectDir, homeDir, turn, sessionId, timeoutMs }) {
  return new Promise((resolve) => {
    const prompt = `Turn ${turn}: edit hello.txt, append line${turn} after line${turn - 1}.`;
    const child = spawn(
      process.execPath,
      [buskerBin, "run", "--standalone", "--auto", "--model", "mock/mock-1",
        "--session", sessionId, prompt],
      {
        cwd: projectDir,
        env: {
          ...process.env,
          HOME: homeDir,
          XDG_CACHE_HOME: join(homeDir, ".cache"),
          XDG_DATA_HOME: join(homeDir, ".local", "share"),
          XDG_CONFIG_HOME: join(homeDir, ".config"),
          // Dummy values only: the mock ignores auth, and no real key
          // may leak into a harness run.
          OPENCODE_API_KEY: "",
          ANTHROPIC_API_KEY: "",
          OPENAI_API_KEY: "",
          GOOGLE_API_KEY: "",
          DEEPSEEK_API_KEY: "",
          OPENROUTER_API_KEY: "",
        },
        detached: process.platform !== "win32",
      },
    );
    let out = "";
    const started = Date.now();
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ turn, exit: status, ms: Date.now() - started, outputTail: out.slice(-2000) });
    });
  });
}

export function parseHarnessArgs(args) {
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const turns = value("--turns");
  return {
    turns: turns === undefined ? 6 : Number(turns),
    keep: args.includes("--keep") || value("--root") !== undefined,
    root: value("--root"),
    json: args.includes("--json"),
  };
}

export async function runHarness({ turns = 6, keep = false, timeoutMs = 180_000, root: rootArg } = {}) {
  const here = dirname(fileURLToPath(import.meta.url)); // cli/scripts
  const buskerBin = join(here, "..", "bin", "busker.js");
  const root = rootArg ?? mkdtempSync(join(tmpdir(), "busker-cache-harness-"));
  const projectDir = join(root, "project");
  const homeDir = join(root, "home");
  const captured = [];
  const server = createMockProvider(captured);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(join(projectDir, "hello.txt"), "line0\n");
    writeFileSync(join(projectDir, "opencode.json"), JSON.stringify({
      provider: {
        mock: {
          npm: "@opencode/ai/providers/openai-compatible",
          name: "Mock",
          options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "mock-dummy-not-a-key" },
          models: { "mock-1": { name: "Mock 1" } },
        },
      },
    }, null, 2));

    const sessionId = "ses_busker_cache_harness";
    const turnResults = [];
    for (let turn = 1; turn <= turns; turn++) {
      turnResults.push(await runBuskerTurn({ buskerBin, projectDir, homeDir, turn, sessionId, timeoutMs }));
    }
    const finalFile = readFileSync(join(projectDir, "hello.txt"), "utf8");

    const described = captured.map((c) => ({ url: c.url, ...describeBody(c.raw) }));
    const mainIdx = described
      .map((d, i) => (d.toolNames?.length > 0 ? i : -1))
      .filter((i) => i >= 0);
    const mainBodies = mainIdx.map((i) => captured[i].raw);
    const analysis = analyzeBodies(mainBodies);
    const canonical = analyzeBodies(mainBodies.map(canonicalBody));
    return {
      turns,
      turnResults,
      finalFile,
      totalRequests: captured.length,
      mainRequests: mainBodies.length,
      auxiliaryRequests: captured.length - mainBodies.length,
      described,
      analysis: {
        requests: analysis.requests,
        pairs: analysis.pairs,
        cumulative: analysis.cumulative,
        // Gate analogue: main requests from the 5th turn's first
        // request onward. Each turn is 2 main requests (tool call +
        // post-result), so turn 5 starts at main index 8 when the
        // script runs clean; report the slice actually used.
        ratioFromMainIndex8: analysis.ratioFrom(8),
      },
      gate: measurePrefixCache(mainBodies.map(canonicalBody)),
      canonicalAnalysis: {
        requests: canonical.requests,
        pairs: canonical.pairs,
        cumulative: canonical.cumulative,
        ratioFromMainIndex8: canonical.ratioFrom(8),
      },
      workDir: keep ? root : null,
    };
  } finally {
    server.close();
    if (!keep) rmSync(root, { recursive: true, force: true });
  }
}

function printReport(report) {
  const pct = (r) => `${(r * 100).toFixed(1)}%`;
  console.log(`turns: ${report.turns}, requests captured: ${report.totalRequests} ` +
    `(main ${report.mainRequests}, auxiliary ${report.auxiliaryRequests})`);
  for (const t of report.turnResults) {
    console.log(`  turn ${t.turn}: exit ${t.exit}, ${(t.ms / 1000).toFixed(1)}s`);
  }
  console.log(`final hello.txt: ${JSON.stringify(report.finalFile)}`);
  console.log("main requests (bytes exact, tokens = bytes/4 estimate):");
  for (const r of report.analysis.requests) {
    console.log(`  #${r.index}: ${r.bytes} B (~${r.estTokens} tok), ` +
      `prefix hit ${r.hitBytes} B (${pct(r.hitRatio)})`);
  }
  for (const p of report.analysis.pairs) {
    console.log(`  pair ${p.from}->${p.to}: common prefix ${p.commonBytes} B, ` +
      (p.appendOnly ? "append-only" : `diverges at byte ${p.divergenceAt}`));
    if (!p.appendOnly && p.divergenceAt !== null) {
      console.log(`    prev: ...${JSON.stringify(p.prevSnippet)}`);
      console.log(`    next: ...${JSON.stringify(p.nextSnippet)}`);
    }
  }
  const c = report.analysis.cumulative;
  console.log(`simulated exact-prefix hit ratio, cumulative incl. cold: ` +
    `${pct(c.ratio)} (~${c.hitEstTokens}/~${c.totalEstTokens} tok)`);
  console.log(`simulated hit ratio from main request #8 (turn 5) onward: ` +
    pct(report.analysis.ratioFromMainIndex8));
  const cc = report.canonicalAnalysis.cumulative;
  console.log(`canonical (system+tools+history) cumulative incl. cold: ${pct(cc.ratio)} ` +
    `(~${cc.hitEstTokens}/~${cc.totalEstTokens} tok); from #8 onward: ` +
    pct(report.canonicalAnalysis.ratioFromMainIndex8));
  for (const r of report.canonicalAnalysis.requests) {
    console.log(`  canonical #${r.index}: ${r.bytes} B, prefix hit ${r.hitBytes} B (${pct(r.hitRatio)})`);
  }
  const g = report.gate;
  console.log(`B-018 measured gate (canonical, entries 1-20 / 5-20): ${g.status.toUpperCase()} ` +
    `cumulative ${pct(g.cumulative ?? 0)} (>=90%), steady ${pct(g.steady ?? 0)} (>=95%), ` +
    `divergences ${g.divergences}`);
  const systems = new Set(report.described.filter((d) => d.toolNames?.length).map((d) => d.systemHash));
  const toolOrders = new Set(report.described.filter((d) => d.toolNames?.length).map((d) => d.toolNames.join(",")));
  console.log(`distinct system-prompt hashes (main): ${systems.size} (${[...systems].join(", ")}); ` +
    `distinct tool orders (main): ${toolOrders.size}`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const options = parseHarnessArgs(process.argv.slice(2));
  const report = await runHarness(options);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
  const failed = report.turnResults.some((t) => t.exit !== 0);
  process.exit(failed ? 1 : 0);
}
