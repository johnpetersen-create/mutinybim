// SPDX-License-Identifier: Apache-2.0
import type { Writable } from "node:stream";

interface MessageSocket {
  readonly readyState: number;
  readonly OPEN: number;
  readonly bufferedAmount: number;
  send(data: string): void;
}

/**
 * For Node hosts, pass the socket from the HTTP upgrade request. A burst of
 * presence broadcasts can share one TCP write. Each WebSocket send still
 * happens now, in order, and its bytes remain visible in bufferedAmount.
 */
export function presenceSender(socket: MessageSocket, stream: Writable): (data: string) => void {
  const limit = Math.min(16 * 1024, stream.writableHighWaterMark);
  let pending: ReturnType<typeof setImmediate> | undefined;
  let frames = 0;

  function flush() {
    if (!pending) return;
    clearImmediate(pending);
    pending = undefined;
    frames = 0;
    stream.uncork();
  }
  stream.once("end", flush);
  stream.once("close", flush);

  return data => {
    // At most three UTF-8 bytes per code unit and a four-byte server
    // header at this size. Leave other traffic and slow sockets alone.
    const buffered = socket.bufferedAmount;
    if (!data.startsWith('{"type":"presence",') || socket.readyState !== socket.OPEN ||
        !stream.writable || stream.writableNeedDrain || (!pending && (buffered || stream.writableCorked)) ||
        buffered + data.length * 3 + 4 > limit) {
      flush();
      socket.send(data);
      return;
    }
    if (!pending) {
      stream.cork();
      pending = setImmediate(flush);
    }
    try {
      socket.send(data);
    } catch (error) {
      flush();
      throw error;
    }
    if (++frames === 64 || stream.writableNeedDrain) flush();
  };
}
