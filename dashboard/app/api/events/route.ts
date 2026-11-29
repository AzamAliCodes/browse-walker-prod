import { createTail } from "../../../lib/sse";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-sent events: the live trace of the newest run. */
export function GET(req: Request) {
  const tail = createTail();
  const enc = new TextEncoder();
  let timer: NodeJS.Timeout | undefined;
  let beat: NodeJS.Timeout | undefined;
  const stream = new ReadableStream({
    start(controller) {
      const send = (s: string) => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          stop();
        }
      };
      const stop = () => {
        clearInterval(timer);
        clearInterval(beat);
      };
      send("retry: 2000\n\n");
      const tick = () => tail.poll().forEach(send);
      tick();
      timer = setInterval(tick, 400);
      beat = setInterval(() => send(": keep-alive\n\n"), 15000);
      req.signal.addEventListener("abort", () => {
        stop();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      clearInterval(timer);
      clearInterval(beat);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" },
  });
}
