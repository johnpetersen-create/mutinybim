import type { IncomingMessage } from "node:http";
import { isUint8Array } from "node:util/types";

function requestChunk(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return value;
  if (typeof value === "string") return Buffer.from(value);
  return isUint8Array(value) ? Buffer.from(value) : null;
}

/** Keep the socket open for the route's error response and drain rejected bodies. */
export async function readRequestBody(req: IncomingMessage, limit = Infinity): Promise<Buffer | "too large" | "invalid"> {
  const chunks: Buffer[] = [];
  let length = 0;
  let rejected: "invalid" | "too large" | undefined;
  const stream: AsyncIterable<unknown> = req.iterator({ destroyOnReturn: false });
  for await (const value of stream) {
    const chunk = requestChunk(value);
    if (!chunk) {
      rejected = "invalid";
      break;
    }
    length += chunk.length;
    if (length > limit) {
      rejected = "too large";
      break;
    }
    chunks.push(chunk);
  }
  if (rejected) {
    // Resume only after the iterator has detached its readable listener.
    req.resume();
    return rejected;
  }
  return Buffer.concat(chunks, length);
}

export async function requestJson(req: IncomingMessage): Promise<unknown> {
  const body = await readRequestBody(req, 64 * 1024);
  if (!Buffer.isBuffer(body)) return null;
  try { return JSON.parse(body.toString("utf8")); }
  catch { return null; }
}
