// SPDX-License-Identifier: Apache-2.0
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, isJSONRPCErrorResponse, isJSONRPCRequest, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";
import { createParser } from "eventsource-parser";

/**
 * `fetch` for the tool client, so that a call whose answer stream ends early fails.
 *
 * The server answers a call's POST with an event stream. When that stream ends
 * before the answer, the SDK's transport reports it to `onerror` only, and the
 * call waits out its whole timeout. Here such a stream ends with the protocol's
 * own "connection closed" error for that call, so only that call fails, at once.
 * Nothing is sent again: the server may have done what the call asked.
 *
 * Two streams are left alone, because the transport reconnects them itself: the
 * GET stream for server messages, and an answer stream with an event ID to resume from.
 */
export const fetchWithClosedAnswers: FetchLike = async (url, init) => {
  const response = await fetch(url, init);
  if (init?.method !== "POST" || typeof init.body !== "string" || !response.body ||
      !/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")) return response;
  const request: unknown = JSON.parse(init.body);
  if (!isJSONRPCRequest(request)) return response;
  const { id } = request;

  let settled = false;
  let atLineStart = true;
  const events = createParser({
    onEvent: (event) => {
      // The SDK resumes after any event ID but only processes message events as replies.
      settled ||= Boolean(event.id) || ((!event.event || event.event === "message") && answers(event.data, id));
    },
  });
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      // A cut stream rejects and a closed one is done. Either way no more of the answer is coming.
      const { value } = await reader.read().catch(() => ({ value: undefined }));
      if (value) {
        events.feed(decoder.decode(value, { stream: true }));
        if (value.length) atLineStart = value.at(-1) === 10 || value.at(-1) === 13;
        controller.enqueue(value);
        return;
      }
      if (!settled) {
        const closed = { jsonrpc: "2.0", id, error: { code: ErrorCode.ConnectionClosed, message: "Connection closed" } };
        // Terminating a partial event with a blank line can turn a cut save into a
        // success. Clear its ID and mark it as a non-message before closing it.
        controller.enqueue(new TextEncoder().encode(`${atLineStart ? "" : "\n"}id:\nevent: incomplete\n\ndata: ${JSON.stringify(closed)}\n\n`));
      }
      controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
};

/** Whether an event holds the answer to this call. An unreadable event is not one. */
function answers(data: string, id: string | number): boolean {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return false;
  }
  return (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) && message.id === id;
}
