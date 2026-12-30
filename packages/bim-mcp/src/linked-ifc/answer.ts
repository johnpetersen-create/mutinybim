// SPDX-License-Identifier: Apache-2.0
import type { OwnerFacts } from "@permitzip/bim-ifc/linked/owner-facts";

/** Most the worker may print for one file. Past it the reader has nothing of the file at all. */
export const MAX_ANSWER_BYTES = 12 * 1024 ** 2;

interface Answer {
  readonly elements: readonly { owner?: number }[];
  readonly owners?: readonly OwnerFacts[];
  readonly columns?: unknown;
  readonly skipped: number;
}

/** The worker's answer as text. Where the owners' facts make it too long they are left out, and the objects are told by their class alone. */
export function answerText({ owners, ...answer }: Answer, limit = MAX_ANSWER_BYTES): string {
  const text = JSON.stringify(owners?.length ? { ...answer, owners } : answer);
  if (!owners?.length || Buffer.byteLength(text) <= limit) return text;
  return JSON.stringify({ ...answer, elements: answer.elements.map(({ owner: _owner, ...element }) => element) });
}
