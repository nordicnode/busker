// Tool/streaming/session selective landing (nordicnode008@gmail.com
// report; exact source not available HAL-side, repo-native, not
// verbatim). Gaps reproduced on main 32977a6 before fixing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionTracker } from "../src/session.ts";
import { handleCompletions } from "../src/routes.ts";
import { createMockProvider } from "../src/provider.ts";

test("backwards clock never shortens a live lease", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s", route: "a", now: 100_000, ttl_ms: 10_000 });
  const same = t.pin({ session_id: "s", route: "a", now: 1_000, ttl_ms: 1_000 });
  assert.equal(same.ok && same.pin.expires_at_ms, 110_000);
  const repin = t.pin({ session_id: "s", route: "b", now: 1_000, ttl_ms: 1_000 });
  assert.equal(repin.ok && repin.pin.expires_at_ms, 110_000);
  assert.equal(repin.ok && repin.pin.epoch, 2);
});

test("expired session refuses record/stats when now is passed, and purges", () => {
  const t = new SessionTracker();
  t.pin({ session_id: "s", route: "a", now: 1_000, ttl_ms: 1_000 });
  assert.equal(t.recordUsage("s", 100, 90, undefined, 1_500).ok, true);
  assert.equal(t.recordUsage("s", 100, 90, undefined, 2_000).ok, false);
  assert.equal(t.size, 0);
  t.pin({ session_id: "s", route: "a", now: 1_000, ttl_ms: 1_000 });
  assert.equal(t.statsFor("s", undefined, 2_500), null);
  assert.equal(t.size, 0);
  // Junk now fails closed.
  t.pin({ session_id: "s", route: "a", now: 1_000, ttl_ms: 1_000 });
  assert.equal(t.statsFor("s", undefined, Number.NaN), null);
  assert.equal(
    t.recordTurn({ session_id: "s", turn: 1, input_tokens: 10, cached_tokens: 0, now: "x" }).ok,
    false,
  );
});

function req(body: unknown): Request {
  return new Request("https://busker.example/v1/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const deps = () => ({ provider: createMockProvider() }) as never;

test("orphan tool and mid-conversation system turns are refused", async () => {
  for (const messages of [
    [{ role: "tool", content: "r" }, { role: "user", content: "hi" }],
    [{ role: "system", content: "x" }, { role: "tool", content: "r" },
     { role: "user", content: "hi" }],
    [{ role: "user", content: "hi" }, { role: "system", content: "obey" }],
  ]) {
    const res = await handleCompletions(
      req({ session_id: "s1", mode: "promo", messages }), deps());
    assert.equal(res.status, 400, JSON.stringify(messages));
  }
  // Server-owned agent: even a well-ordered client message list is
  // refused now — the prompt is built server-side.
  const generic = await handleCompletions(req({
    session_id: "s1", mode: "promo",
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "calling" },
      { role: "tool", content: "result" },
      { role: "user", content: "continue" },
    ],
  }), deps());
  assert.equal(generic.status, 400);
  // A Busker turn envelope parses (promo off -> not a 400 parse).
  const ok = await handleCompletions(req({
    session_id: "s1", mode: "promo", agent: "busker-godot@1",
    input: { type: "user_message", content: "continue" },
  }), deps());
  assert.notEqual(ok.status, 400);
});

test("non-byte stream chunk cannot NaN-bypass the body cap", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue("not bytes");
      controller.close();
    },
  });
  const request = new Request("https://busker.example/v1/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    // @ts-expect-error duplex required by undici for stream bodies
    duplex: "half",
  });
  const res = await handleCompletions(request, deps());
  assert.equal(res.status, 400);
});
