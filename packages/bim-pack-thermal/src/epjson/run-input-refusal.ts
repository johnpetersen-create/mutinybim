// SPDX-License-Identifier: Apache-2.0

/**
 * A run can't be made as asked. Each problem says what to add or change.
 * Solvers return it as a failed result (`refusedRun`) and scripts throw it in
 * the kit's own words, so a new run input needs no handling of its own.
 */
export class RunInputRefusal extends Error {
  constructor(
    summary: string,
    /** The diagnostic code a failed result carries. */
    readonly code: string,
    readonly problems: readonly string[],
  ) {
    super(`${summary}: ${problems.join(" ")}`);
    this.name = "RunInputRefusal";
  }
}
