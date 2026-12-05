import type { IncomingMessage, ServerResponse } from "http";

/**
 * AbortSignal that aborts when the HTTP response closes before it was
 * completely written (client disconnect) or when the request was already
 * aborted. Long-running restic operations receive it so they can stop
 * instead of running without a consumer.
 *
 * `req.destroyed` is deliberately not used: Node auto-destroys the request
 * stream once its body has been consumed, so every POST carrying a JSON
 * body would look disconnected by the time the handler runs. `req.aborted`
 * is true only when the client actually aborted the request.
 */
export function RequestAbortSignal(
  req: IncomingMessage,
  res: ServerResponse,
): AbortSignal {
  const controller = new AbortController();
  const abortIfIncomplete = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort();
    }
  };
  if (req.aborted || res.destroyed) {
    controller.abort();
    return controller.signal;
  }
  res.once("close", abortIfIncomplete);
  return controller.signal;
}
