/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase S-539: ring grid lines are true arcs, labelled at their open ends, and the footings at their crossings follow a redrawn ring. */
import { buildSheetSceneFor, buildViewScene, gridArcOf, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { createShowcaseDemoModel } from "../src/seed";
import { RING_GRID_CENTER as C, RING_GRID_IDS, RING_GRID_PLAN_VIEW, RING_GRID_SHEET } from "../src/seed/showcase-ring-grid";

const FT = 304.8;
const model: ModelState = createShowcaseDemoModel("showcase-s539");
const fromCentre = (m: ModelState, id: string) => {
  const el = m.elements[id];
  if (el?.kind !== "component") throw new Error(`no footing ${id}`);
  return Math.hypot(el.position.x - C.x, el.position.y - C.y);
};

it("stores a full circle and two open rings", () => {
  const arcs = RING_GRID_IDS.rings.map((id) => {
    const g = model.elements[id];
    const arc = g?.kind === "grid" ? gridArcOf(g) : null;
    return arc && [Math.round(arc.radiusMm / FT), arc.full, Math.round((arc.sweep * 180) / Math.PI)];
  });
  expect(arcs).toEqual([[16, true, 360], [28, false, 340], [40, false, 200]]);
});

it("carries the footings when ring RB is redrawn", () => {
  const log = new Log(model);
  for (const id of RING_GRID_IDS.footings) expect(fromCentre(model, id)).toBeCloseTo(28 * FT, 0);
  const r = 9000;
  const at = (x: number) => ({ x: C.x + x, y: C.y });
  log.ok({ type: "set_element_placement", elementId: "x-ring-b", placement: { kind: "path", levelId: "L1", start: at(r), segments: [{ kind: "arc", to: at(-r), bulge: 1 }, { kind: "arc", to: at(r), bulge: 1 }], offsetMm: 0, lateral: "center" } });
  for (const id of RING_GRID_IDS.footings) expect(fromCentre(log.head, id)).toBeCloseTo(r, 0);
});

it("draws one bubble on the full ring and one at each open end, only on S-539, with no label over another", () => {
  const { scene } = buildViewScene(model, RING_GRID_PLAN_VIEW);
  const count = (label: string) => scene.primitives.filter((p) => p.kind === "text" && p.text === label).length;
  expect(["RA", "RB", "RC", "R1"].map(count)).toEqual([1, 2, 2, 2]);
  const page = (sheet: string) => sceneToSvg(buildSheetSceneFor(model, sheet, { projectName: "Showcase" }));
  expect(page(RING_GRID_SHEET)).toContain(">RB<");
  expect(page("sheet-s520")).not.toContain(">RB<");
  expect(page("sheet-s534")).not.toContain(">RB<");
  expect(sheetProof(model, RING_GRID_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});
