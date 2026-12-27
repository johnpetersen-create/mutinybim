// SPDX-License-Identifier: Apache-2.0
import { sha384, sha512 } from "@noble/hashes/sha2.js";
import { ARCHIVAL_CONTENT_DIGEST_ALGORITHM, sha256, toHex, utf8Bytes, type ContentDigest, type ContentDigestAlgorithm } from "./canonical";

// Command and script review checks are synchronous. Web Crypto is asynchronous.
// Keep the same wire format and default in browsers, workers and the isolated script runner.
const hashes = { sha256, sha384, sha512 } as const;

export function contentDigestOfSync(bytes: Uint8Array, algorithm: ContentDigestAlgorithm = ARCHIVAL_CONTENT_DIGEST_ALGORITHM): ContentDigest {
  return `${algorithm}:${toHex(hashes[algorithm](bytes))}`;
}

/** Another name for something whose own name may not be seen, always the same one. It is no secret: whoever guesses the name can check the guess. */
export const opaqueName = (name: string): string => toHex(sha512(utf8Bytes(name)).subarray(0, 12));
