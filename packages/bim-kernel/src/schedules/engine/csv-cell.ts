// SPDX-License-Identifier: Apache-2.0
import { contentDigestOfSync, parseContentDigest, sha384Digest, utf8Bytes, type ContentDigest } from "@permitzip/bim-authorship";

const FORMULA_START = /^[=+@\t\r\n]/;
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?\.\d+$/;

/** Keep formula checks consistent even when a spreadsheet trims leading spaces. */
export function csvRunsAsFormula(text: string): boolean {
  const trimmed = text.trimStart();
  return FORMULA_START.test(text) || FORMULA_START.test(trimmed) || (trimmed.startsWith("-") && !PLAIN_NUMBER.test(trimmed));
}

export const protectedText = (text: string): string => csvRunsAsFormula(text) ? `'${text}` : text;

/** Exact UTF-8 content digest (`sha384:<96 lowercase hex>`) of CSV bytes. */
export function scheduleCsvHashOfBytes(bytes: Uint8Array): ContentDigest {
  return sha384Digest(bytes);
}

/** Exact UTF-8 content digest (`sha384:<96 lowercase hex>`) of CSV text. */
export function scheduleCsvHash(text: string): ContentDigest {
  return sha384Digest(utf8Bytes(text));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verifies an optional `expectedCsvHash` against the exact UTF-8 CSV bytes.
 * Returns a plain-language refusal reason when malformed or mismatched, or
 * `null` when it matches.
 */
export function verifyExpectedCsvHash(bytes: Uint8Array, actualSha384: ContentDigest, expectedCsvHash: unknown): string | null {
  if (typeof expectedCsvHash !== "string") {
    return "expectedCsvHash must be a lowercase sha384:<96 hex> or sha512:<128 hex> digest (use csvHash from the dry run or CSV export).";
  }
  const parsed = parseContentDigest(expectedCsvHash);
  if (!parsed) {
    return "expectedCsvHash must be a lowercase sha384:<96 hex> or sha512:<128 hex> digest (use csvHash from the dry run or CSV export).";
  }
  if (parsed.alg !== "sha384" && parsed.alg !== "sha512") {
    return "expectedCsvHash must use sha384 or sha512 (lowercase sha384:<96 hex> or sha512:<128 hex>); sha256 is not accepted for CSV pins.";
  }
  const actual = parsed.alg === "sha384" ? actualSha384 : contentDigestOfSync(bytes, parsed.alg);
  if (!constantTimeEqual(actual, expectedCsvHash)) {
    return `The CSV does not match expectedCsvHash: expected ${expectedCsvHash}, got ${actual}. Review the changed CSV before applying it.`;
  }
  return null;
}

/** Expand the shortest round-tripping decimal without rounding small measures to zero. */
export function csvNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const plain = String(value);
  const e = plain.indexOf("e");
  if (e < 0) return plain;
  const digits = plain.slice(value < 0 ? 1 : 0, e).replace(".", "");
  const point = 1 + Number(plain.slice(e + 1));
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}
