// SPDX-License-Identifier: Apache-2.0
/**
 * Object keys are `/`-separated paths with no `.` or `..` segment, no leading
 * or trailing `/`, no empty segment, no `\` and no control characters, at most
 * 1024 bytes in UTF-8 (S3's limit). Every store parses the keys it is given,
 * so a key can never reach outside its store; code that turns a key into a
 * path or a URL takes an `ObjectKey`, which only `parseObjectKey` makes. A
 * backend may refuse more names than these (a disk store refuses segments
 * starting `.partial`).
 */
import { InvalidObjectKey } from "./errors";
import { err, ok, type Result } from "./result";

declare const objectKeyBrand: unique symbol;

/** A key that passed `parseObjectKey`. */
export type ObjectKey = string & { readonly [objectKeyBrand]: true };

const CONTROL = /[\u0000-\u001f\u007f]/;
/** S3's limit on a key, in UTF-8 bytes. */
const MAX_KEY_BYTES = 1024;
const utf8 = new TextEncoder();

function keyProblem(key: string): string | null {
  if (key === "") return "it is empty";
  // A lone surrogate has no UTF-8 form: two such keys would share one file name and one place in a listing.
  if (!key.isWellFormed()) return "it isn't valid Unicode";
  if (key.length > MAX_KEY_BYTES || utf8.encode(key).length > MAX_KEY_BYTES) return `it is longer than ${MAX_KEY_BYTES} bytes`;
  if (key.includes("\\")) return "it contains a backslash";
  if (CONTROL.test(key)) return "it contains a control character";
  for (const segment of key.split("/")) {
    if (segment === "") return "it has an empty segment or a leading or trailing /";
    if (segment === "." || segment === "..") return `it has a "${segment}" segment`;
  }
  return null;
}

/**
 * Parse an object key from a caller's name.
 *
 * @param key - The name to parse.
 * @returns The key, or `InvalidObjectKey` saying which rule it breaks.
 */
export function parseObjectKey(key: string): Result<ObjectKey, InvalidObjectKey> {
  const problem = keyProblem(key);
  // SAFETY: keyProblem checked every rule ObjectKey stands for; this is the only place the brand is applied.
  return problem ? err(new InvalidObjectKey(key, problem)) : ok(key as ObjectKey);
}

/**
 * Whether `key` is a usable object key.
 *
 * @param key - The name to check.
 * @returns True when `parseObjectKey` would accept it.
 */
export function isObjectKey(key: string): key is ObjectKey {
  return keyProblem(key) === null;
}
