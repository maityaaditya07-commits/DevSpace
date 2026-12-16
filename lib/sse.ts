// Server-side wrapper for a model's event stream on its way to the browser. Two things break long replies:
//  - a provider that stops sending mid-reply: the browser would only see a cut connection ("network error"),
//    so the end is turned into a readable error event the client can act on (retry, fall back, or explain);
//  - long silences (a model thinking before it writes): some networks and proxies close a quiet connection,
//    so an SSE comment line, which every client ignores, is sent after each quiet stretch.

export const DROPPED = "The model provider stopped sending partway through the reply.";
export const HEARTBEAT_MS = 15_000;

export function resilientStream(upstream: ReadableStream<Uint8Array>, o: { heartbeatMs?: number } = {}): ReadableStream<Uint8Array> {
  const reader = upstream.getReader();
  const enc = new TextEncoder();
  const every = o.heartbeatMs ?? HEARTBEAT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        if (finished) return;
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          finished = true; // the browser went away
        }
      };
      const beat = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          send(": keepalive\n\n");
          beat();
        }, every);
      };
      beat();
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (finished) break;
            controller.enqueue(value);
            beat();
          }
        } catch {
          // A fresh line first, in case the provider stopped in the middle of one.
          send(`\ndata: ${JSON.stringify({ error: { message: DROPPED, code: 502 } })}\n\n`);
        } finally {
          clearTimeout(timer);
          if (!finished) {
            finished = true;
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        }
      })();
    },
    cancel(reason) {
      finished = true;
      clearTimeout(timer);
      return reader.cancel(reason).catch(() => {});
    },
  });
}
