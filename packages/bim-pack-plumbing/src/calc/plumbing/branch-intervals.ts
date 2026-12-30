/** IPC 202: a branch interval is 8 ft (2438 mm) or more of stack between horizontal branch connections, measured down from the highest. */
const BRANCH_INTERVAL_MM = 8 * 304.8;

export function branchIntervals(branchHeightsMm: readonly number[]): number {
  return Math.max(0, branchIntervalLoads(branchHeightsMm.map((heightMm) => ({ heightMm, dfu: 0 }))).length - 1);
}

/** The fixture units entering each branch interval of a stack, from its highest connection down. */
export function branchIntervalLoads(connections: ReadonlyArray<{ readonly heightMm: number; readonly dfu: number }>): number[] {
  const loads: number[] = [];
  let from = Infinity;
  for (const c of [...connections].sort((a, b) => b.heightMm - a.heightMm)) {
    if (from - c.heightMm < BRANCH_INTERVAL_MM - 1e-6) loads[loads.length - 1] = (loads[loads.length - 1] ?? 0) + c.dfu;
    else {
      loads.push(c.dfu);
      from = c.heightMm;
    }
  }
  return loads;
}
