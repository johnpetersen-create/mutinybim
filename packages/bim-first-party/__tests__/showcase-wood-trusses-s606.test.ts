/**
 * @jest-environment node
 *
 * Showcase S-606: prefabricated wood trusses from their shop drawings. A bay of nine fink trusses and a two-ply girder,
 * their schedule with the supplier's reactions, and one of each other named shape.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { drawingCaps, buildSheetSceneFor, buildViewScene, elementClass, explainPlanVisibility, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { readWoodTruss } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { WOOD_TRUSS_GROUP, WOOD_TRUSS_IDS, WOOD_TRUSS_SHEET, WOOD_TRUSS_VIEWS } from "../src/seed/showcase-wood-trusses";

const model = createShowcaseDemoModel("showcase-s606");

describe("Showcase S-606: prefabricated wood trusses", () => {
  const svg = sceneToSvg(buildSheetSceneFor(model, WOOD_TRUSS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

  it("keeps both demo bearing walls out of the building inventory", () => {
    const schedule = model.elements["view-sched-walls"];
    if (schedule?.kind !== "view" || !schedule.props?.scheduleV2) throw new Error("A-103 wall schedule missing");
    const rows = openScheduleWithFallback(model, schedule.props.scheduleV2, { viewId: schedule.id, revision: model.revision }).rows();
    expect(rows.rowElementIds?.flat().length).toBeGreaterThan(0);
    for (const id of WOOD_TRUSS_IDS.walls) expect(rows.rowElementIds?.flat()).not.toContain(id);
    expect(sheetProof(model, "sheet-a103").counts.viewport_overhang).toBe(0);
  });

  it("places nine T1 and one T2, each an editable truss that reads back, hidden outside its sheet", () => {
    withModelStatePacks(model, () => {
      for (const id of [...WOOD_TRUSS_IDS.common, ...WOOD_TRUSS_IDS.girder]) {
        const el = model.elements[id];
        const type = el?.kind === "part" ? model.elements[el.typeId] : undefined;
        if (!el || type?.kind !== "part_type") throw new Error(`${id} isn't a placed part`);
        expect(elementClass(model.elements, el)).toBe("struct.wood_truss");
        expect(readWoodTruss(type.definition)).toMatchObject({ ok: true, changedByHand: [], shape: { warnings: [] } });
      }
    });
    expect(model.elements[WOOD_TRUSS_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
  });

  it("schedules each mark once, with the supplier's figures and blanks where none was given", () => {
    for (const text of ["WOOD TRUSS SCHEDULE", "9 ea", "fink", "per drawing", "6/12", "1,240 lbf", "310 lbf", "4,850 lbf", "EX-1001"]) expect(svg).toContain(drawingCaps(text));
    expect(svg).not.toContain("KING POST</");
  });

  it("draws the trusses on the framing plan and leaves them off the floor plan under them, which is cut at 4 ft", () => {
    const trusses = [...WOOD_TRUSS_IDS.common, ...WOOD_TRUSS_IDS.girder];
    const drawn = (viewId: string) => withModelStatePacks(model, () => explainPlanVisibility(model, viewId))?.elements.filter((e) => e.drawn).map((e) => e.id) ?? [];
    expect(drawn(WOOD_TRUSS_VIEWS.plan)).toEqual(expect.arrayContaining([...trusses, ...WOOD_TRUSS_IDS.walls]));
    expect(drawn(WOOD_TRUSS_VIEWS.floor).filter((id) => id.startsWith("s606-")).sort()).toEqual([...WOOD_TRUSS_IDS.walls]);
  });

  it("brings the trusses, their marks and the section marks back on the plan that asks for every discipline", () => {
    const words = (viewId: string) => withModelStatePacks(model, () => buildViewScene(model, viewId)).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(words(WOOD_TRUSS_VIEWS.every)).toEqual(expect.arrayContaining(["T1", "T2", "S-606"]));
    expect(words(WOOD_TRUSS_VIEWS.floor)).not.toContain("S-606");
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, WOOD_TRUSS_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
