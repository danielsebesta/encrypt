import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';

const LINGER_MS = 1000;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection']);

/**
 * Touches the request only once somebody reads the body: Node discards a body nobody started on, so the connection
 * stays usable. Readable.toWeb starts reading at once and then leaves the rest stuck on the connection.
 */
export function requestBody(req: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks = req.iterator({ destroyOnReturn: false });
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (cancelled) return;
      if (done) controller.close();
      else controller.enqueue(new Uint8Array(value));
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
}

/** Closing a socket with unread data resets it and can cost the client the answer, so the rest is discarded for a moment. */
async function discardRest(req: IncomingMessage): Promise<void> {
  req.removeAllListeners('readable');
  req.resume();
  await finished(req, { writable: false, signal: AbortSignal.timeout(LINGER_MS) }).catch(() => {});
}

export async function sendResponse(req: IncomingMessage, res: ServerResponse, response: Response) {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (!HOP_BY_HOP.has(name) && name !== 'set-cookie') headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  // A reader still waiting for the first byte also keeps Node from discarding the body.
  const started = req.readableDidRead || req.listenerCount('readable') > 0;
  if (started && !req.readableEnded) await discardRest(req);
  // A proxy would hand a connection with a half-read body to another visitor.
  if (started && !req.readableEnded) headers.connection = 'close';
  res.writeHead(response.status, response.statusText || undefined, headers);
  if (!response.body || req.method === 'HEAD') {
    await response.body?.cancel().catch(() => {});
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), res);
}
