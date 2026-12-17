/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase S-505: footings of every kind drawn at their thickness. A strip
 * footing and a turned footing of the general footing class (as an IFC
 * import brings footings in) have a body and a volume from their stated
 * thickness, like the pad.
 */
import { buildSheetSceneFor, elementsAabb, evaluateScheduleV2, fieldProviderRegistry, measureElement, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { FOOTING_BODIES_SHEET, FOOTING_BODIES_SCHEDULE_VIEW, FOOTING_BODY_IDS, FOOTING_CONCRETE_SCHEDULE } from "../src/seed/showcase-footing-bodies";

const FT = 304.8;
const IN = 25.4;
const model: ModelState = createShowcaseDemoModel("showcase-s505");
const [pad, strip, turned] = FOOTING_BODY_IDS as [string, string, string];

it("draws each footing from its top of footing down by its thickness", () => {
  const z = (id: string) => {
    const box = elementsAabb(model, [id]);
    return box ? [Math.round(box.min.z), Math.round(box.max.z)] : null;
  };
  expect(z(pad)).toEqual([Math.round(-32 * IN), Math.round(-8 * IN)]);
  expect(z(strip)).toEqual([Math.round(-20 * IN), Math.round(-8 * IN)]);
  expect(z(turned)).toEqual([Math.round(-50 * IN), Math.round(-32 * IN)]);
  // The turned footing's plan box is the 12 × 4 ft block turned 30°.
  const t = elementsAabb(model, [turned])!;
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  expect(t.max.x - t.min.x).toBeCloseTo(Math.round(12 * FT) * c + Math.round(4 * FT) * s, 0);
});

it("schedules each footing's concrete from its thickness, with a grand total", () => {
  const ctx = { viewId: FOOTING_BODIES_SCHEDULE_VIEW, revision: model.revision, registry: fieldProviderRegistry() };
  expect(validateScheduleDefinition(model, FOOTING_CONCRETE_SCHEDULE, ctx)).toEqual([]);
  const rows = buildRowSet(model, FOOTING_CONCRETE_SCHEDULE, ctx);
  expect(evaluateScheduleV2(rows, FOOTING_CONCRETE_SCHEDULE).elementIds.flat().sort()).toEqual([...FOOTING_BODY_IDS].sort());
  const volume = (id: string) => measureElement(model.elements, model.elements[id]!)?.values["qto.volume"];
  const block = (w: number, d: number, tIn: number) => Math.round(w * FT) * Math.round(d * FT) * Math.round(tIn * IN) * 1e-9;
  expect(volume(pad)).toBeCloseTo(block(6, 6, 24), 9);
  expect(volume(strip)).toBeCloseTo(block(32, 2, 12), 9);
  expect(volume(turned)).toBeCloseTo(block(12, 4, 18), 9);
  const page = sceneToSvg(buildSheetSceneFor(model, FOOTING_BODIES_SHEET, { projectName: "Showcase" }));
  for (const text of ["FOOTING CONCRETE TAKEOFF", "FB-P1", "FB-S1", "FB-T1", "GRAND TOTAL"]) expect(page).toContain(text);
});

it("keeps S-505's labels clear", () => {
  expect(sheetProof(model, FOOTING_BODIES_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});
