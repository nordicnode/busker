// Server-owned agent manifest: the system prompt, the fixed tool set
// and their argument schemas that every sponsor-funded (promo/paid)
// completion runs with. The client never sends any of these; it names
// the manifest version it was built against and the Worker refuses a
// mismatch (plan 6.5, "server owns the agent").
//
// Why server-side: a client-written prompt/tool list makes
// /v1/agent/completions a free general-purpose model backend for
// anyone with a session (any chat UI or other agent can wrap it).
// With the prompt, tools and model fixed here, a proxy only ever gets
// Busker's Godot coding agent.
//
// Tool names and argument shapes mirror the CLI fork's core tools
// (cli/upstream/packages/core/src/tool/plugin/{read,write,edit,patch,
// glob,grep,shell,todo}.ts), which execute these calls locally. Bump
// AGENT_MANIFEST_ID on ANY change to the prompt, a tool, its order or
// a schema: the head is a byte-stable cache prefix (docs/CACHING.md)
// and a signed transcript is bound to the manifest id it was built
// under, so old sessions cannot be replayed against a new head.
//
// Kept free of Cloudflare imports so it unit-tests under Node.

export const AGENT_MANIFEST_ID = "busker-godot@1";

/** Minimal JSON-schema subset the validator below understands. */
export type ArgSchema =
  | { type: "string"; maxLength: number; minLength?: number; description?: string }
  | { type: "integer"; minimum: number; maximum: number; description?: string }
  | { type: "boolean"; description?: string }
  | { type: "enum"; values: readonly string[]; description?: string }
  | {
      type: "array";
      items: ArgSchema;
      maxItems: number;
      description?: string;
    }
  | {
      type: "object";
      properties: Readonly<Record<string, ArgSchema>>;
      required: readonly string[];
      description?: string;
    };

export interface AgentTool {
  name: string;
  description: string;
  parameters: ArgSchema & { type: "object" };
}

const PATH = { type: "string", minLength: 1, maxLength: 1024 } as const;
const MAX_TEXT = 200_000;

/**
 * Shared head, identical for every user and session (no username,
 * path, repo or budget in it: docs/CACHING.md rule 2).
 */
export const AGENT_SYSTEM_PROMPT = [
  "You are Busker, a coding agent for Godot 4 game projects, running in the user's terminal.",
  "You work only on the user's Godot project in the current working directory, using the tools provided. Tool calls run on the user's machine after their approval rules.",
  "Godot guidance: detect project.godot and read config/name, the main scene and autoloads before changing structure. Write typed GDScript, prefer signals over polling, use @onready for node references, respect scene-tree ownership, and keep logic out of _process when a signal fits.",
  "Testing: prefer headless checks (godot --headless --path . --script <test>, or --quit as a smoke check) and report pass/fail plainly. Never upload the project anywhere.",
  "Keep answers short and focused on the code change. You do not mention, recommend or generate sponsors or ads.",
].join("\n");

/** Tool order is part of the cached head: never reorder in place. */
const TOOL_LIST: AgentTool[] = [
  {
    name: "read",
    description: "Read a file or directory in the project (text, images, PDFs).",
    parameters: {
      type: "object",
      properties: {
        path: { ...PATH, description: "File or directory to read" },
        offset: { type: "integer", minimum: 1, maximum: 10_000_000, description: "1-based line or entry to start from" },
        limit: { type: "integer", minimum: 1, maximum: 2000, description: "Max lines or entries (default and cap 2000)" },
      },
      required: ["path"],
    },
  },
  {
    name: "write",
    description: "Write a whole file in the project.",
    parameters: {
      type: "object",
      properties: {
        path: { ...PATH, description: "Path to the file to write to" },
        content: { type: "string", maxLength: MAX_TEXT, description: "Content to write to the file" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit",
    description: "Replace exact text in a project file.",
    parameters: {
      type: "object",
      properties: {
        path: { ...PATH, description: "File to edit" },
        oldString: { type: "string", minLength: 1, maxLength: MAX_TEXT, description: "Exact text to find and replace" },
        newString: { type: "string", maxLength: MAX_TEXT, description: "Replacement text (must differ from oldString)" },
        replaceAll: { type: "boolean", description: "Replace every occurrence" },
      },
      required: ["path", "oldString", "newString"],
    },
  },
  {
    name: "patch",
    description: "Apply a multi-file patch (add, update, delete) to the project.",
    parameters: {
      type: "object",
      properties: {
        patchText: { type: "string", minLength: 1, maxLength: MAX_TEXT, description: "The full patch text" },
      },
      required: ["patchText"],
    },
  },
  {
    name: "glob",
    description: "Find project files by glob pattern (e.g. \"**/*.gd\").",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, maxLength: 1024, description: "Glob pattern" },
        path: { ...PATH, description: "Directory to search (default: project root)" },
        hidden: { type: "boolean", description: "Include hidden files" },
        limit: { type: "integer", minimum: 1, maximum: 10_000, description: "Max files" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "grep",
    description: "Search project file contents by regex or literal text.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, maxLength: 4096, description: "Regex or literal text" },
        path: { ...PATH, description: "File or directory to search" },
        include: { type: "string", minLength: 1, maxLength: 1024, description: "Glob filter, e.g. \"*.gd\"" },
        literal: { type: "boolean", description: "Treat pattern as exact text" },
        caseSensitive: { type: "boolean", description: "Case-sensitive (default true)" },
        limit: { type: "integer", minimum: 1, maximum: 10_000, description: "Max matching lines" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "shell",
    description: "Run a shell command in the project (e.g. godot --headless tests).",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1, maxLength: 16_384, description: "Shell command to execute" },
        workdir: { ...PATH, description: "Working directory (default: project root)" },
        timeout: { type: "integer", minimum: 0, maximum: 600_000, description: "Timeout in ms (max 10 min)" },
        background: { type: "boolean", description: "Run in the background" },
      },
      required: ["command"],
    },
  },
  {
    name: "todowrite",
    description: "Replace the session's task list.",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "array",
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              content: { type: "string", minLength: 1, maxLength: 2000 },
              status: { type: "enum", values: ["pending", "in_progress", "completed", "cancelled"] },
            },
            required: ["content", "status"],
          },
          description: "The updated todo list",
        },
      },
      required: ["todos"],
    },
  },
];
export const AGENT_TOOLS: readonly AgentTool[] = Object.freeze(TOOL_LIST);

const TOOLS_BY_NAME: ReadonlyMap<string, AgentTool> = new Map(
  AGENT_TOOLS.map((t) => [t.name, t]),
);

export function isManifestTool(name: unknown): name is string {
  return typeof name === "string" && TOOLS_BY_NAME.has(name);
}

function checkValue(schema: ArgSchema, value: unknown, depth: number): boolean {
  if (depth > 4) return false;
  switch (schema.type) {
    case "string":
      return typeof value === "string" &&
        value.length >= (schema.minLength ?? 0) &&
        value.length <= schema.maxLength;
    case "integer":
      return Number.isSafeInteger(value) &&
        (value as number) >= schema.minimum &&
        (value as number) <= schema.maximum;
    case "boolean":
      return typeof value === "boolean";
    case "enum":
      return typeof value === "string" && schema.values.includes(value);
    case "array": {
      if (!Array.isArray(value) || value.length > schema.maxItems) return false;
      for (const item of value) {
        if (!checkValue(schema.items, item, depth + 1)) return false;
      }
      return true;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
      }
      const o = value as Record<string, unknown>;
      // additionalProperties: false — an unknown key is refused.
      for (const key of Object.keys(o)) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties, key)) {
          return false;
        }
      }
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(o, key)) return false;
      }
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (Object.prototype.hasOwnProperty.call(o, key) &&
            !checkValue(sub, o[key], depth + 1)) {
          return false;
        }
      }
      return true;
    }
    default:
      return false;
  }
}

/**
 * A tool call is valid only for a manifest tool whose arguments are
 * a JSON object string matching that tool's schema exactly (no
 * unknown keys, required keys present, bounded values).
 */
export function validateToolCall(name: unknown, args: unknown): boolean {
  try {
    if (!isManifestTool(name) || typeof args !== "string") return false;
    if (args.length > 2 * MAX_TEXT) return false;
    const tool = TOOLS_BY_NAME.get(name) as AgentTool;
    const parsed: unknown = JSON.parse(args);
    if (name === "edit") {
      const p = parsed as Record<string, unknown> | null;
      if (p && typeof p === "object" && p.oldString === p.newString) return false;
    }
    return checkValue(tool.parameters, parsed, 0);
  } catch {
    return false;
  }
}

function toJsonSchema(schema: ArgSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  switch (schema.type) {
    case "string":
      out.type = "string";
      break;
    case "integer":
      out.type = "integer";
      out.minimum = schema.minimum;
      out.maximum = schema.maximum;
      break;
    case "boolean":
      out.type = "boolean";
      break;
    case "enum":
      out.type = "string";
      out.enum = [...schema.values];
      break;
    case "array":
      out.type = "array";
      out.items = toJsonSchema(schema.items);
      break;
    case "object":
      out.type = "object";
      out.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([k, v]) => [k, toJsonSchema(v)]),
      );
      out.required = [...schema.required];
      out.additionalProperties = false;
      break;
  }
  if (schema.description) out.description = schema.description;
  return out;
}

/** Provider-facing tool specs, deterministic (fixed order + keys). */
export const AGENT_PROVIDER_TOOLS: readonly {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}[] = Object.freeze(
  AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toJsonSchema(t.parameters),
  })),
);
