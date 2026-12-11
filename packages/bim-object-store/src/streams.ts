// SPDX-License-Identifier: Apache-2.0

/**
 * Every chunk of a stream, as one array.
 *
 * @param body - The stream to read to its end.
 * @returns The bytes. Rejects when the stream errors, with the stream's own error.
 */
export async function readAll(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.byteLength;
  }
  return concat(chunks, length);
}

/**
 * Chunks joined into one array.
 *
 * @param chunks - The chunks, in order.
 * @param length - Their total length in bytes.
 * @returns The only chunk as it is, or a new array holding them all.
 */
export function concat(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const [only] = chunks;
  if (chunks.length === 1 && only) return only;
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * A stream of one array.
 *
 * @param bytes - The bytes the stream yields.
 * @returns A stream that yields `bytes` once and ends.
 */
export function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/**
 * Let go of bytes that won't be stored: a stream is cancelled, so its source
 * stops; whole bytes need nothing. A source that fails to cancel is ignored,
 * since nothing more is read from it.
 *
 * @param body - The bytes a put was given.
 */
export async function discard(body: Uint8Array | ReadableStream<Uint8Array>): Promise<void> {
  if (body instanceof Uint8Array) return;
  await body.cancel().catch(() => undefined);
}
