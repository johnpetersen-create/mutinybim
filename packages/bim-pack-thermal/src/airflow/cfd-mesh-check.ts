// SPDX-License-Identifier: Apache-2.0

export interface CheckCfdMeshesSpec {
  readonly limits: { readonly residual: number; readonly relativeImbalance: number; readonly speedDeltaMps: number };
  readonly runs: readonly {
    readonly caseId: string; readonly runId: string; readonly cells: number;
    readonly inletKgS: number; readonly outletKgS: number;
    readonly residuals: Readonly<Record<string, number>>;
    readonly speedMps: Readonly<Record<string, number>>;
  }[];
}
export interface CheckCfdMeshesResult {
  readonly passed: boolean;
  readonly runs: readonly { readonly runId: string; readonly relativeImbalance: number; readonly worstResidual: number }[];
  readonly changes: readonly { readonly from: string; readonly to: string; readonly worstProbe: string; readonly maxDeltaMps: number }[];
  readonly failures: readonly string[];
}

// Compare identical probe IDs and residual equations. The case ID must exclude mesh resolution.
export function checkCfdMeshes(spec: CheckCfdMeshesSpec): CheckCfdMeshesResult {
  const { runs, limits } = spec;
  const first = runs[0];
  const valid = (n: number) => Number.isFinite(n) && n >= 0;
  if (!first || !runs[1] || (runs.length === 3 && !runs[2]) || runs.length < 2 || runs.length > 3 || !first.caseId.trim() ||
      ![limits.relativeImbalance, limits.speedDeltaMps, limits.residual].every(valid) || limits.relativeImbalance >= 1) {
    throw Error("Supply two or three meshes and explicit non-negative tolerances with imbalance below one.");
  }
  const probes = Object.keys(first.speedMps).sort();
  const equations = Object.keys(first.residuals);
  const checks = (names: string[], values: Readonly<Record<string, number>>, cap: number) =>
    names.length > 0 && names.length <= cap && Object.keys(values).length === names.length &&
    names.every(k => k.trim() && Object.hasOwn(values, k) && valid(values[k] ?? NaN));
  const failures: string[] = [];
  const changes: CheckCfdMeshesResult["changes"][number][] = [];
  const seen = new Set<string>();
  const results = runs.map((run, i) => {
    const prev = runs[i - 1];
    if (!run.runId.trim() || seen.has(run.runId) || run.caseId !== first.caseId || !Number.isSafeInteger(run.cells) ||
        run.cells <= (prev?.cells ?? 0) || !valid(run.inletKgS) || !run.inletKgS || !valid(run.outletKgS) ||
        !checks(probes, run.speedMps, 512) || !checks(equations, run.residuals, 32)) {
      throw Error("Use distinct runs of one case, increasing cell counts, positive inlet flow and matching probes and equations.");
    }
    seen.add(run.runId);
    const measured = Math.abs(run.inletKgS - run.outletKgS) / run.inletKgS;
    if (!Number.isFinite(measured)) throw Error("The relative imbalance is too large to report. Check the mass flows.");
    // At the specified outlet boundary, subtracting first can produce a value just over
    // the limit (1 - 0.99). Require the boundary itself, not any nearby outlet flow.
    const limit = limits.relativeImbalance;
    const boundary = run.inletKgS * (run.outletKgS < run.inletKgS ? 1 - limit : 1 + limit);
    const relativeImbalance = measured > limit && measured - limit <= Number.EPSILON &&
      limit > 0 && run.outletKgS === boundary ? limit : measured;
    const worstResidual = Math.max(...Object.values(run.residuals));
    if (relativeImbalance > limits.relativeImbalance) failures.push(run.runId + " exceeds the mass imbalance limit.");
    if (worstResidual > limits.residual) failures.push(run.runId + " exceeds the residual limit.");
    if (prev) {
      let worstProbe = "", maxDeltaMps = -1;
      for (const k of probes) {
        const delta = Math.abs((run.speedMps[k] ?? NaN) - (prev.speedMps[k] ?? NaN));
        if (delta > maxDeltaMps) { maxDeltaMps = delta; worstProbe = k; }
      }
      changes.push({ from: prev.runId, to: run.runId, worstProbe, maxDeltaMps });
      if (maxDeltaMps > limits.speedDeltaMps) failures.push(run.runId + " exceeds the refinement tolerance at " + worstProbe + ".");
    }
    return { runId: run.runId, relativeImbalance, worstResidual };
  });
  return { passed: failures.length === 0, runs: results, changes, failures };
}
