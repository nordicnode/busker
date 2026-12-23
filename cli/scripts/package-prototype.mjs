// Packaging/startup prototype (2026-12-23): can the fork ship as one
// compiled binary instead of bun + ~1.2 GB of upstream node_modules,
// and how much faster does it boot?
//
//   node cli/scripts/package-prototype.mjs [--runs 3] [--no-mock]
//       [--skip-build --binary <path>] [--out <dir>] [--json] [--keep]
//
// It builds the fork with upstream's own compile script
// (cli/upstream/packages/cli/script/build.ts --single --skip-install
// --skip-web-ui --skip-ripgrep: host target only, no network installs,
// no web UI archive, no ripgrep download — rg must be on PATH at
// runtime, as with --skip-ripgrep upstream), then measures, with a
// fresh HOME per run and load noted in the report:
//   1. `--version` wall time, current (bun + fork-entry.mjs) vs
//      compiled binary, alternating order to spread load noise.
//   2. One mock-provider `run --standalone --auto` turn each (the
//      cache-harness mock, 127.0.0.1 only, dummy key, no spend):
//      time to first provider request, first output, exit, and
//      whether hello.txt was actually edited.
//   3. Sizes: compiled binary vs upstream node_modules (du -sb).
//
// MANUAL, not CI: needs bun plus upstream deps installed
// (`bun install --filter @opencode/cli` in cli/upstream), which CI
// does not install. CI runs the pure-helper unit tests
// (cli/test/package-prototype.test.mjs).
//
// Prototype only: no distribution, and the compiled binary is plain
// upstream — the overlay defaults (autoupdate/models-fetch off,
// OPENCODE_API_KEY stripped, heartbeat, rebrand) do NOT apply unless
// the overlay wrapper spawns it or they are baked in. This script
// sets the disable flags explicitly for both sides. Measured
// numbers live in cli/README.md (packaging section).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMockProvider } from "./cache-harness.mjs";

// ---------- pure helpers (unit-tested) ----------

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return "unknown";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** Summarise timed runs: count, median, min, max of ms values. */
export function summarizeRuns(runs) {
  const ms = runs.map((r) => r.ms).filter((v) => typeof v === "number");
  return {
    count: runs.length,
    exits: runs.map((r) => r.exit),
    medianMs: median(ms),
    minMs: ms.length ? Math.min(...ms) : null,
    maxMs: ms.length ? Math.max(...ms) : null,
  };
}

/** Speedup of compiled vs current by median; null if either missing. */
export function speedup(currentMedianMs, compiledMedianMs) {
  if (!currentMedianMs || !compiledMedianMs) return null;
  return currentMedianMs / compiledMedianMs;
}

export function parseArgs(argv) {
  const out = { runs: 3, mock: true, skipBuild: false, binary: null, out: null, json: false, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--runs") out.runs = Math.max(1, Number(argv[++i]) || 3);
    else if (arg === "--no-mock") out.mock = false;
    else if (arg === "--skip-build") out.skipBuild = true;
    else if (arg === "--binary") out.binary = argv[++i] ?? null;
    else if (arg === "--out") out.out = argv[++i] ?? null;
    else if (arg === "--json") out.json = true;
    else if (arg === "--keep") out.keep = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.skipBuild && !out.binary) throw new Error("--skip-build needs --binary <path>");
  return out;
}

// ---------- measurement (manual; needs bun + upstream deps) ----------

const here = dirname(fileURLToPath(import.meta.url)); // cli/scripts
const cliDir = join(here, "..");
const upstreamCli = join(cliDir, "upstream", "packages", "cli");
const forkEntry = join(cliDir, "src", "busker", "fork-entry.mjs");
const buskerBin = join(cliDir, "bin", "busker.js");

function cleanEnv(homeDir) {
  const env = {
    ...process.env,
    HOME: homeDir,
    XDG_CACHE_HOME: join(homeDir, ".cache"),
    XDG_DATA_HOME: join(homeDir, ".local", "share"),
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    // Overlay defaults, set explicitly for both sides: the compiled
    // binary does not go through forkEnv().
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    // Heartbeat stderr would count as "first output" for current only.
    BUSKER_HEARTBEAT_MS: "0",
  };
  // No real key may leak into a prototype run; the mock ignores auth.
  for (const key of Object.keys(env)) {
    if (key.endsWith("_API_KEY") || key === "OPENCODE_API_KEY") delete env[key];
  }
  return env;
}

/**
 * Spawn, timing first output chunk and exit. `watch` is an optional
 * () => boolean polled every 25 ms; first true time is reported as
 * watchMs (used for first mock-provider request).
 */
function timedSpawn(command, args, { cwd, env, timeoutMs = 300_000, watch = null }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, { cwd, env, detached: process.platform !== "win32" });
    let out = "";
    let firstOutputMs = null;
    let watchMs = null;
    const onData = (d) => {
      if (firstOutputMs === null) firstOutputMs = Date.now() - started;
      out += d;
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const poll = watch
      ? setInterval(() => {
          if (watchMs === null && watch()) watchMs = Date.now() - started;
        }, 25)
      : null;
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      resolve({ exit: null, error: String(error), ms: Date.now() - started, firstOutputMs, watchMs, outputTail: out.slice(-2000) });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      resolve({ exit: status, ms: Date.now() - started, firstOutputMs, watchMs, outputTail: out.slice(-2000) });
    });
  });
}

async function buildBinary(outDir) {
  const started = Date.now();
  const result = await timedSpawn(
    "bun",
    ["run", "script/build.ts", "--single", "--skip-install", "--skip-web-ui", "--skip-ripgrep", `--outdir=${outDir}`],
    { cwd: upstreamCli, env: process.env, timeoutMs: 900_000 },
  );
  if (result.exit !== 0) {
    throw new Error(`upstream build failed (exit ${result.exit}):\n${result.outputTail}`);
  }
  // build.ts writes <outdir>/cli-<os>-<arch>/bin/opencode[.exe]
  const { readdirSync } = await import("node:fs");
  for (const entry of readdirSync(outDir)) {
    for (const name of ["opencode", "opencode.exe"]) {
      const candidate = join(outDir, entry, "bin", name);
      if (existsSync(candidate)) return { binary: candidate, buildMs: Date.now() - started };
    }
  }
  throw new Error(`build succeeded but no binary found under ${outDir}`);
}

function dirBytes(path) {
  return new Promise((resolve) => {
    // Trailing slash: follow the argument itself if it is a symlink
    // (worktree checkouts symlink node_modules), without -L's
    // double-counting of every link inside.
    const child = spawn("du", ["-sb", `${path}/`]);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => resolve(null));
    child.on("close", (status) => {
      const bytes = Number(out.split(/\s+/)[0]);
      resolve(status === 0 && Number.isFinite(bytes) ? bytes : null);
    });
  });
}

async function mockTurn({ label, command, argsPrefix, root, port, captured }) {
  const projectDir = join(root, `${label}-project`);
  const homeDir = join(root, `${label}-home`);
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
  const before = captured.length;
  const result = await timedSpawn(
    command,
    [...argsPrefix, "run", "--standalone", "--auto", "--model", "mock/mock-1",
      "Turn 1: edit hello.txt, append line1 after line0."],
    {
      cwd: projectDir,
      env: cleanEnv(homeDir),
      timeoutMs: 600_000,
      watch: () => captured.length > before,
    },
  );
  let finalFile = null;
  try {
    finalFile = readFileSync(join(projectDir, "hello.txt"), "utf8");
  } catch {
    // reported as null; exit/outputTail carry the failure
  }
  return {
    label,
    exit: result.exit,
    ms: result.ms,
    firstRequestMs: result.watchMs,
    firstOutputMs: result.firstOutputMs,
    requests: captured.length - before,
    edited: finalFile === "line0\nline1\n",
    finalFile,
    outputTail: result.outputTail,
  };
}

export async function runPrototype(options) {
  const root = mkdtempSync(join(tmpdir(), "busker-package-prototype-"));
  const loadavg = () => {
    try {
      return readFileSync("/proc/loadavg", "utf8").trim().split(/\s+/).slice(0, 3).join(" ");
    } catch {
      return "unknown";
    }
  };
  try {
    let binary = options.binary;
    let buildMs = null;
    if (!options.skipBuild) {
      // Default under cli/dist (gitignored), not tmpdir: the binary is
      // ~235 MB and a small tmpfs /tmp fills mid-build (ENOSPC hit
      // 2026-12-23 on a 512 MB tmpfs).
      const outDir = options.out ?? join(cliDir, "dist", "package-prototype");
      ({ binary, buildMs } = await buildBinary(outDir));
    }
    const binaryBytes = statSync(binary).size;
    const nodeModulesBytes = await dirBytes(join(cliDir, "upstream", "node_modules"));

    // --version, alternating sides, fresh HOME each run.
    const version = { current: [], compiled: [] };
    for (let i = 0; i < options.runs; i++) {
      const sides = i % 2 === 0 ? ["current", "compiled"] : ["compiled", "current"];
      for (const side of sides) {
        const homeDir = join(root, `version-${side}-${i}`);
        mkdirSync(homeDir, { recursive: true });
        const result = side === "current"
          ? await timedSpawn("bun", [forkEntry, "--version"], { cwd: root, env: cleanEnv(homeDir), timeoutMs: 180_000 })
          : await timedSpawn(binary, ["--version"], { cwd: root, env: cleanEnv(homeDir), timeoutMs: 180_000 });
        version[side].push({ exit: result.exit, ms: result.ms, output: result.outputTail.trim().split("\n").pop() });
      }
    }

    let mock = null;
    if (options.mock) {
      const captured = [];
      const server = createMockProvider(captured);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      try {
        const current = await mockTurn({
          label: "current", command: process.execPath, argsPrefix: [buskerBin], root, port, captured,
        });
        const compiled = await mockTurn({
          label: "compiled", command: binary, argsPrefix: [], root, port, captured,
        });
        mock = { current, compiled };
      } finally {
        server.close();
      }
    }

    return {
      binary,
      buildMs,
      binaryBytes,
      nodeModulesBytes,
      loadavg: loadavg(),
      version: {
        current: { runs: version.current, ...summarizeRuns(version.current) },
        compiled: { runs: version.compiled, ...summarizeRuns(version.compiled) },
        speedup: speedup(median(version.current.map((r) => r.ms)), median(version.compiled.map((r) => r.ms))),
      },
      mock,
      workDir: options.keep ? root : null,
    };
  } finally {
    if (!options.keep) rmSync(root, { recursive: true, force: true });
  }
}

function printReport(report) {
  const secs = (ms) => (ms === null || ms === undefined ? "n/a" : `${(ms / 1000).toFixed(2)}s`);
  console.log(`loadavg at end: ${report.loadavg}`);
  if (report.buildMs !== null) console.log(`build: ${secs(report.buildMs)} -> ${report.binary}`);
  console.log(`compiled binary: ${formatBytes(report.binaryBytes)} (${report.binaryBytes} B)`);
  console.log(`upstream node_modules: ${formatBytes(report.nodeModulesBytes)}` +
    (report.nodeModulesBytes ? ` (${report.nodeModulesBytes} B)` : ""));
  for (const side of ["current", "compiled"]) {
    const v = report.version[side];
    console.log(`--version ${side}: median ${secs(v.medianMs)} ` +
      `(min ${secs(v.minMs)}, max ${secs(v.maxMs)}, exits ${v.exits.join(",")}, ` +
      `output ${JSON.stringify(v.runs[0]?.output)})`);
  }
  if (report.version.speedup) {
    console.log(`--version speedup (median): ${report.version.speedup.toFixed(1)}x`);
  }
  if (report.mock) {
    for (const side of ["current", "compiled"]) {
      const m = report.mock[side];
      console.log(`mock turn ${side}: exit ${m.exit}, total ${secs(m.ms)}, ` +
        `first request ${secs(m.firstRequestMs)}, first output ${secs(m.firstOutputMs)}, ` +
        `requests ${m.requests}, edited hello.txt: ${m.edited}`);
      if (!m.edited) console.log(`  output tail: ${JSON.stringify(m.outputTail.slice(-500))}`);
    }
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const options = parseArgs(process.argv.slice(2));
  const report = await runPrototype(options);
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  const failed =
    report.version.current.exits.some((e) => e !== 0) ||
    report.version.compiled.exits.some((e) => e !== 0) ||
    (report.mock && (!report.mock.current.edited || !report.mock.compiled.edited));
  process.exit(failed ? 1 : 0);
}
