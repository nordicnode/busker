// Busker CLI — B-002 first runnable slice.
//
// Honest scope: this is NOT yet the OpenCode fork. It is the smallest
// runnable BYOK-first shell (`busker --version`, `doctor`, `godot`) so
// the launch wedge exists as code, not docs, while the fork import is
// done properly. See cli/README.md for the exact next fork step.
//
// BYOK rules (plan B-033): direct CLI-to-provider only, no pooling,
// key never printed/logged/sent to Busker. Anthropic + DeepSeek are
// included for direct user-key use: terms risk is Busker reselling
// access, not a user plugging their own key straight to the provider
// (as plain OpenCode allows). Legal re-check pending (2026-12-23);
// Fireworks/unpaid Busker-routed routes remain excluded.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  FIRST_RUN_NOTICE,
  detectGodotProject,
  FORK_COMMANDS,
  UPSTREAM_PIN,
  forkReadiness,
  isPrewarmed,
  markPrewarmed,
} from "./busker/fork-light.mjs";
import { join } from "node:path";
import { BUN_INSTALL_URL, findBun, formatRuntimeStatus, runtimeStatus } from "./busker/runtime.mjs";
// overlay.mjs (usage), route-pin.mjs (doctor cache gate) and
// fork.mjs (spawn/env-scrub/route-pin graph, ~68KB with deps) are
// imported lazily inside the commands that need them:
// --version/--help/doctor/godot are the hot startup path and
// should not pay to parse them before printing anything.

export const VERSION = "0.1.0";

export const BYOK_PROVIDERS = [
  { id: "anthropic", env: "ANTHROPIC_API_KEY", label: "Anthropic (direct user key)" },
  { id: "deepseek", env: "DEEPSEEK_API_KEY", label: "DeepSeek (direct user key)" },
  { id: "openai", env: "OPENAI_API_KEY", label: "OpenAI (paid)" },
  // Aliases: AI Studio exports GEMINI_API_KEY, the AI SDK reads
  // GOOGLE_GENERATIVE_AI_API_KEY; forkEnv maps either onto
  // GOOGLE_API_KEY, so doctor must count them as configured.
  { id: "google", env: "GOOGLE_API_KEY", aliases: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"], label: "Google (paid)" },
  { id: "openrouter", env: "OPENROUTER_API_KEY", label: "OpenRouter (pinned routes + free models)" },
  // Free model catalog (ADR-0010): NVIDIA's hosted API is meant for
  // prototyping/evaluation; the user's own key, direct.
  { id: "nvidia", env: "NVIDIA_API_KEY", label: "NVIDIA NIM (free models, prototyping)" },
];

export function byokStatus(env = process.env) {
  return BYOK_PROVIDERS.map((p) => ({
    ...p,
    // Presence only. The key value is never returned, printed or logged.
    configured: [p.env, ...(p.aliases ?? [])].some(
      (name) => typeof env[name] === "string" && env[name].trim().length > 0,
    ),
  }));
}

export { detectGodotProject };

const COMMAND_USAGE = {
  doctor: "Usage: busker doctor — Node/Bun, BYOK key presence (names only), Godot detection, fork state, backend kill/pool/promo/provider + abuse-limits status (no values shown).",
  prewarm: "Usage: busker prewarm [--model provider/model] — pay first-run fork bootstrap cost up front.",
  godot: "Usage: busker godot — Godot launch-wedge pack status for this directory (or a parent project).",
  usage: "Usage: busker usage — tier / daily pool / your share from the backend (BUSKER_API_URL).",
  agent: "Usage: busker agent --mode promo --promo-opt-in [--attach path]... <msg> | busker agent --mode paid --max-cost-usd-micros <n> <msg> | busker agent --mode <promo|paid> --tool-results <file.json> | busker agent --mode <promo|paid> --execute-pending | busker agent --mode <promo|paid> --compact [--session id] [--new-session] [--json] [--execute-tools] [--approve-tools] [--max-tool-steps <1-32>] — sponsored server-owned agent turn(s) (system prompt/tools/model are the server's; signed transcript persists locally). --execute-tools runs read-only tool calls locally and continues; write/edit/patch/shell also need --approve-tools. --compact asks the server to replace a long signed transcript with a summary epoch (promo opt-in / paid ceiling still apply).",
  config: "Usage: busker config [show | set-model provider/model | clear-model | block-stealth on|off] — persisted non-secret preferences (default BYOK route, stealth free models). Keys are never stored.",
  run: "Usage: busker run [--model provider/model] <msg> — agent run via the OpenCode fork (BYOK).",
  mini: "Usage: busker mini — interactive TUI via the OpenCode fork.",
};

export async function run(argv, { env = process.env, cwd = process.cwd(), out = console.log, err = console.error, fork = null, fetchFn = fetch, readiness = null } = {}) {
  // Resolve the real fork spawner only on first spawn; injected
  // forks (tests) never trigger the heavy import.
  const spawnFork = async (...args) => (fork ?? (await import("./busker/fork.mjs")).runFork)(...args);
  const [cmd, ...rest] = argv;
  const wantsHelp = rest[0] === "--help" || rest[0] === "-h" || rest[0] === "help";
  // Fork readiness gate: a clean checkout has upstream source but no
  // node_modules, and the first run used to die inside bun with a raw
  // module-not-found. Fail fast with the exact fix instead. Injected
  // forks (tests) skip the gate unless readiness is passed explicitly.
  const forkState = () => readiness ?? (!fork ? forkReadiness() : { ready: true });
  const forkGate = () => {
    const state = forkState();
    if (state.ready) return true;
    if (!state.installed) {
      out("OpenCode fork not installed: cli/upstream missing. See cli/README.md.");
    } else {
      out("Busker fork dependencies are not installed yet, so the agent cannot start.");
      // The fix itself needs bun; telling a user without it to run
      // `bun install` just moves the failure to "command not found".
      if (!findBun(env)) out(`Bun is not on your PATH yet — install it first: ${BUN_INSTALL_URL}`);
      out(`Install them once:  ${state.fix}`);
      out("Then run `busker prewarm` to pay the first-run bootstrap cost up front.");
    }
    return false;
  };
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    out(`busker ${VERSION} (opencode fork ${UPSTREAM_PIN.slice(0, 7)})`);
    return 0;
  }
  if (FORK_COMMANDS.includes(cmd)) {
    // `busker run --help` before deps are installed used to get the
    // install gate instead of help. When the fork can start, its own
    // full help wins (pass through); when it cannot, print the
    // overlay usage plus the gate fix and exit 0 like any --help.
    if (wantsHelp && !forkState().ready) {
      out(COMMAND_USAGE[cmd] ?? `Usage: busker ${cmd} — OpenCode fork command (BYOK overlay).`);
      forkGate();
      return 0;
    }
    if (!forkGate()) return 1;
    // Overlay session in fork chrome (fork-chrome.mjs): constructed
    // and asked to render on every fork invocation, serving hard-
    // disabled, so nothing prints and no env flag can enable it.
    // Lazily imported (hot startup path) and failure-isolated:
    // chrome must never block the BYOK run it decorates.
    try {
      const { createForkChrome } = await import("./busker/fork-chrome.mjs");
      createForkChrome({
        argv,
        env,
        width: process.stderr.columns ??
          (Number.parseInt(env.COLUMNS, 10) || undefined),
        write: (row) => err(row),
      }).renderOnce();
    } catch { /* inert chrome; the fork run proceeds regardless */ }
    if (!isPrewarmed(env)) err(FIRST_RUN_NOTICE);
    // Free model catalog (ADR-0010): refresh the cached list when it
    // is older than 6 hours (short timeout; cache, then the bundled
    // snapshot, otherwise), and warn before a stealth model is used.
    // Real fork only (injected test forks never touch the network)
    // and failure-isolated: the catalog never blocks a BYOK run.
    let forkArgv = argv;
    if (!fork) {
      try {
        const { freeModelsPreflight } = await import("./busker/free-models-cli.mjs");
        forkArgv = (await freeModelsPreflight({ argv, env, fetchFn, err })).argv ?? argv;
      } catch { /* catalog extras off; the run proceeds */ }
    }
    const code = await spawnFork(forkArgv, { env, cwd });
    if (code === null) {
      out("OpenCode fork not installed: cli/upstream missing. See cli/README.md.");
      return 1;
    }
    if (code === 0) markPrewarmed(env);
    return code;
  }
  if (cmd === "agent") {
    // Sponsored server-owned agent turn (plan 6.5): the Worker owns
    // the system prompt, tool manifest and model; the CLI sends
    // only the turn envelope and persists the signed transcript.
    // BYOK never goes through here (fork run is CLI-direct).
    if (wantsHelp) { out(COMMAND_USAGE.agent); return 0; }
    const {
      defaultAgentSessionId,
      parseAgentArgs,
      readAgentAttachments,
      readToolResultsFile,
      runServerAgentTurn,
      safeTerminalText,
    } = await import("./busker/server-agent.mjs");
    const parsed = parseAgentArgs(rest);
    if (!parsed.ok) { out(COMMAND_USAGE.agent); return 1; }
    const options = parsed.options;
    let input = null;
    if (options.executePending) {
      input = null;
    } else if (options.compact) {
      input = { type: "compact" };
    } else if (options.toolResultsPath !== null) {
      const results = readToolResultsFile(options.toolResultsPath, cwd);
      if (!results.ok) {
        err("busker: tool results file is unreadable or invalid; nothing was sent.");
        return 1;
      }
      input = results.input;
    } else {
      const attached = readAgentAttachments(options.attachments, cwd);
      if (!attached.ok) {
        err("busker: an attachment was refused (project text files only; credential files and paths outside the project never attach). Nothing was sent.");
        return 1;
      }
      input = {
        type: "user_message",
        content: options.message,
        ...(attached.attachments.length > 0
          ? { attachments: attached.attachments }
          : {}),
      };
    }
    if (options.mode === "promo" && options.promoOptIn) {
      const { PROMO_BADGE } = await import("./busker/badge-ack.mjs");
      err(PROMO_BADGE);
    }
    const sessionId = options.sessionId ?? defaultAgentSessionId(cwd);
    if (!options.executeTools) {
      const result = await runServerAgentTurn({
        env,
        fetchFn,
        cwd,
        sessionId,
        mode: options.mode,
        maxCostUsdMicros: options.maxCostUsdMicros,
        promoOptIn: options.promoOptIn,
        input,
        newSession: options.newSession,
      });
      if (!result.ok) {
        err(`busker: ${result.message}`);
        return 1;
      }
      if (options.json) {
        out(JSON.stringify({
          status: "ok",
          session_id: result.sessionId,
          mode: result.mode,
          model: result.model,
          provider: result.provider,
          cost_usd_micros: result.costUsdMicros,
          badge: result.badge,
          completion: result.completion,
          ...(result.compaction ? { compaction: result.compaction } : {}),
          history_length: result.historyLength,
          state_saved: result.stateSaved,
        }));
      } else {
        const text = safeTerminalText(result.completion.content);
        if (text) out(text);
        if (result.compaction) {
          err(
            `Session compacted: epoch=${result.compaction.epoch} ` +
            `items ${result.compaction.history_items_before} -> ` +
            `${result.compaction.history_items_after}, chars ` +
            `${result.compaction.history_chars_before} -> ` +
            `${result.compaction.history_chars_after}.`,
          );
        }
        for (const call of result.toolCalls) {
          err(`Tool call pending: ${call.name} ${call.id} ${safeTerminalText(call.arguments, 4096)}`);
        }
        if (result.toolCalls.length > 0) {
          err(
            "Run them locally with --execute-tools (write/edit/patch/shell also need --approve-tools) " +
            `via --execute-pending, or answer every pending call exactly once with --tool-results <file.json> (same --session ${result.sessionId} if you set one).`,
          );
        }
        err(
          `Busker agent: mode=${result.mode}` +
          `${result.model ? ` model=${safeTerminalText(result.model, 256)}` : ""}` +
          ` cost_usd_micros=${result.costUsdMicros} session=${result.sessionId}`,
        );
      }
      if (!result.stateSaved) {
        err("busker: the turn completed but the signed session state could not be saved, so this session cannot resume. Check the state directory before retrying.");
        return 1;
      }
      return 0;
    }
    // Local tool execution loop (agent-tools.mjs): pending calls run
    // inside this project directory and their results continue the
    // signed transcript until the assistant answers plain.
    const { runServerAgentLoop } = await import("./busker/agent-tools.mjs");
    const loop = await runServerAgentLoop({
      env,
      fetchFn,
      cwd,
      sessionId,
      mode: options.mode,
      maxCostUsdMicros: options.maxCostUsdMicros,
      promoOptIn: options.promoOptIn,
      input,
      executePending: options.executePending,
      approveTools: options.approveTools,
      ...(options.maxToolSteps !== undefined
        ? { maxToolSteps: options.maxToolSteps }
        : {}),
      newSession: options.newSession,
      onEvent: (event) => {
        if (event.type === "executed") {
          err(`Tool call executed: ${event.name} ${event.id}${event.is_error ? " (error)" : ""}`);
        } else if (event.type === "cached_results") {
          err("Re-sending cached tool results (not re-executing).");
        }
      },
    });
    const result = loop.result ?? null;
    if (options.json && result) {
      out(JSON.stringify({
        status: loop.ok && loop.pendingApproval.length === 0 ? "ok" : "incomplete",
        session_id: sessionId,
        mode: options.mode,
        model: result.model,
        provider: result.provider,
        cost_usd_micros: result.costUsdMicros,
        total_cost_usd_micros: loop.totalCostUsdMicros,
        badge: result.badge,
        completion: result.completion,
        history_length: result.historyLength,
        state_saved: result.stateSaved,
        executed_tool_calls: loop.executed,
        tool_steps: loop.steps,
        pending_approval: (loop.pendingApproval ?? []).map((call) => call.id),
        ...(loop.ok ? {} : { error: loop.error }),
      }));
    } else if (result) {
      const text = safeTerminalText(result.completion.content);
      if (text) out(text);
    }
    if (!loop.ok) {
      err(`busker: ${loop.message}`);
      return 1;
    }
    if (loop.pendingApproval.length > 0) {
      for (const call of loop.pending ?? loop.pendingApproval) {
        err(`Tool call pending: ${call.name} ${call.id} ${safeTerminalText(call.arguments, 4096)}`);
      }
      err(
        "Nothing in that batch ran: write/edit/patch/shell need explicit approval. " +
        `Re-run with --execute-pending --approve-tools (same --session ${sessionId} if you set one) to run them locally, ` +
        "or answer them manually with --tool-results <file.json>.",
      );
      return 1;
    }
    if (!options.json && result) {
      err(
        `Busker agent: mode=${result.mode}` +
        `${result.model ? ` model=${safeTerminalText(result.model, 256)}` : ""}` +
        ` cost_usd_micros=${loop.totalCostUsdMicros} session=${sessionId}` +
        ` tool_steps=${loop.steps}`,
      );
    }
    return 0;
  }
  if (cmd === "usage") {
    if (wantsHelp) { out(COMMAND_USAGE.usage); return 0; }
    // Tier/pool/share from the backend. JWT by env/file reference
    // only, never printed. House ad (disabled by default) renders
    // on stderr as labelled CLI chrome, separate from model output.
    const flag = (name, dflt) => {
      const i = rest.indexOf(name);
      const n = i >= 0 ? Number.parseInt(rest[i + 1], 10) : NaN;
      return Number.isInteger(n) && n >= 0 ? n : dflt;
    };
    const { fetchHouseAdLine, fetchTransparency, fetchUsage, formatUsage } =
      await import("./busker/overlay.mjs");
    const { fetchAbuseParams } = await import("./busker/abuse-params.mjs");
    const { body, error } = await fetchUsage({ env, fetchFn });
    if (error) { out(error); return 1; }
    // Public pool transparency and abuse-params status are
    // best-effort: a failed fetch must not break `busker usage`,
    // it renders as unknown. Abuse params are names/reasons only;
    // limit values are never shown.
    const [transparency, abuseParams] = await Promise.all([
      fetchTransparency({ env, fetchFn }),
      fetchAbuseParams({ env, fetchFn }),
    ]);
    out(formatUsage(
      body,
      transparency.error ? { unavailable: true } : transparency.body,
      abuseParams.error ? { unavailable: true } : abuseParams.body,
    ));
    const adLine = await fetchHouseAdLine({
      env, fetchFn, tier: body.tier,
      turnCount: flag("--turns", 0),
      viewableToday: flag("--viewable-today", 0),
      // Real terminal width: <32 hides the slot, headline truncates.
      width: process.stderr.columns ??
        (Number.parseInt(env.COLUMNS, 10) || undefined),
    });
    if (adLine) err(adLine);
    return 0;
  }
  if (cmd === "config") {
    // Persisted preferences (user-config.mjs): the default BYOK
    // route, set once instead of repeating --model every run.
    // Strict args, junk never echoed (a mistyped route may be a key).
    if (wantsHelp) { out(COMMAND_USAGE.config); return 0; }
    const { formatUserConfig, readUserConfig, writeDefaultRoute } =
      await import("./busker/user-config.mjs");
    const [sub, value, ...extra] = rest;
    if (sub === undefined || sub === "show") {
      if (value !== undefined) { out(COMMAND_USAGE.config); return 1; }
      out(formatUserConfig(readUserConfig(env)));
      return 0;
    }
    if (sub === "block-stealth") {
      // Free model catalog (ADR-0010): hide and refuse stealth
      // models (unreleased models whose prompts may be logged and
      // used for training). BUSKER_BLOCK_STEALTH=1 does the same.
      if (!["on", "off"].includes(value) || extra.length > 0) { out(COMMAND_USAGE.config); return 1; }
      const { writeBlockStealth } = await import("./busker/user-config.mjs");
      const result = writeBlockStealth(value === "on", env);
      if (!result.ok) { out(`busker: could not write config (${result.path}).`); return 1; }
      out(result.blockStealth
        ? `Stealth models: blocked (saved to ${result.path})`
        : `Stealth models: allowed, with a warning on first use (saved to ${result.path})`);
      return 0;
    }
    if (sub === "set-model" || sub === "clear-model") {
      const argsOk = sub === "set-model"
        ? typeof value === "string" && extra.length === 0
        : value === undefined;
      if (!argsOk) { out(COMMAND_USAGE.config); return 1; }
      const result = writeDefaultRoute(sub === "set-model" ? value : null, env);
      if (!result.ok) {
        out(result.error === "invalid_route"
          ? "busker: invalid route (expected provider/model); config unchanged."
          : `busker: could not write config (${result.path}).`);
        return 1;
      }
      if (result.replacedIssues.length > 0) {
        out(`Replaced invalid config (${result.replacedIssues.join(", ")}).`);
      }
      out(result.defaultRoute
        ? `Default route: ${result.defaultRoute} (saved to ${result.path})`
        : `Default route cleared (${result.path})`);
      return 0;
    }
    out(COMMAND_USAGE.config);
    return 1;
  }
  if (cmd === "prewarm") {
    // Pay the fork's first-run bootstrap/provider-install cost up
    // front instead of inside the first real task. Without --model
    // this only bootstraps (`models`); with --model provider/model it
    // also makes one tiny BYOK call from a temp dir so the provider
    // package installs too. Your key goes direct to the provider.
    if (wantsHelp) { out(COMMAND_USAGE.prewarm); return 0; }
    // Strict args: `busker prewarm --help` / junk args used to start
    // a real bootstrap (and with --model, a paid BYOK call) instead
    // of saying the invocation was wrong. Validate before the gate
    // and before any spawn; never echo the offending arg back.
    const modelIdx = rest.indexOf("--model");
    const model = modelIdx >= 0 ? rest[modelIdx + 1] : null;
    const argsOk =
      rest.length === 0 ||
      (rest.length === 2 && modelIdx === 0 && typeof model === "string");
    if (!argsOk) {
      out(COMMAND_USAGE.prewarm);
      return 1;
    }
    if (model) {
      const { normalizeRoute } = await import("./busker/route-pin.mjs");
      if (!normalizeRoute(model)) {
        out("busker: invalid --model route (expected provider/model); not starting prewarm.");
        return 1;
      }
    }
    if (!forkGate()) return 1;
    out("Prewarming the Busker fork (first-run bootstrap can take a few minutes)...");
    const code = model
      ? await spawnFork(["run", "--standalone", "--auto", "--model", model, "Reply with exactly: ok"], {
          env,
          cwd: mkdtempSync(join(tmpdir(), "busker-prewarm-")),
        })
      : await spawnFork(["models"], { env, cwd });
    if (code === null) {
      out("OpenCode fork not installed: cli/upstream missing. See cli/README.md.");
      return 1;
    }
    if (code === 0) {
      markPrewarmed(env);
      out("Prewarm complete. First real run should start without the bootstrap wait.");
    } else {
      out(`Prewarm did not complete (fork exit ${code}); first run may still be slow.`);
    }
    return code;
  }
  if (cmd === "help" && rest[0] && COMMAND_USAGE[rest[0]]) {
    out(COMMAND_USAGE[rest[0]]);
    return 0;
  }
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    out(
      [
        `busker ${VERSION} — free coding agent terminal (BYOK-first slice)`,
        "",
        "Usage:",
        "  busker --version   print version",
        "  busker doctor      BYOK key presence (names only) + Godot detection",
        "  busker prewarm     pay first-run fork bootstrap cost up front [--model provider/model]",
        "  busker godot       Godot launch-wedge pack status for this directory",
        "  busker usage       tier / daily pool / your share from the backend (BUSKER_API_URL)",
        "  busker agent       sponsored server-owned agent turn (--mode promo --promo-opt-in | --mode paid --max-cost-usd-micros <n>)",
        "  busker config      persisted default route (set-model provider/model | clear-model), block-stealth on|off",
        "  busker run <msg>   agent run via the OpenCode fork (BYOK config: cli/src/busker/fork.mjs)",
        "  busker mini        interactive TUI via the OpenCode fork",
        "",
        "BYOK: your key, direct CLI-to-provider, never pooled, never sent",
        "to Busker, no cap from us. Sponsors never see your code.",
      ].join("\n"),
    );
    return 0;
  }
  if (cmd === "doctor") {
    if (wantsHelp) { out(COMMAND_USAGE.doctor); return 0; }
    if (rest.length > 0) { out(COMMAND_USAGE.doctor); return 1; }
    for (const line of formatRuntimeStatus(runtimeStatus(env))) out(line);
    out("BYOK providers (launch allowlist; presence only, keys never shown):");
    for (const p of byokStatus(env)) {
      const names = p.aliases?.length ? `${p.env} or ${p.aliases[0]}` : p.env;
      out(`  ${p.configured ? "configured" : "not set   "}  ${p.label}  (${names})`);
    }
    const godot = detectGodotProject(cwd);
    out(godot.isGodot ? `Godot project: yes${godot.name ? ` (${godot.name})` : ""}` : "Godot project: no (no project.godot here or in a parent directory)");
    const { formatUserConfig, readUserConfig } = await import("./busker/user-config.mjs");
    out(formatUserConfig(readUserConfig(env)));
    const { doctorCacheGate, formatCacheGate } = await import("./busker/route-pin.mjs");
    out(formatCacheGate(doctorCacheGate(env)));
    const state = readiness ?? forkReadiness();
    out(
      state.ready
        ? "Fork: ready (upstream + dependencies installed)"
        : state.installed
          ? `Fork: dependencies not installed — run: ${state.fix}`
          : "Fork: not installed (cli/upstream missing)",
    );
    out(isPrewarmed(env) ? "Fork prewarm: done" : "Fork prewarm: not done (first run will be slow; run `busker prewarm`)");
    const { createForkChrome } = await import("./busker/fork-chrome.mjs");
    out(createForkChrome({ env }).statusLine());
    // Backend status from the public /v1/config, one bounded
    // fetch for both surfaces: kill/pool/promo/provider state
    // (booleans/codes/counts only, no amounts, model names or
    // provider id) and abuse-params status (names/reasons
    // only). No token sent. Best-effort: no BUSKER_API_URL, an
    // unreachable backend, or a junk payload renders "unknown"
    // and doctor still exits 0 — BYOK doctor must work offline.
    const { fetchBackendConfig, formatConfigStatus } =
      await import("./busker/config-status.mjs");
    const { formatAbuseParams } =
      await import("./busker/abuse-params.mjs");
    const config = await fetchBackendConfig({ env, fetchFn });
    for (const line of formatConfigStatus(
      config.error ? { unavailable: true } : config.body,
    )) out(line);
    let abuseParams = { unavailable: true };
    if (!config.error) {
      try {
        abuseParams = config.body.abuse_params;
      } catch {
        abuseParams = { unavailable: true };
      }
    }
    out(formatAbuseParams(abuseParams));
    if (!byokStatus(env).some((p) => p.configured)) {
      out("No BYOK key set. Set one of the env vars above to use your own provider key.");
    }
    return 0;
  }
  if (cmd === "godot") {
    if (wantsHelp) { out(COMMAND_USAGE.godot); return 0; }
    if (rest.length > 0) { out(COMMAND_USAGE.godot); return 1; }
    const godot = detectGodotProject(cwd);
    out(godot.isGodot ? `Godot project detected${godot.name ? `: ${godot.name}` : ""}` : "No project.godot in this directory or any parent.");
    if (godot.isGodot && godot.root && godot.root !== cwd) out(`Project root: ${godot.root}`);
    out("Godot pack (B-035 launch wedge): cli/godot/pack.md — GDScript guidance + headless test awareness.");
    out("Headless check: godot --headless --path . --quit (run by you; Busker never uploads your project).");
    return 0;
  }
  // Never echo argv back: a mistyped flag can carry a key value
  // (`busker --api-key=...`) and the terminal/log is not its place.
  out("Unknown command. Try: busker --help");
  return 1;
}
