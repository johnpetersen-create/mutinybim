// SPDX-License-Identifier: Apache-2.0

export interface RankSupplyLayoutsSpec {
  readonly maxSpeedMps: number;
  readonly toleranceK: number;
  readonly probes: readonly { readonly id: string; readonly caseId: string; readonly targetC: number }[];
  readonly layouts: readonly {
    readonly id: string; readonly blockers: readonly string[];
    readonly diffusers: readonly { readonly id: string; readonly xyzMm: readonly [number, number, number] }[];
    readonly observations: Readonly<Record<string, { readonly runId: string; readonly speedMps: number; readonly operativeC: number }>>;
  }[];
}
export interface RankSupplyLayoutsResult {
  readonly proposal: string | null;
  readonly ranked: readonly { readonly id: string; readonly worst: number; readonly controllingProbe: string;
    readonly squared: number; readonly runs: readonly string[]; readonly diffusers: RankSupplyLayoutsSpec["layouts"][number]["diffusers"] }[];
  readonly excluded: readonly { readonly id: string; readonly reasons: readonly string[] }[];
}

// Array iteration skips holes. A missing observation is never a valid measurement.
function complete(values: readonly unknown[], limit: number): boolean {
  if (!Array.isArray(values) || !values.length || values.length > limit) return false;
  for (let i = 0; i < values.length; i++) if (!Object.hasOwn(values, i) || values[i] == null) return false;
  return true;
}

/** Minimax score uses fractions of project limits. Each probe ID represents a unique seat and case pair. */
export function rankSupplyLayouts(spec: RankSupplyLayoutsSpec): RankSupplyLayoutsResult {
  const { layouts, probes, maxSpeedMps, toleranceK } = spec;
  function unique(rows: readonly { readonly id: string }[], max: number) {
    return complete(rows, max) && rows.every(r => typeof r.id === "string" && r.id.trim()) && new Set(rows.map(r => r.id)).size === rows.length;
  }
  if (!unique(probes, 512) || !unique(layouts, 64) || ![maxSpeedMps, toleranceK].every(v => Number.isFinite(v) && v > 0) ||
      probes.some(p => typeof p.caseId !== "string" || !p.caseId.trim() || !Number.isFinite(p.targetC))) throw Error("Check limits and give 1–512 distinct seat-case probes and 1–64 layouts.");
  const ranked: RankSupplyLayoutsResult["ranked"][number][] = [];
  const excluded: RankSupplyLayoutsResult["excluded"][number][] = [];
  for (const layout of layouts) {
    const reasons = [...layout.blockers];
    if (!unique(layout.diffusers, 128) || layout.diffusers.some(d => !complete(d.xyzMm, 3) || d.xyzMm.length !== 3 || !d.xyzMm.every(Number.isFinite))) {
      reasons.push("Give distinct diffuser IDs and complete model coordinates.");
    }
    const runs = new Map<string, string>();
    let worst = -1, squared = 0, controllingProbe = "";
    for (const probe of probes) {
      const s = layout.observations && Object.hasOwn(layout.observations, probe.id) ? layout.observations[probe.id] : undefined;
      if (!s || typeof s.runId !== "string" || !s.runId.trim() || !Number.isFinite(s.speedMps) ||
          s.speedMps < 0 || !Number.isFinite(s.operativeC)) {
        reasons.push("Check the observation for " + probe.id);
        continue;
      }
      if (runs.has(probe.caseId) && runs.get(probe.caseId) !== s.runId) reasons.push("Mixed runs for " + probe.caseId);
      runs.set(probe.caseId, s.runId);
      const speed = s.speedMps / maxSpeedMps;
      const outside = s.operativeC < probe.targetC - toleranceK || s.operativeC > probe.targetC + toleranceK;
      // Keep a reading at the decimal boundary (e.g. 20.1 against 20 ± 0.1) at the limit.
      const offset = Math.min(1, Math.abs(s.operativeC - probe.targetC) / toleranceK);
      if (speed > 1 || outside) reasons.push(probe.id + " exceeds " + (speed > 1 ? "air speed" : "temperature tolerance"));
      const score = Math.max(speed, offset);
      if (score > worst) { worst = score; controllingProbe = probe.id; }
      squared += speed ** 2 + offset ** 2;
    }
    if (reasons.length) excluded.push({ id: layout.id, reasons });
    else ranked.push({ id: layout.id, worst, squared, controllingProbe, diffusers: layout.diffusers, runs: [...runs.values()] });
  }
  ranked.sort((a,b) => a.worst - b.worst || a.squared - b.squared || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { proposal: ranked[0]?.id ?? null, ranked, excluded };
}
