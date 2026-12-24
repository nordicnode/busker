// Local execution of server-issued agent tool calls.
//
// The sponsored agent (busker-godot@1) owns its system prompt, tool
// manifest and model server-side; the calls it issues still have to
// run somewhere, and that somewhere is the user's machine, inside
// the project directory, under the user's approval rules. This
// module is that executor plus the continue-loop: execute the
// pending calls from the signed transcript, send the results as
// the next envelope turn, repeat until the assistant answers
// without tool calls or the step cap is hit.
//
// Safety shape, fail-closed throughout:
// - Read-only tools (read/glob/grep/todowrite) run only when the
//   user passed --execute-tools. Mutating tools (write/edit/patch)
//   and shell additionally need --approve-tools for this
//   invocation; a batch containing an unapproved call executes
//   NOTHING (results must answer every pending id, so partial
//   execution would strand the transcript).
// - Every path is confined to the project directory: `..` escapes,
//   absolute paths outside, symlink escapes, .git internals and
//   obvious credential files are refused. Tool arguments are
//   re-validated against the manifest schemas locally, so a junk
//   or hostile call cannot reach the filesystem unchecked.
// - Shell runs with a scrubbed environment (no provider keys, no
//   session token), a bounded timeout and bounded output, in a
//   confined workdir. Background shell is refused: the overlay
//   has no completion-notification channel to resume the session.
// - Executed results are cached privately (0600) keyed by session
//   + transcript MAC before they are sent, so if sending fails the
//   next --execute-pending re-sends the same results instead of
//   re-running mutations or shell commands.
// - Patch deletes never destroy: the file moves to a recoverable
//   Busker trash in the user's state dir (the overlay carries no
//   deletion primitive at all; see the retention source scan).
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  normalizeHistory,
  readAgentState,
  runServerAgentTurn,
  safeTerminalText,
} from "./server-agent.mjs";
import { atomicWritePrivateFile } from "./user-config.mjs";

export const READ_ONLY_TOOLS = Object.freeze(["read", "glob", "grep", "todowrite"]);
export const APPROVAL_TOOLS = Object.freeze(["write", "edit", "patch", "shell"]);
const READ_ONLY = new Set(READ_ONLY_TOOLS);
const NEEDS_APPROVAL = new Set(APPROVAL_TOOLS);

export const MAX_TOOL_STEPS_CAP = 32;
export const DEFAULT_MAX_TOOL_STEPS = 16;
const MAX_RESULT_CHARS = 100_000;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_WALK_ENTRIES = 50_000;
const MAX_SHELL_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_SHELL_TIMEOUT_MS = 120_000;
const MAX_SHELL_TIMEOUT_MS = 600_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".godot"]);
const SECRET_FILE =
  /(^\.env($|\.)|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519|ecdsa|dsa)($|\.)|^credentials($|\.)|^\.busker\.toml$)/i;

// Argument schemas mirrored from backend/src/agent/manifest.ts.
// The server already validated the call against these; validating
// again locally means the executor never trusts the wire.
const PATH_ARG = { type: "string", min: 1, max: 1024 };
const TEXT_ARG = { type: "string", max: 200_000 };
const TOOL_SCHEMAS = {
  read: {
    required: ["path"],
    properties: {
      path: PATH_ARG,
      offset: { type: "integer", min: 1, max: 10_000_000 },
      limit: { type: "integer", min: 1, max: 2000 },
    },
  },
  write: {
    required: ["path", "content"],
    properties: { path: PATH_ARG, content: TEXT_ARG },
  },
  edit: {
    required: ["path", "oldString", "newString"],
    properties: {
      path: PATH_ARG,
      oldString: { type: "string", min: 1, max: 200_000 },
      newString: TEXT_ARG,
      replaceAll: { type: "boolean" },
    },
  },
  patch: {
    required: ["patchText"],
    properties: { patchText: { type: "string", min: 1, max: 200_000 } },
  },
  glob: {
    required: ["pattern"],
    properties: {
      pattern: PATH_ARG,
      path: PATH_ARG,
      hidden: { type: "boolean" },
      limit: { type: "integer", min: 1, max: 10_000 },
    },
  },
  grep: {
    required: ["pattern"],
    properties: {
      pattern: { type: "string", min: 1, max: 4096 },
      path: PATH_ARG,
      include: PATH_ARG,
      literal: { type: "boolean" },
      caseSensitive: { type: "boolean" },
      limit: { type: "integer", min: 1, max: 10_000 },
    },
  },
  shell: {
    required: ["command"],
    properties: {
      command: { type: "string", min: 1, max: 16_384 },
      workdir: PATH_ARG,
      timeout: { type: "integer", min: 0, max: 600_000 },
      background: { type: "boolean" },
    },
  },
  todowrite: {
    required: ["todos"],
    properties: {
      todos: {
        type: "array",
        maxItems: 100,
        items: {
          type: "object",
          required: ["content", "status"],
          properties: {
            content: { type: "string", min: 1, max: 2000 },
            status: {
              type: "enum",
              values: ["pending", "in_progress", "completed", "cancelled"],
            },
          },
        },
      },
    },
  },
};

function checkArg(schema, value) {
  switch (schema.type) {
    case "string":
      return typeof value === "string" &&
        value.length >= (schema.min ?? 0) && value.length <= schema.max;
    case "integer":
      return Number.isSafeInteger(value) &&
        value >= schema.min && value <= schema.max;
    case "boolean":
      return typeof value === "boolean";
    case "enum":
      return typeof value === "string" && schema.values.includes(value);
    case "array":
      return Array.isArray(value) && value.length <= schema.maxItems &&
        value.every((item) => checkArg(schema.items, item));
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
      }
      return Object.keys(value).every((key) =>
        Object.prototype.hasOwnProperty.call(schema.properties, key)) &&
        schema.required.every((key) =>
          Object.prototype.hasOwnProperty.call(value, key)) &&
        Object.entries(schema.properties).every(([key, sub]) =>
          !Object.prototype.hasOwnProperty.call(value, key) ||
          checkArg(sub, value[key]));
    }
    default:
      return false;
  }
}

/** Parse + schema-validate one call's arguments. Null = refused. */
export function parseToolArguments(name, argumentsJson) {
  const schema = TOOL_SCHEMAS[name];
  if (!schema || typeof argumentsJson !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    return null;
  }
  if (!checkArg({ type: "object", ...schema }, parsed)) return null;
  if (name === "edit" && parsed.oldString === parsed.newString) return null;
  return parsed;
}

function boundResult(text) {
  const clean = String(text).replaceAll("\u0000", "");
  if (clean.length <= MAX_RESULT_CHARS) return clean;
  return clean.slice(0, MAX_RESULT_CHARS) +
    `\n[truncated: result exceeded ${MAX_RESULT_CHARS} chars]`;
}

function ok(call, content) {
  return { tool_call_id: call.id, content: boundResult(content) };
}

function fail(call, message) {
  return {
    tool_call_id: call.id,
    content: boundResult(`Error: ${message}`),
    is_error: true,
  };
}

/**
 * Resolve a tool path inside the project root. Returns
 * { abs, rel } or null when the path escapes, names .git, or is a
 * credential file. Existing paths are realpath-checked so a
 * symlink cannot smuggle the executor outside; a not-yet-existing
 * write target is checked through its nearest existing ancestor
 * and refused if the final component is a symlink.
 */
function confinePath(root, value, { mustExist = false } = {}) {
  if (typeof value !== "string" || value.length === 0 ||
      value.includes("\u0000")) return null;
  const abs = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const rel = relative(root, abs);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return null;
  const segments = rel === "" ? [] : rel.split(sep);
  if (segments.includes(".git")) return null;
  if (segments.length > 0 && SECRET_FILE.test(basename(abs))) return null;
  // Walk up to the nearest existing ancestor and realpath it: a
  // symlinked directory inside the project must not redirect a
  // read or write outside it.
  let probe = abs;
  const tail = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return null;
    tail.unshift(basename(probe));
    probe = parent;
  }
  let realProbe;
  try {
    realProbe = realpathSync(probe);
  } catch {
    return null;
  }
  const probeRel = relative(root, realProbe);
  if (probeRel.startsWith(`..${sep}`) || probeRel === ".." ||
      isAbsolute(probeRel)) return null;
  if (tail.length > 0 && mustExist) return null;
  const realAbs = tail.length > 0 ? join(realProbe, ...tail) : realProbe;
  if (tail.length === 0) {
    // The target itself exists: a symlink to outside was caught by
    // the realpath check above; a symlink to inside is followed
    // only for reads (mustExist), never written through.
    try {
      if (!mustExist && lstatSync(abs).isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  const realRel = relative(root, realAbs);
  return { abs: realAbs, rel: realRel === "" ? "." : realRel.split(sep).join("/") };
}

function readTextFile(abs) {
  const stat = statSync(abs);
  if (!stat.isFile()) return null;
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`file is ${stat.size} bytes (cap ${MAX_FILE_BYTES}); read a range with offset/limit on a smaller file or grep it`);
  }
  const content = readFileSync(abs, "utf8");
  if (content.includes("\u0000")) {
    throw new Error("binary file; the sponsored agent tool results are text only");
  }
  return content;
}

function toolRead(call, args, root) {
  const target = confinePath(root, args.path, { mustExist: true });
  if (!target) return fail(call, `path refused (outside project, .git, or credential file): ${args.path}`);
  let stat;
  try {
    stat = statSync(target.abs);
  } catch {
    return fail(call, `not found: ${target.rel}`);
  }
  const offset = args.offset ?? 1;
  const limit = args.limit ?? 2000;
  if (stat.isDirectory()) {
    let entries;
    try {
      entries = readdirSync(target.abs, { withFileTypes: true });
    } catch {
      return fail(call, `cannot list directory: ${target.rel}`);
    }
    const names = entries
      .filter((entry) => entry.name !== ".git" && !SECRET_FILE.test(entry.name))
      .map((entry) => entry.isDirectory() ? `${entry.name}/` : entry.name)
      .sort();
    const page = names.slice(offset - 1, offset - 1 + limit);
    return ok(call, page.length > 0
      ? page.join("\n") +
        (names.length > offset - 1 + limit
          ? `\n[${names.length - (offset - 1 + limit)} more entries; use offset]`
          : "")
      : "(empty directory)");
  }
  let content;
  try {
    content = readTextFile(target.abs);
  } catch (error) {
    return fail(call, error.message);
  }
  if (content === null) return fail(call, `not a regular file: ${target.rel}`);
  const lines = content.split("\n");
  const page = lines.slice(offset - 1, offset - 1 + limit);
  if (page.length === 0) {
    return ok(call, `(no lines at offset ${offset}; file has ${lines.length} lines)`);
  }
  const numbered = page.map((line, i) => `${offset + i}: ${line}`).join("\n");
  const more = lines.length > offset - 1 + limit
    ? `\n[${lines.length - (offset - 1 + limit)} more lines; use offset]`
    : "";
  return ok(call, numbered + more);
}

function stateBaseDir(env, leaf) {
  const xdg = env?.XDG_STATE_HOME;
  const home = typeof env?.HOME === "string" && isAbsolute(env.HOME)
    ? env.HOME
    : homedir();
  return typeof xdg === "string" && isAbsolute(xdg)
    ? join(xdg, "busker", leaf)
    : join(home, ".local", "state", "busker", leaf);
}

let trashCounter = 0;
/** Move a project file to the recoverable Busker trash instead of
 * deleting it. Throws when the trash is on another filesystem
 * (rename cannot cross devices and the overlay never destroys files). */
function moveToTrash(abs, env) {
  const dir = stateBaseDir(env, "agent-trash");
  mkdirSync(dir, { recursive: true });
  const safeName = basename(abs).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  const dest = join(
    dir,
    `${Date.now()}-${process.pid}-${trashCounter++}-${safeName}`,
  );
  renameSync(abs, dest);
  return dest;
}

// A hardlinked target must never be edited/written/deleted by
// the executor: rename-based atomic write would silently break
// the link (the other name keeps stale content, possibly outside
// the project), and trashing one name destroys the shared file's
// project entry. Refuse and let a human remove the link deliberately.
function hardlinkRefusal(abs) {
  try {
    const stat = lstatSync(abs);
    return stat.isFile() && stat.nlink > 1;
  } catch {
    return false;
  }
}

function atomicWriteProjectFile(abs, content, env) {
  mkdirSync(dirname(abs), { recursive: true });
  // Unpredictable tmp name opened O_EXCL (flag wx): a planted
  // symlink at a guessed tmp path must never redirect the write
  // outside the project.
  const tmp = join(
    dirname(abs),
    `.busker-write-${process.pid}-${randomBytes(12).toString("hex")}`,
  );
  try {
    writeFileSync(tmp, content, { encoding: "utf8", mode: 0o644, flag: "wx" });
    renameSync(tmp, abs);
  } catch (error) {
    try { moveToTrash(tmp, env); } catch { /* leave the hidden tmp */ }
    throw error;
  }
}

function toolWrite(call, args, root, env) {
  const target = confinePath(root, args.path);
  if (!target || target.rel === ".") {
    return fail(call, `path refused (outside project, .git, credential file, or symlink): ${args.path}`);
  }
  if (existsSync(target.abs) && statSync(target.abs).isDirectory()) {
    return fail(call, `is a directory: ${target.rel}`);
  }
  if (hardlinkRefusal(target.abs)) {
    return fail(call, `refusing to write a hardlinked file: ${target.rel}`);
  }
  try {
    atomicWriteProjectFile(target.abs, args.content, env);
  } catch {
    return fail(call, `could not write: ${target.rel}`);
  }
  return ok(call, `Wrote ${target.rel} (${Buffer.byteLength(args.content)} bytes).`);
}

function toolEdit(call, args, root, env) {
  const target = confinePath(root, args.path, { mustExist: true });
  if (!target) return fail(call, `path refused (outside project, .git, or credential file): ${args.path}`);
  // Never write through a symlink, even one pointing inside.
  try {
    if (lstatSync(resolve(root, args.path)).isSymbolicLink()) {
      return fail(call, `refusing to edit through a symlink: ${target.rel}`);
    }
  } catch { /* existence was checked by confinePath */ }
  if (hardlinkRefusal(target.abs)) {
    return fail(call, `refusing to edit a hardlinked file: ${target.rel}`);
  }
  let content;
  try {
    content = readTextFile(target.abs);
  } catch (error) {
    return fail(call, error.message);
  }
  if (content === null) return fail(call, `not a regular file: ${target.rel}`);
  const occurrences = content.split(args.oldString).length - 1;
  if (occurrences === 0) return fail(call, `oldString not found in ${target.rel}`);
  if (occurrences > 1 && !args.replaceAll) {
    return fail(call, `oldString occurs ${occurrences} times in ${target.rel}; pass replaceAll or a longer unique oldString`);
  }
  const next = args.replaceAll
    ? content.split(args.oldString).join(args.newString)
    : content.replace(args.oldString, () => args.newString);
  try {
    atomicWriteProjectFile(target.abs, next, env);
  } catch {
    return fail(call, `could not write: ${target.rel}`);
  }
  return ok(call, `Edited ${target.rel} (${args.replaceAll ? occurrences : 1} replacement${occurrences > 1 && args.replaceAll ? "s" : ""}).`);
}

/** Glob pattern -> RegExp over project-relative posix paths.
 * Supports **, *, ? and {a,b} alternates; everything else literal. */
export function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // **/ matches zero or more directories; bare ** the rest.
        if (pattern[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "{") {
      const close = pattern.indexOf("}", i);
      if (close < 0) {
        out += "\\{";
      } else {
        const parts = pattern.slice(i + 1, close).split(",")
          .map((part) => globToRegExp(part).source.slice(1, -1));
        out += `(?:${parts.join("|")})`;
        i = close;
      }
    } else {
      out += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

function walkProject(root, startAbs, { hidden = false } = {}) {
  const files = [];
  let visited = 0;
  const stack = [startAbs];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited++;
      if (visited > MAX_WALK_ENTRIES) return { files, truncated: true };
      if (SKIP_DIRS.has(entry.name)) continue;
      if (!hidden && entry.name.startsWith(".")) continue;
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // never follow links out
      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile() && !SECRET_FILE.test(entry.name)) {
        files.push(abs);
      }
    }
  }
  return { files, truncated: false };
}

function relPosix(root, abs) {
  return relative(root, abs).split(sep).join("/");
}

function toolGlob(call, args, root) {
  const start = args.path === undefined
    ? { abs: root, rel: "." }
    : confinePath(root, args.path, { mustExist: true });
  if (!start) return fail(call, `path refused: ${args.path}`);
  if (!statSync(start.abs).isDirectory()) {
    return fail(call, `not a directory: ${start.rel}`);
  }
  const regex = globToRegExp(args.pattern.replace(/^\.\//, ""));
  const { files, truncated } = walkProject(root, start.abs, {
    hidden: args.hidden === true,
  });
  const matches = files
    .map((abs) => relPosix(root, abs))
    .filter((rel) => {
      const local = start.rel === "." ? rel : rel.slice(start.rel.length + 1);
      return regex.test(local) || regex.test(rel);
    })
    .sort();
  const limit = args.limit ?? 1000;
  const page = matches.slice(0, limit);
  const notes = [
    ...(matches.length > limit ? [`[${matches.length - limit} more matches; raise limit]`] : []),
    ...(truncated ? ["[walk truncated at entry cap]"] : []),
  ];
  return ok(call, page.length > 0 || notes.length > 0
    ? [...page, ...notes].join("\n")
    : "(no matches)");
}

function toolGrep(call, args, root) {
  let regex;
  try {
    const source = args.literal
      ? args.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : args.pattern;
    regex = new RegExp(source, args.caseSensitive === false ? "i" : "");
  } catch {
    return fail(call, "invalid regex pattern");
  }
  const include = args.include ? globToRegExp(args.include) : null;
  let targets;
  if (args.path === undefined) {
    targets = walkProject(root, root).files;
  } else {
    const target = confinePath(root, args.path, { mustExist: true });
    if (!target) return fail(call, `path refused: ${args.path}`);
    targets = statSync(target.abs).isDirectory()
      ? walkProject(root, target.abs).files
      : [target.abs];
  }
  const limit = args.limit ?? 100;
  const hits = [];
  for (const abs of targets.sort()) {
    if (hits.length >= limit) break;
    const rel = relPosix(root, abs);
    if (include && !include.test(rel) && !include.test(basename(rel))) continue;
    let content;
    try {
      const stat = statSync(abs);
      if (stat.size > MAX_FILE_BYTES) continue;
      content = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    if (content.includes("\u0000")) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      // Bound regex input per line: a model-supplied pattern must
      // not be able to hang the executor on a minified mega-line.
      if (regex.test(lines[i].slice(0, 10_000))) {
        hits.push(`${rel}:${i + 1}: ${lines[i].slice(0, 500)}`);
      }
    }
  }
  return ok(call, hits.length > 0
    ? hits.join("\n") + (hits.length >= limit ? `\n[limit ${limit} reached]` : "")
    : "(no matches)");
}

// --- patch -------------------------------------------------------
// Two grammars: the fork's apply-patch format (*** Begin Patch,
// *** Add/Update/Delete File:) and plain unified diff. Both are
// prepared fully in memory against current file contents before
// anything is written, so a patch that fails verification changes
// nothing.

function parseApplyPatch(text) {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "*** Begin Patch") return null;
  const hunks = [];
  let i = 1;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "*** End Patch") {
      return hunks.length > 0 ? hunks : null;
    }
    const add = line.match(/^\*\*\* Add File: (.+)$/);
    const del = line.match(/^\*\*\* Delete File: (.+)$/);
    const upd = line.match(/^\*\*\* Update File: (.+)$/);
    if (add) {
      i++;
      const body = [];
      while (i < lines.length && !lines[i].startsWith("*** ")) {
        if (!lines[i].startsWith("+")) return null;
        body.push(lines[i].slice(1));
        i++;
      }
      hunks.push({
        type: "add",
        path: add[1].trim(),
        content: body.length > 0 ? body.join("\n") + "\n" : "",
      });
    } else if (del) {
      hunks.push({ type: "delete", path: del[1].trim() });
      i++;
    } else if (upd) {
      i++;
      let movePath = null;
      const move = lines[i]?.match(/^\*\*\* Move to: (.+)$/);
      if (move) {
        movePath = move[1].trim();
        i++;
      }
      const chunks = [];
      let chunk = null;
      while (i < lines.length && !lines[i].startsWith("*** ")) {
        const current = lines[i];
        if (current.startsWith("@@")) {
          chunk = { oldLines: [], newLines: [] };
          chunks.push(chunk);
        } else if (chunk && (current.startsWith(" ") || current === "")) {
          chunk.oldLines.push(current.slice(1));
          chunk.newLines.push(current.slice(1));
        } else if (chunk && current.startsWith("-")) {
          chunk.oldLines.push(current.slice(1));
        } else if (chunk && current.startsWith("+")) {
          chunk.newLines.push(current.slice(1));
        } else {
          return null;
        }
        i++;
      }
      if (chunks.length === 0 && !movePath) return null;
      hunks.push({ type: "update", path: upd[1].trim(), movePath, chunks });
    } else if (line.trim() === "") {
      i++;
    } else {
      return null;
    }
  }
  return null;
}

function parseUnifiedDiff(text) {
  const lines = text.split("\n");
  const hunks = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("--- ")) {
      if (lines[i].trim() === "" || lines[i].startsWith("diff --git") ||
          lines[i].startsWith("index ")) {
        i++;
        continue;
      }
      return null;
    }
    const oldPath = lines[i].slice(4).trim().replace(/^[ab]\//, "");
    const newLine = lines[i + 1];
    if (!newLine?.startsWith("+++ ")) return null;
    const newPath = newLine.slice(4).trim().replace(/^[ab]\//, "");
    i += 2;
    const chunks = [];
    let chunk = null;
    while (i < lines.length && !lines[i].startsWith("--- ") &&
           !lines[i].startsWith("diff --git")) {
      const line = lines[i];
      if (line.startsWith("@@")) {
        chunk = { oldLines: [], newLines: [] };
        chunks.push(chunk);
      } else if (chunk && line.startsWith(" ")) {
        chunk.oldLines.push(line.slice(1));
        chunk.newLines.push(line.slice(1));
      } else if (chunk && line.startsWith("-")) {
        chunk.oldLines.push(line.slice(1));
      } else if (chunk && line.startsWith("+")) {
        chunk.newLines.push(line.slice(1));
      } else if (line.startsWith("\\")) {
        // "\ No newline at end of file" — content join adds one.
      } else if (line.trim() === "" && chunk) {
        chunk.oldLines.push("");
        chunk.newLines.push("");
      } else {
        break;
      }
      i++;
    }
    if (chunks.length === 0) return null;
    if (oldPath === "/dev/null") {
      const added = chunks.flatMap((c) => c.newLines);
      const content = added.length > 0 ? added.join("\n") + "\n" : "";
      hunks.push({ type: "add", path: newPath, content });
    } else if (newPath === "/dev/null") {
      hunks.push({ type: "delete", path: oldPath });
    } else {
      hunks.push({
        type: "update",
        path: oldPath,
        movePath: newPath !== oldPath ? newPath : null,
        chunks,
      });
    }
  }
  return hunks.length > 0 ? hunks : null;
}

function applyChunks(content, chunks) {
  let lines = content.split("\n");
  // A trailing newline yields a final empty element; chunk lines
  // address real lines, so work without it and re-add at the end.
  const hadTrailingNewline = lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines = lines.slice(0, -1);
  for (const chunk of chunks) {
    const oldText = chunk.oldLines;
    let found = -1;
    for (let start = 0; start + oldText.length <= lines.length; start++) {
      if (oldText.every((line, j) => lines[start + j] === line)) {
        if (found >= 0) return null; // ambiguous context
        found = start;
      }
    }
    if (found < 0) return null;
    lines = [
      ...lines.slice(0, found),
      ...chunk.newLines,
      ...lines.slice(found + oldText.length),
    ];
  }
  return lines.join("\n") + "\n";
}

function toolPatch(call, args, root, env) {
  const hunks = parseApplyPatch(args.patchText) ?? parseUnifiedDiff(args.patchText);
  if (!hunks) {
    return fail(call, "unrecognised patch format (expected *** Begin Patch apply-patch or unified diff)");
  }
  // Prepare every hunk against in-memory state first.
  const planned = new Map(); // abs -> { rel, content|null(delete) }
  const loadCurrent = (abs) => {
    if (planned.has(abs)) return planned.get(abs).content;
    if (!existsSync(abs)) return undefined;
    return readTextFile(abs);
  };
  for (const hunk of hunks) {
    const target = confinePath(root, hunk.path, {
      mustExist: hunk.type !== "add",
    });
    if (!target || target.rel === ".") {
      return fail(call, `patch path refused: ${hunk.path}`);
    }
    try {
      if (lstatSync(resolve(root, hunk.path)).isSymbolicLink()) {
        return fail(call, `refusing to patch through a symlink: ${target.rel}`);
      }
    } catch { /* add target may not exist yet */ }
    if (hardlinkRefusal(target.abs)) {
      return fail(call, `refusing to patch a hardlinked file: ${target.rel}`);
    }
    try {
      if (hunk.type === "add") {
        if (loadCurrent(target.abs) !== undefined &&
            loadCurrent(target.abs) !== null) {
          return fail(call, `patch add target already exists: ${target.rel}`);
        }
        planned.set(target.abs, { rel: target.rel, content: hunk.content });
      } else if (hunk.type === "delete") {
        if (loadCurrent(target.abs) === undefined ||
            loadCurrent(target.abs) === null) {
          return fail(call, `patch delete target does not exist: ${target.rel}`);
        }
        planned.set(target.abs, { rel: target.rel, content: null });
      } else {
        const current = loadCurrent(target.abs);
        if (current === undefined || current === null) {
          return fail(call, `patch update target does not exist: ${target.rel}`);
        }
        const next = hunk.chunks.length > 0
          ? applyChunks(current, hunk.chunks)
          : current;
        if (next === null) {
          return fail(call, `patch context not found or ambiguous in ${target.rel}; nothing applied`);
        }
        if (hunk.movePath) {
          const dest = confinePath(root, hunk.movePath);
          if (!dest || dest.rel === ".") {
            return fail(call, `patch move target refused: ${hunk.movePath}`);
          }
          if (loadCurrent(dest.abs) !== undefined &&
              loadCurrent(dest.abs) !== null) {
            return fail(call, `patch move target already exists: ${dest.rel}`);
          }
          planned.set(target.abs, { rel: target.rel, content: null });
          planned.set(dest.abs, { rel: dest.rel, content: next });
        } else {
          planned.set(target.abs, { rel: target.rel, content: next });
        }
      }
    } catch (error) {
      return fail(call, error.message);
    }
  }
  // Deletes move to the recoverable trash; verify that is possible
  // (same filesystem) before applying anything.
  if ([...planned.values()].some((plan) => plan.content === null)) {
    try {
      const trashDir = stateBaseDir(env, "agent-trash");
      mkdirSync(trashDir, { recursive: true });
      if (statSync(trashDir).dev !== statSync(root).dev) {
        return fail(call, "patch delete refused: Busker trash is on another filesystem and deletes are never destructive; nothing applied");
      }
    } catch {
      return fail(call, "patch delete refused: Busker trash unavailable; nothing applied");
    }
  }
  const done = [];
  try {
    for (const [abs, plan] of planned) {
      if (plan.content === null) {
        moveToTrash(abs, env);
        done.push(`deleted ${plan.rel} (recoverable in Busker trash)`);
      } else {
        atomicWriteProjectFile(abs, plan.content, env);
        done.push(`wrote ${plan.rel}`);
      }
    }
  } catch {
    return fail(call, `patch partially applied (${done.join(", ") || "nothing written"}); check the working tree`);
  }
  return ok(call, `Patch applied: ${done.join(", ")}.`);
}

// --- shell -------------------------------------------------------

const SHELL_ENV_ALLOW = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "TERM", "TMPDIR",
  "COLORTERM", "NO_COLOR", "FORCE_COLOR", "XDG_RUNTIME_DIR",
]);

export function scrubbedShellEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== "string") continue;
    if (SHELL_ENV_ALLOW.has(key) || key.startsWith("LC_")) out[key] = value;
  }
  return out;
}

function toolShell(call, args, root, env) {
  if (args.background) {
    return Promise.resolve(fail(call,
      "background shell is not supported by the sponsored agent executor; run it in the foreground with a timeout"));
  }
  const workdir = args.workdir === undefined
    ? { abs: root, rel: "." }
    : confinePath(root, args.workdir, { mustExist: true });
  if (!workdir || !statSync(workdir.abs).isDirectory()) {
    return Promise.resolve(fail(call, `workdir refused: ${args.workdir}`));
  }
  const timeoutMs = Math.min(
    args.timeout === undefined || args.timeout === 0
      ? DEFAULT_SHELL_TIMEOUT_MS
      : args.timeout,
    MAX_SHELL_TIMEOUT_MS,
  );
  const shell = process.platform === "win32"
    ? (env.ComSpec || "cmd.exe")
    : (isAbsolute(env.SHELL ?? "") && existsSync(env.SHELL) ? env.SHELL : "/bin/sh");
  const shellArgs = process.platform === "win32"
    ? ["/d", "/s", "/c", args.command]
    : ["-c", args.command];
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(shell, shellArgs, {
        cwd: workdir.abs,
        env: scrubbedShellEnv(env),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolvePromise(fail(call, "could not start shell"));
      return;
    }
    const chunks = [];
    let bytes = 0;
    let truncated = false;
    const onData = (chunk) => {
      bytes += chunk.length;
      if (bytes <= MAX_SHELL_OUTPUT_BYTES) chunks.push(chunk);
      else truncated = true;
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch { /* already exited */ }
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise(fail(call, "could not start shell"));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString("utf8");
      const header = timedOut
        ? `exit_code: timeout after ${timeoutMs}ms (killed)`
        : `exit_code: ${code ?? `signal ${signal}`}`;
      const body = [header, output.trimEnd(),
        ...(truncated ? [`[output truncated at ${MAX_SHELL_OUTPUT_BYTES} bytes]`] : []),
      ].filter(Boolean).join("\n");
      resolvePromise(code === 0 && !timedOut ? ok(call, body) : {
        tool_call_id: call.id,
        content: boundResult(body),
        is_error: true,
      });
    });
  });
}

function toolTodowrite(call, args) {
  const marks = {
    pending: "[ ]",
    in_progress: "[~]",
    completed: "[x]",
    cancelled: "[-]",
  };
  const lines = args.todos.map(
    (todo) => `${marks[todo.status]} ${safeTerminalText(todo.content, 2000)}`,
  );
  return ok(call, lines.length > 0 ? lines.join("\n") : "(todo list cleared)");
}

/**
 * Execute one batch of pending calls in issue order. Returns
 * { results } or { approvalRequired: [calls] } when the batch
 * contains a mutating/shell call the user has not approved — in
 * which case nothing in the batch runs.
 */
export async function executeAgentToolCalls(calls, {
  cwd = process.cwd(),
  env = process.env,
  approveTools = false,
} = {}) {
  let root;
  try {
    root = realpathSync(resolve(cwd));
  } catch {
    return {
      results: calls.map((call) => fail(call, "project directory unreadable")),
    };
  }
  const unapproved = calls.filter(
    (call) => NEEDS_APPROVAL.has(call.name) && !approveTools,
  );
  if (unapproved.length > 0) return { approvalRequired: unapproved };
  const results = [];
  for (const call of calls) {
    const args = parseToolArguments(call.name, call.arguments);
    if (!args) {
      results.push(fail(call, `invalid arguments for ${call.name}`));
      continue;
    }
    try {
      switch (call.name) {
        case "read": results.push(toolRead(call, args, root)); break;
        case "write": results.push(toolWrite(call, args, root, env)); break;
        case "edit": results.push(toolEdit(call, args, root, env)); break;
        case "patch": results.push(toolPatch(call, args, root, env)); break;
        case "glob": results.push(toolGlob(call, args, root)); break;
        case "grep": results.push(toolGrep(call, args, root)); break;
        case "shell": results.push(await toolShell(call, args, root, env)); break;
        case "todowrite": results.push(toolTodowrite(call, args)); break;
        default: results.push(fail(call, `unknown tool: ${call.name}`));
      }
    } catch {
      results.push(fail(call, `${call.name} failed unexpectedly`));
    }
  }
  return { results };
}

// --- executed-results cache -------------------------------------
// Written after execution, before the results turn is sent. If
// that send fails, --execute-pending finds the cache bound to the
// same transcript MAC and re-sends instead of re-executing.

function resultsCachePath(env, sessionId) {
  const name = createHash("sha256").update(String(sessionId)).digest("hex");
  return join(stateBaseDir(env, "agent-tool-results"), `${name}.json`);
}

function readResultsCache(env, sessionId, historyMac, pending) {
  try {
    const parsed = JSON.parse(readFileSync(resultsCachePath(env, sessionId), "utf8"));
    if (parsed?.version !== 1 || parsed.session_id !== sessionId ||
        parsed.history_mac !== historyMac ||
        !Array.isArray(parsed.results) ||
        parsed.results.length !== pending.length) return null;
    const byId = new Map(parsed.results.map((r) => [r?.tool_call_id, r]));
    const results = [];
    for (const call of pending) {
      const result = byId.get(call.id);
      if (!result || typeof result.content !== "string" ||
          result.content.length > MAX_RESULT_CHARS + 100 ||
          (result.is_error !== undefined && typeof result.is_error !== "boolean")) {
        return null;
      }
      results.push(result.is_error
        ? { tool_call_id: call.id, content: result.content, is_error: true }
        : { tool_call_id: call.id, content: result.content });
    }
    return results;
  } catch {
    return null;
  }
}

function writeResultsCache(env, sessionId, historyMac, results) {
  try {
    atomicWritePrivateFile(resultsCachePath(env, sessionId), JSON.stringify({
      version: 1,
      session_id: sessionId,
      history_mac: historyMac,
      results,
    }, null, 2) + "\n");
  } catch { /* cache is best-effort; execution already happened */ }
}

function clearResultsCache(env, sessionId) {
  // Tombstone overwrite, never a delete: the null MAC can never
  // match a live transcript, so the cache reads as absent.
  try {
    atomicWritePrivateFile(resultsCachePath(env, sessionId), JSON.stringify({
      version: 1,
      session_id: sessionId,
      history_mac: null,
      results: [],
    }, null, 2) + "\n");
  } catch { /* stale cache is MAC-bound and harmless */ }
}

/**
 * The sponsored-agent continue-loop. Sends the initial input (or,
 * with executePending, starts from the saved transcript's pending
 * calls), executes each batch of tool calls locally, and sends
 * the results as the next turn until the assistant answers plain,
 * approval is needed, or the step cap is reached.
 *
 * Returns { ok:true, result, executed, steps, totalCostUsdMicros,
 * pendingApproval } — result is the last turn; pendingApproval
 * lists calls left unexecuted for want of --approve-tools.
 * On failure { ok:false, error, message, executed, steps } with
 * executed naming everything that already ran locally.
 */
export async function runServerAgentLoop({
  env = process.env,
  fetchFn = fetch,
  cwd = process.cwd(),
  sessionId,
  mode,
  maxCostUsdMicros,
  promoOptIn = false,
  input = null,
  executePending = false,
  approveTools = false,
  maxToolSteps = DEFAULT_MAX_TOOL_STEPS,
  newSession = false,
  onEvent = () => {},
} = {}) {
  const executed = [];
  let steps = 0;
  let totalCostUsdMicros = 0;
  const turnArgs = {
    env, fetchFn, cwd, sessionId, mode, maxCostUsdMicros, promoOptIn,
  };

  let result = null;
  if (!executePending) {
    result = await runServerAgentTurn({ ...turnArgs, input, newSession });
    if (!result.ok) return { ...result, executed, steps, totalCostUsdMicros };
    totalCostUsdMicros += result.costUsdMicros;
    onEvent({ type: "turn", result });
    if (!result.stateSaved) {
      return {
        ok: false,
        error: "state_not_saved",
        message: "The turn completed but the signed session state could not be saved, so pending tool calls were not executed. Check the state directory before retrying.",
        result, executed, steps, totalCostUsdMicros,
      };
    }
  }

  for (;;) {
    const stored = readAgentState(env, sessionId);
    if (!stored.ok) {
      return {
        ok: false,
        error: stored.error,
        message: "Saved agent session state is unreadable or invalid; no tools were executed.",
        result, executed, steps, totalCostUsdMicros,
      };
    }
    const pending = normalizeHistory(stored.state.history)?.pending ?? [];
    if (pending.length === 0) {
      if (executePending && result === null) {
        return {
          ok: false,
          error: "no_pending_tool_calls",
          message: "This session has no pending tool calls to execute. Send a message to start a turn.",
          executed, steps, totalCostUsdMicros,
        };
      }
      return {
        ok: true, result, executed, steps, totalCostUsdMicros,
        pendingApproval: [],
      };
    }
    if (steps >= maxToolSteps) {
      return {
        ok: false,
        error: "tool_step_limit",
        message: `Tool step limit (${maxToolSteps}) reached with ${pending.length} call(s) still pending. Re-run with --execute-pending to continue.`,
        result, executed, steps, totalCostUsdMicros,
      };
    }

    let results = readResultsCache(
      env, sessionId, stored.state.historyMac, pending,
    );
    if (results) {
      onEvent({ type: "cached_results", calls: pending });
    } else {
      const batch = await executeAgentToolCalls(pending, {
        cwd, env, approveTools,
      });
      if (batch.approvalRequired) {
        return {
          ok: true, result, executed, steps, totalCostUsdMicros,
          pendingApproval: batch.approvalRequired,
          pending,
        };
      }
      results = batch.results;
      for (const [index, call] of pending.entries()) {
        const entry = {
          id: call.id,
          name: call.name,
          is_error: results[index]?.is_error === true,
        };
        executed.push(entry);
        onEvent({ type: "executed", ...entry });
      }
      writeResultsCache(env, sessionId, stored.state.historyMac, results);
    }
    steps++;
    result = await runServerAgentTurn({
      ...turnArgs,
      input: { type: "tool_results", results },
    });
    if (!result.ok) {
      return {
        ...result,
        message: `${result.message} The tool calls already executed locally; re-run with --execute-pending to re-send their cached results without re-executing.`,
        executed, steps, totalCostUsdMicros,
      };
    }
    totalCostUsdMicros += result.costUsdMicros;
    clearResultsCache(env, sessionId);
    onEvent({ type: "turn", result });
    if (!result.stateSaved) {
      return {
        ok: false,
        error: "state_not_saved",
        message: "The turn completed but the signed session state could not be saved, so further tool calls were not executed. Check the state directory before retrying.",
        result, executed, steps, totalCostUsdMicros,
      };
    }
  }
}
