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

/** Read a JSON body with a hard byte cap. Content-Length over
 * the cap refuses before reading; a lying/absent length is
 * caught while streaming. Throws on oversize, timeout, or
 * malformed JSON — callers fail closed. */
export async function readBoundedJson(
  body: ReadableStream<Uint8Array> | null,
  headers: Headers | undefined,
  maxBytes: number,
  timeoutMs: number,
  error: string,
): Promise<unknown> {
  const declared = headers?.get("content-length");
  if (declared !== null && declared !== undefined) {
    if (!/^\d+$/.test(declared) || Number(declared) > maxBytes) {
      throw new Error(error);
    }
  }
  if (!body) throw new Error(error);
  const read = (async (): Promise<unknown> => {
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
    return JSON.parse(new TextDecoder().decode(buf)) as unknown;
  })();
  return boundedOp(read, timeoutMs, error);
}
