/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
// SPDX-License-Identifier: Apache-2.0
import { solveGraph } from "../src/geometry/joint-graph";
import { auditGraph, type Body3 } from "../src/geometry/joint-graph-witness";
import { sectionalGraphRequest, sectionalPhases } from "../src/geometry/sectional-motion";

/** The 200 mm wall above a 3,000 by 2,400 mm opening. */
const header: Body3 = { id: "header", frame: -1, shape: { kind: "box", center: [0, 0, 2.7], half: [1.5, 0.1, 0.3] } };

/** What the motion engine itself finds with the door raised by `mm`, for `sectional-duct.ts`'s arithmetic to agree with. */
function hits(standoffMm: number, mm: number): boolean {
  const spec = { openingWidthMm: 3000, openingHeightMm: 2400, highLiftMm: 457, trackRadiusMm: 381, horizontalRunMm: 2400, sections: 6,
    panelGapMm: 8, trackLineYMm: 100 + standoffMm, rollerToPanelFaceMm: 25, panelThicknessMm: 51 };
  const at = 2.4 + mm / 1000;
  const phase = sectionalPhases(spec).find((p) => p.sTop[0] <= at && at <= p.sTop[1]);
  if (!phase) throw new Error("No phase holds that travel");
  const request = sectionalGraphRequest(spec, phase, { range: [at, at], obstacles: [header] });
  const got = auditGraph(solveGraph(request), request);
  expect(got.status).toBe("ok");
  const hit = got.status === "ok" && got.hit !== null ? got.cells[got.hit] : undefined;
  return hit?.outcome === "contact";
}

it("puts the top panel into the wall after 4 mm at 37.5 mm, and nowhere along the lift at 86 mm", () => {
  expect([3.9, 4.1, 100, 400].map((mm) => hits(37.5, mm))).toEqual([false, true, true, true]);
  expect([4.1, 100, 400, 700, 1500].map((mm) => hits(86, mm))).toEqual([false, false, false, false, false]);
});

it("checks the offset panels against the short header in every phase", () => {
  const spec = { openingWidthMm: 3000, openingHeightMm: 2400, highLiftMm: 457, trackRadiusMm: 381, horizontalRunMm: 2400, sections: 6,
    panelGapMm: 8, trackLineYMm: 100 + 37.5 - 300, rollerToPanelFaceMm: 25, panelThicknessMm: 51 };
  const low: Body3 = { id: "low", frame: -1, shape: { kind: "box", center: [0, 0, 2.5], half: [1.5, 0.1, 0.1] } };
  const phases = sectionalPhases(spec);
  expect(phases).toHaveLength(14);
  for (const phase of phases) {
    // Independent point controls for the continuous bound in checkSectionalDuct.
    const mid = (phase.sTop[0] + phase.sTop[1]) / 2;
    const request = sectionalGraphRequest(spec, phase, { range: [mid, mid], obstacles: [low] });
    expect(request.graph.pairs).toHaveLength(6);
    const proof = auditGraph(solveGraph(request), request);
    expect(proof).toMatchObject({ status: "ok", unpaired: [], hit: null, open: [], summary: { verdict: "clear" } });
  }
});
