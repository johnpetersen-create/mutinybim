// SPDX-License-Identifier: Apache-2.0
export const IMPORT_LIMITS = {
  /** File size. */
  bytes: 25 * 1024 * 1024,
  vertices: 500_000,
  triangles: 300_000,
  /** Largest extent after scaling (a 300 m body is a wrong unit, not a part). */
  extentMm: 300_000,
} as const;

export class ImportBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportBodyError";
  }
}
