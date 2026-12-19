/**
 * @jest-environment node
 *
 * Sheet A-1110: a stucco pavilion's facade trim, each piece one profile swept along a path
 * (`architecture.sweep`): a cornice all the way round its outside faces as one closed loop, a sill course under
 * the south windows and a half-round ridge cap, on a clay barrel tile gable roof. The trim schedule reads each
 * sweep's length and section; the 3D body is the kernel's mitred sweep.
 */
import { buildSheetSceneFor, evaluateScheduleV2, fieldProviderRegistry, sceneToSvg, sheetProof, storedViewportOverhangs } from "@permitzip/bim-kernel";
import { buildRowSet, validateScheduleDefinition } from "@permitzip/bim-kernel/schedules";
import { SWEEP_KIND_ROW, asSweep, sweepLengthMm } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";
import { showcaseInUnits } from "../src/seed/showcase";
import { MEDITERRANEAN_GROUP, MEDITERRANEAN_IDS, MEDITERRANEAN_SHEET, MEDITERRANEAN_TRIM_SCHEDULE, MEDITERRANEAN_VIEWS } from "../src/seed/showcase-mediterranean-facade";

const FT = 304.8;
const model = createShowcaseDemoModel();

it("draws A-1110 in its own group, hidden elsewhere, with every viewport on the page", () => {
  expect(model.elements[MEDITERRANEAN_SHEET]).toMatchObject({ kind: "sheet", number: "A-1110" });
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && (e as { number?: string }).number === "A-1110")).toHaveLength(1);
  expect(model.elements[MEDITERRANEAN_GROUP]).toMatchObject({ entry: { defaultVisibility: "hide" } });
  expect(storedViewportOverhangs(model, ["vp-a1110-south", "vp-a1110-axon", "vp-a1110-plan", "vp-a1110-trim"])).toEqual([]);
  expect(sheetProof(model, MEDITERRANEAN_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("runs the cornice round all four outside faces as one closed sweep, and the sill course and ridge cap straight", () => {
  const cornice = asSweep(model.elements[MEDITERRANEAN_IDS.cornice]!)!;
  // 24 x 16 ft centrelines, 8 in. walls: the outside faces are 24'-8" x 16'-8".
  expect(cornice.points).toHaveLength(5);
  expect(sweepLengthMm(cornice) / FT).toBeCloseTo(2 * (24 + 8 / 12) + 2 * (16 + 8 / 12), 2);
  expect(sweepLengthMm(asSweep(model.elements[MEDITERRANEAN_IDS.sillCourse]!)!) / FT).toBeCloseTo(24 + 8 / 12, 2);
  expect(sweepLengthMm(asSweep(model.elements[MEDITERRANEAN_IDS.ridgeCap]!)!) / FT).toBeCloseTo(27, 6);
  expect((model.elements[MEDITERRANEAN_IDS.roof] as { values?: Record<string, unknown> }).values?.["material.id"]).toBe("architecture.clay_barrel_tile");
});

it("gives each sweep a closed 3D body that projects out of the faces, with convex pieces for clash checks", () => {
  const elementSolid = (el: (typeof model.elements)[string], ctx: { elements: typeof model.elements; floorMm: number }) => SWEEP_KIND_ROW.solid!(el, ctx);
  {
    for (const id of [MEDITERRANEAN_IDS.cornice, MEDITERRANEAN_IDS.sillCourse, MEDITERRANEAN_IDS.ridgeCap]) {
      const solid = elementSolid(model.elements[id]!, { elements: model.elements, floorMm: 0 });
      expect(solid?.form).toBe("mesh");
      if (solid?.form !== "mesh") continue;
      expect(solid.convex?.length).toBeGreaterThan(0);
    }
    // The cornice reaches 10 in. past the south face (y = -4 in.) and hangs 12 in. below its 10 ft top.
    const cornice = elementSolid(model.elements[MEDITERRANEAN_IDS.cornice]!, { elements: model.elements, floorMm: 0 });
    if (cornice?.form !== "mesh") throw new Error("no cornice body");
    const ys = cornice.positionsMm.filter((_, i) => i % 3 === 1);
    const zs = cornice.positionsMm.filter((_, i) => i % 3 === 2);
    const southFace = -440_000 - (4 * 25.4);
    expect(Math.min(...ys)).toBeCloseTo(southFace - 10 * 25.4, 0);
    expect(Math.max(...zs)).toBeCloseTo(120 * 25.4, 0);
    expect(Math.min(...zs)).toBeCloseTo(108 * 25.4, 0);
  }
});

it("schedules each sweep's length and section, in both unit systems", () => {
  const ctx = { viewId: MEDITERRANEAN_VIEWS.trim, revision: model.revision, registry: fieldProviderRegistry() };
  expect(validateScheduleDefinition(model, MEDITERRANEAN_TRIM_SCHEDULE, ctx)).toEqual([]);
  const result = evaluateScheduleV2(buildRowSet(model, MEDITERRANEAN_TRIM_SCHEDULE, ctx), MEDITERRANEAN_TRIM_SCHEDULE);
  expect(result.elementIds.flat().sort()).toEqual([MEDITERRANEAN_IDS.cornice, MEDITERRANEAN_IDS.ridgeCap, MEDITERRANEAN_IDS.sillCourse].sort());
  for (const m of [model, showcaseInUnits(model, "metric")]) {
    expect(sheetProof(m, MEDITERRANEAN_SHEET, { projectName: "Showcase" }).counts.unit_leak).toBe(0);
    const page = sceneToSvg(buildSheetSceneFor(m, MEDITERRANEAN_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const text of ["A-1110 FACADE TRIM", "CR-1", "SC-1", "RC-1"]) expect(page).toContain(text);
    for (const length of m === model ? ["82'-8", "24'-8", "27'-0"] : ["25 197 mm", "8 230 mm"]) expect(page).toContain(length);
  }
});
