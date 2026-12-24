// Release bugfix regressions (nordicnode008@gmail.com brand/secret/
// bundle/sbom reports, 2026-12-23; selective repo-native, exact
// source not received HAL-side). Each test pins a bug verified live
// against main before the fix. No new brand module: the rebrand
// overlay in fork.mjs is the single brand surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redactString, redactValue } from "../src/busker/log-redaction.mjs";
import {
  buildSupportBundle,
  validateSupportBundle,
} from "../src/busker/support-bundle.mjs";
import { forkEnv } from "../src/busker/fork.mjs";
import { buildSbom } from "../scripts/sbom.mjs";
import { scanLicences } from "../scripts/sbom-licences.mjs";

test("secret: JSON-quoted assignments do not leak", () => {
  const out = redactString(
    JSON.stringify({ password: "hunter2secret", api_key: "abc123secret" }),
  );
  assert.ok(!out.includes("hunter2secret"), out);
  assert.ok(!out.includes("abc123secret"), out);
});

test("secret: quoted phrase values redact whole, not first word", () => {
  const out = redactString('password: "my secret phrase" end');
  assert.ok(!out.includes("secret phrase"), out);
  assert.ok(out.endsWith("end"), out);
});

test("secret: PEM private-key block body does not survive", () => {
  const out = redactString(
    "-----BEGIN PRIVATE KEY-----\nMIIBsecretbody\n-----END PRIVATE KEY-----",
  );
  assert.ok(!out.includes("MIIBsecretbody"), out);
  const unterminated = redactString(
    "-----BEGIN RSA PRIVATE KEY-----\nMIIBsecretbody",
  );
  assert.ok(!unterminated.includes("MIIBsecretbody"), unterminated);
});

test("secret: cookie header redacts every pair", () => {
  const out = redactString("cookie: a=1; session=supersecretvalue; theme=dark");
  assert.ok(!out.includes("supersecretvalue"), out);
  assert.ok(!out.includes("theme=dark"), out);
});

test("secret: compound content keys and pwd redact in structured logs", () => {
  const out = redactValue({
    systemPrompt: "do x",
    user_prompt: "hi",
    pwd: "hunter2",
    count: 3,
  });
  assert.equal(out.systemPrompt, "[redacted]");
  assert.equal(out.user_prompt, "[redacted]");
  assert.equal(out.pwd, "[redacted]");
  assert.equal(out.count, 3);
});

test("bundle: impossible generated_at is refused", () => {
  assert.equal(buildSupportBundle({ generatedAt: "9999-99-99T99:99:99Z" }), null);
  assert.equal(buildSupportBundle({ generatedAt: "2026-02-30T00:00:00Z" }), null);
  const ok = buildSupportBundle({ generatedAt: "2026-12-23T00:00:00Z" });
  assert.equal(ok.generated_at, "2026-12-23T00:00:00Z");
});

test("bundle: validate fails closed on throwing getters, never throws", () => {
  const evil = {};
  Object.defineProperty(evil, "kind", {
    enumerable: true,
    get() {
      throw new Error("boom");
    },
  });
  assert.equal(validateSupportBundle(evil).ok, false);
});

test("brand: empty disable flags do not re-enable upstream phone-home", () => {
  const env = forkEnv(
    { OPENCODE_DISABLE_AUTOUPDATE: "", OPENCODE_DISABLE_MODELS_FETCH: "  " },
    { cwd: "/nonexistent-busker-test" },
  );
  assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, "1");
  assert.equal(env.OPENCODE_DISABLE_MODELS_FETCH, "1");
  // Explicit re-enable still wins.
  const explicit = forkEnv(
    { OPENCODE_DISABLE_AUTOUPDATE: "0" },
    { cwd: "/nonexistent-busker-test" },
  );
  assert.equal(explicit.OPENCODE_DISABLE_AUTOUPDATE, "0");
});

test("sbom: non-registry specs are other, not registry", () => {
  const sbom = buildSbom(
    {
      packages: {
        a: ["a@github:user/repo"],
        b: ["b@file:../b"],
        c: ["c@1.0.0"],
        d: ["d@workspace:packages/d"],
      },
      workspaces: { "packages/d": { name: "d", version: "0.1.0" } },
    },
    new Map(),
  );
  const byKey = Object.fromEntries(sbom.packages.map((p) => [p.key, p.source]));
  assert.deepEqual(byKey, { a: "other", b: "other", c: "registry", d: "workspace" });
  assert.equal(sbom.counts.registry, 1);
  assert.equal(sbom.counts.other, 2);
  assert.equal(
    sbom.counts.workspace + sbom.counts.registry + sbom.counts.other,
    sbom.counts.total,
  );
});

test("sbom-licences: unparseable registry body is unchecked, not a crash", async () => {
  const sbom = {
    packages: [
      {
        key: "x",
        name: "x",
        version: "1.0.0",
        source: "registry",
        licence: "UNKNOWN",
        licenceSource: null,
      },
    ],
  };
  const index = await scanLicences({
    sbom,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("bad json");
      },
    }),
  });
  assert.equal(index.packages[0].licence, "UNKNOWN");
  assert.equal(index.packages[0].registryChecked, false);
  assert.equal(index.counts.other, 0);
});
