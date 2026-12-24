// Wrapper-side free model catalog steps (ADR-0010), run by cli.mjs
// before it spawns the fork. Lazily imported, failure-isolated.
//
//   1. Refresh the cached catalog when stale (6 h) or when the fork
//      reported a vanished model, only if the user has an OpenRouter
//      or NVIDIA key. Short timeout; cache/snapshot otherwise.
//   2. If `--model` names a free model that is no longer listed,
//      switch to the next free model on the same provider and say so
//      (a default route from config/env is only reported, never
//      rewritten behind the user's back).
//   3. Warn before the first stealth model use, or say it is blocked.
import {
  STEALTH_BLOCKED_MESSAGE,
  STEALTH_WARNING,
  ackStealth,
  freeModelsEnabled,
  freeRouteModel,
  isStealth,
  loadCatalogSync,
  maybeRefreshCatalog,
  pickFallback,
  stealthAcked,
  stealthBlocked,
} from "./free-models.mjs";
import { readUserConfig } from "./user-config.mjs";

function modelArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "--model" || a === "-m") && typeof argv[i + 1] === "string") return { index: i + 1, route: argv[i + 1] };
    if (typeof a === "string" && a.startsWith("--model=")) return { index: i, route: a.slice(8), inline: true };
  }
  return null;
}

export async function freeModelsPreflight({ argv = [], env = process.env, fetchFn = globalThis.fetch, err = () => {} } = {}) {
  if (!freeModelsEnabled(env)) return { argv };
  await maybeRefreshCatalog({ env, fetchFn });
  const { catalog } = loadCatalogSync({ env });
  if (!catalog) return { argv };
  const userConfig = readUserConfig(env).config;
  const blocked = stealthBlocked(env, userConfig);
  const explicit = modelArg(argv);
  const route = explicit?.route ?? env.BUSKER_DEFAULT_MODEL ?? userConfig.defaultRoute ?? null;
  const hit = freeRouteModel(catalog, route);
  if (!hit) return { argv };
  let next = argv;
  let model = hit.model;
  if (!model) {
    const modelId = route.slice(route.indexOf("/") + 1);
    const replacement = pickFallback(catalog, hit.providerId, modelId, { blockStealth: blocked });
    if (!replacement) {
      err(`busker: ${route} is not in the current free model list and no other free model is available.`);
      return { argv };
    }
    const replacementRoute = `${hit.providerId}/${replacement}`;
    if (explicit) {
      next = [...argv];
      next[explicit.index] = explicit.inline ? `--model=${replacementRoute}` : replacementRoute;
      err(`busker: ${route} is no longer a free model; using ${replacementRoute} instead.`);
      model = catalog.providers[hit.providerId].models.find((m) => m.id === replacement) ?? null;
    } else {
      err(
        `busker: your default model ${route} is no longer a free model. ` +
          `Try: busker config set-model ${replacementRoute}`,
      );
      return { argv };
    }
  }
  if (model && isStealth(model)) {
    if (blocked) err(STEALTH_BLOCKED_MESSAGE);
    else if (!stealthAcked(env)) {
      err(STEALTH_WARNING);
      ackStealth(env);
    }
  }
  return { argv: next };
}
