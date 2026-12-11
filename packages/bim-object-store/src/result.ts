// SPDX-License-Identifier: Apache-2.0
/**
 * The outcome of an operation that can fail in a known way: its value, or a
 * tagged error the caller handles or returns. Rejections are kept for defects.
 * The `ok` flag is this repo's usual result shape (`ReadResult`, `ParseResult`).
 *
 * @template T - The success value.
 * @template E - The known failure.
 */
export type Result<T, E extends Error> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/**
 * A successful result.
 *
 * @template T - The success value.
 * @param value - The value.
 * @returns The value as a successful result.
 */
export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

/**
 * A failed result.
 *
 * @template E - The known failure.
 * @param error - The failure.
 * @returns The failure as a result.
 */
export function err<E extends Error>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}

/**
 * The value of a result, for a caller whose own contract already reports
 * failures by rejecting (an existing host capability or startup code). The
 * tagged error is thrown as it is, so its message and fields reach the
 * caller's error handling.
 *
 * @template T - The success value.
 * @template E - The known failure.
 * @param result - The result to unwrap.
 * @returns The success value.
 * @throws The result's error, when it failed.
 */
export function valueOrThrow<T, E extends Error>(result: Result<T, E>): T {
  if (!result.ok) throw result.error;
  return result.value;
}
