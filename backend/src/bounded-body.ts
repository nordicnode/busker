// Bounded JSON body reads (PASS 351 selective hardening,
// nordicnode0012@gmail.com Space59 PASS 351, byok-quota
// 0bb5517d, alerts 4e276cc7; Space publishes no read/download
// actions, so repo-native port, not verbatim): a quota/alert
// body previously had no size bound — request.json() /
// response.json() would buffer an arbitrarily large body
// before any validation ran. Reads now stream with a hard
// byte cap and a time bound; oversize/hung/malformed throws
// and every caller fails closed. Late rejections swallowed.

const TIMED_OUT = Symbol("busker.bounded_body.timed_out");

/** Race one op against a bound; timeout throws `error`. */
export async function boundedOp<T>(
  op: Promise<T>,
  timeoutMs: number,
  error: string,
): Promise<T> {
  const tracked = Promise.resolve(op);
  tracked.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      tracked,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (raced === TIMED_OUT) throw new Error(error);
    return raced;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Read a text body with a hard byte cap (PASS 357 selective,
 * auth c627761f / entitlement 1937b9af body bounded,
 * repo-native): Content-Length over the cap refuses before
 * reading; a lying/absent length is caught while streaming,
 * so an oversize body is never buffered whole before the
 * size check. Throws `error` on oversize/malformed length
 * and `timeoutError` (default `error`) on timeout — callers
 * fail closed. PASS 359 adds the identical helper for the
 * operator/waitlist bodies; coordinate on merge. */
export async function readBoundedText(
  body: ReadableStream<Uint8Array> | null,
  headers: Headers | undefined,
  maxBytes: number,
  timeoutMs: number,
  error: string,
  timeoutError: string = error,
): Promise<string> {
  const declared = headers?.get("content-length");
  if (declared !== null && declared !== undefined) {
    if (!/^\d+$/.test(declared) || Number(declared) > maxBytes) {
      throw new Error(error);
    }
  }
  if (!body) throw new Error(error);
  const read = (async (): Promise<string> => {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* verdict stands */ }
          throw new Error(error);
        }
        chunks.push(value);
      }
    } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
    }
    const buf = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      buf.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(buf);
  })();
  return boundedOp(read, timeoutMs, timeoutError);
}

/** Read a JSON body with a hard byte cap; see readBoundedText.
 * Throws on oversize, timeout, or malformed JSON. */
export async function readBoundedJson(
  body: ReadableStream<Uint8Array> | null,
  headers: Headers | undefined,
  maxBytes: number,
  timeoutMs: number,
  error: string,
  timeoutError: string = error,
): Promise<unknown> {
  const text = await readBoundedText(
    body, headers, maxBytes, timeoutMs, error, timeoutError);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(error);
  }
}
