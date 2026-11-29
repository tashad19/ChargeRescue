import { connection } from "next/server";
import { getFeed, type FeedEvent } from "@/lib/feed";

export async function GET(request: Request) {
  await connection();
  const feed = getFeed();
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: FeedEvent | ({ type: "snapshot" } & ReturnType<typeof feed.snapshot>)) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          cleanup();
        }
      };
      send({ type: "snapshot", ...feed.snapshot() });
      const unsubscribe = feed.subscribe(send);
      const heartbeat = setInterval(() => send({ type: "status", status: feed.snapshot().status }), 5_000);
      cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
      };
      request.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    },
  });
}
