// Busker entry wrapper for the OpenCode fork (cli/upstream).
//
// Why this exists: upstream's CLI must run with the *user's project* as
// cwd (run/mini resolve the session location and project config from
// process.cwd()), but its TSX files need the Solid JSX runtime that
// upstream only gets from packages/cli/bunfig.toml + tsconfig when cwd
// is inside the upstream tree. Running `bun packages/cli/src/index.ts`
// from a project directory therefore died with
// "Cannot find module 'react/jsx-dev-runtime'", and delegating with
// cwd=upstream instead made the fork operate on the upstream tree
// (project opencode.json ignored -> "Model unavailable", the reported
// hang/no-provider-request symptom).
//
// This wrapper loads @opentui/solid/preload first (registers the Solid
// JSX transpiler plugin), then dynamically imports the upstream entry.
// The standalone server respawns process.argv[1] (this wrapper) with
// `serve --stdio`, so the child server gets the same preload.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)); // cli/src/busker
const upstreamCli = join(here, "..", "..", "upstream", "packages", "cli");
const require = createRequire(join(upstreamCli, "package.json"));

await import(pathToFileURL(require.resolve("@opentui/solid/preload")).href);
await import(pathToFileURL(join(upstreamCli, "src", "index.ts")).href);
