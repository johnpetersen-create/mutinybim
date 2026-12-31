/**
 * Synthetic four-corner cable-net sail example using `@permitzip/bim-pack-fabric`'s
 * `fabric.force_density` calc through MutinyBIM's real pack calc harness.
 *
 * Cable net by force density only — not a fabric membrane, and says nothing
 * about wind, material stretch, or cutting patterns.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { FABRIC_CALC, FABRIC_PACK, type CableNetInput, type CableNetSolution } from "../src";

export interface FourCornerSailReport {
  readonly saddle: CableNetSolution;
  readonly flat: CableNetSolution;
  readonly saddleIssues: readonly string[];
  readonly flatIssues: readonly string[];
}

const SADDLE_NET: CableNetInput = {
  anchors_m: {
    A1: [2, 2, 1],
    A2: [-2, 2, -1],
    A3: [-2, -2, 1],
    A4: [2, -2, -1],
  },
  branches: [
    { from: "A1", to: "C", q_kN_per_m: 2 },
    { from: "A2", to: "C", q_kN_per_m: 2 },
    { from: "A3", to: "C", q_kN_per_m: 2 },
    { from: "A4", to: "C", q_kN_per_m: 2 },
  ],
};

const FLAT_TILTED_NET: CableNetInput = {
  anchors_m: {
    A1: [2, 2, 1.5],
    A2: [-2, 2, 0.5],
    A3: [-2, -2, -1.5],
    A4: [2, -2, -0.5],
  },
  branches: SADDLE_NET.branches,
};

export function runFourCornerSailExample(): FourCornerSailReport {
  const set = PackSet.create([...installedFirstPartyPacks(), FABRIC_PACK]);

  const saddleRes = runPackCalc(set, { calc: FABRIC_CALC.forceDensity, inputs: SADDLE_NET });
  if (!saddleRes.ok) throw new Error(`Saddle calc failed: ${saddleRes.reason}`);

  const flatRes = runPackCalc(set, { calc: FABRIC_CALC.forceDensity, inputs: FLAT_TILTED_NET });
  if (!flatRes.ok) throw new Error(`Flat-tilted calc failed: ${flatRes.reason}`);

  return {
    saddle: saddleRes.run.detail as CableNetSolution,
    flat: flatRes.run.detail as CableNetSolution,
    saddleIssues: saddleRes.run.issues.map((i) => `[${i.severity}] ${i.message}`),
    flatIssues: flatRes.run.issues.map((i) => `[${i.severity}] ${i.message}`),
  };
}

function fmtVec(v: readonly [number, number, number]): string {
  return `[${v.map((n) => n.toFixed(3)).join(", ")}]`;
}

export function formatFourCornerSailReport(report: FourCornerSailReport): string {
  const lines: string[] = [
    "MutinyBIM @permitzip/bim-pack-fabric — Four-Corner Cable-Net Example (fabric.force_density)",
    "Scope: pin-jointed cable net by Force Density Method (Schek 1974). Not a fabric membrane.",
    "",
    "1) Hyperbolic-paraboloid saddle (4 anchors, q = 2 kN/m per spoke):",
    `   Center C (m):      ${fmtVec(report.saddle.free_m["C"]!)}`,
    `   Geometry:          ${report.saddle.planar ? "PLANAR (flat)" : `3D curved (max out-of-plane ${report.saddle.outOfPlaneMax_m.toFixed(3)} m)`}`,
    `   Max residual (kN): ${report.saddle.equilibrium.maxResidual_kN.toExponential(2)}`,
    "   Pulls on anchors (kN, net -> anchor; reverse signs for support reaction):",
  ];
  for (const [id, vec] of Object.entries(report.saddle.pull_on_anchor_kN)) {
    lines.push(`     ${id}: ${fmtVec(vec)}  |F| = ${report.saddle.pullMagnitude_kN[id]!.toFixed(3)} kN`);
  }

  lines.push(
    "",
    "2) Flattened tilted sail (coplanar corners on z = 0.25x + 0.5y):",
    `   Center C (m):      ${fmtVec(report.flat.free_m["C"]!)}`,
    `   Geometry:          ${report.flat.planar ? "PLANAR (flat)" : "3D curved"}`,
    `   Max out-of-plane:  ${report.flat.outOfPlaneMax_m.toExponential(2)} m`,
    "   Issues:",
    ...report.flatIssues.map((m) => `     ${m}`),
  );

  return lines.join("\n");
}
