/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase S-545: the steel a shear plate fabrication export reads. The sheet is live views of the model and draws no
 * plate, bolt or weld, and the exporter makes its files from the same three elements.
 */
import { asElementId, buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { SHEAR_PLATE_GROUP, SHEAR_PLATE_IDS, SHEAR_PLATE_SHEET } from "../src/seed/showcase-shear-plate-fabrication";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const IN = 25.4, model = createShowcaseDemoModel("showcase-s545");
const CONNECTION = {
  beam: SHEAR_PLATE_IDS.beam, startColumn: SHEAR_PLATE_IDS.start, endColumn: SHEAR_PLATE_IDS.end, source: "Synthetic Showcase values", columnFace: "flange", plateSide: [0, 1],
  plateThickness: 0.4375 * IN, plateWidth: 5 * IN, plateHeight: 9 * IN, plateGrade: "A36", plateTopBelowBeamTop: 3 * IN,
  boltDiameter: 0.75 * IN, holeDiameter: 0.8125 * IN, boltGrade: "A325", boltLength: 2 * IN, boltRows: 3, boltPitch: 3 * IN, boltVerticalEdge: 1.5 * IN, boltLineFromColumn: 3 * IN, firstBoltBelowBeamTop: 4.5 * IN,
  weldType: "fillet_both_sides", weldSize: 0.3125 * IN, beamEndGap: 0.5 * IN, drawingUnits: "feet_inches", paper: "ANSI-B",
};
const files = (m: ModelState) => withModelStatePacks(m, () => exportTo("struct.shear_plate_fabrication", { model: m, project: { id: "showcase", name: "Showcase" }, timeStamp: "2026-12-30T00:00:00Z", scope: { kind: "elements", ids: Object.values(SHEAR_PLATE_IDS).map(asElementId) }, options: CONNECTION }));

describe("Showcase S-545: the steel a shear plate fabrication export reads", () => {
  it("adds one beam and two columns, and nothing that stands for the connection", () => {
    const own = Object.values(model.elements).filter((el) => "groupId" in el && el.groupId === SHEAR_PLATE_GROUP);
    expect(own.map((el) => `${el.kind} ${el.id}`).sort()).toEqual([`beam ${SHEAR_PLATE_IDS.beam}`, `column ${SHEAR_PLATE_IDS.start}`, `column ${SHEAR_PLATE_IDS.end}`]);
    // Kept out of the campus schedules, the takeoff and the CAD export.
    expect(isShowcaseStudyGroup(SHEAR_PLATE_GROUP)).toBe(true);
    const drawn = Object.values(model.elements).filter((el) => "ownerId" in el && /s545/.test(String(el.ownerId)));
    expect(drawn.map((el) => String(el.id)).sort()).toEqual([...Object.values(SHEAR_PLATE_IDS).map((id) => `tag-${id}`), "note-s545-basis"].sort());
  });

  it("prints the marks, sections, grades and lengths from the model", () => {
    const scene = buildSheetSceneFor(model, SHEAR_PLATE_SHEET, { projectName: "Showcase" }), labels = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const mark of ["SP-B1", "SP-C1", "SP-C2"]) expect(labels.filter((s) => s === mark)).toHaveLength(2);
    expect(labels).toEqual(expect.arrayContaining(["W18×35", "W10×33", "A992", `20'-0"`]));
    expect(sceneToSvg(scene).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")).toContain("THIS SHEET DRAWS NONE");
    expect(sheetProof(model, SHEAR_PLATE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0 });
  });

  it("exports its files, follows a changed beam, and refuses one too shallow for the plate", () => {
    const text = (m: ModelState) => Buffer.from(files(m).bytes).toString("latin1"), made = files(model);
    expect(made.row).toMatchObject({ fileName: "NOT-FOR-FABRICATION_SP-B1-shear-plates.zip", counts: { drawings: 2, nc1: 2, bolts: 6 } });
    expect(text(model)).toContain("W18x35");
    const change = (elementId: string, section: string): ModelState => {
      const r = withUpgradePolicy(() => true, () => executeCommand(model, { type: "set_element_values", elementIds: [asElementId(elementId)], values: { "struct.section": section } }));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    };
    expect(text(change(SHEAR_PLATE_IDS.beam, "W21X44"))).toContain("W21x44");
    expect(() => files(change(SHEAR_PLATE_IDS.beam, "W12X26"))).toThrow(/Nothing was written/);
  });
});
