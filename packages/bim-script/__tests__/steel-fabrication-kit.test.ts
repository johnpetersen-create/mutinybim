// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `structural.exportShearPlateFabrication` from a script: one queued export with
 * the checked report, refusals that queue nothing, and finding it by what a
 * person asks for. The drawings and checks are tested in the Structural add-on.
 */
import { STRUCTURAL_PACK } from "@permitzip/bim-pack-structural";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { asElementId, asRevision, DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import type { Command } from "@permitzip/bim-kernel/commands";
import type { ModelState } from "@permitzip/bim-kernel/types";
import { building, defineScript, runScript, searchReference, sliceModel, structural, units, type ShearPlateFabricationReport, type ShearPlateFabricationSpec } from "../src";

const packs = PackSet.create([STRUCTURAL_PACK]), { in: inch, ft } = units;
const connection = {
  source: "Synthetic", columnFace: "flange", plateSide: { x: 0, y: 1 },
  plate: { thickness: inch(7 / 16), width: inch(5), height: inch(9), grade: "A36", topBelowBeamTop: inch(3) },
  bolts: { diameter: inch(3 / 4), hole: inch(13 / 16), grade: "A325", length: inch(2), rows: 3, pitch: inch(3), verticalEdge: inch(1.5), lineFromColumn: inch(3), firstBelowBeamTop: inch(4.5) },
  weld: { type: "fillet_both_sides", size: inch(5 / 16) }, beamEndGap: inch(0.5), drawingUnits: "feet_inches", paper: "ANSI-B",
} as const;

/** A model with a column of its own, which a script that leaves columns out of its reads doesn't get. */
function withOtherColumn(): ModelState {
  const levelId = asElementId("L0");
  const commands: Command[] = [
    { type: "create_level", levelId, name: "Yard", elevationMm: 0 },
    { type: "create_element", elementId: asElementId("far"), levelId, kind: "column", classId: "struct.column_steel", material: "steel", placement: { kind: "point", position: { x: 90000, y: 0 } }, size: { heightMm: 4000 }, values: { "struct.section": "W10X33" } },
  ];
  return commands.reduce<ModelState>((model, command) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, { modelId: "kit-steel", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

async function request(change: Partial<ShearPlateFabricationSpec>, kinds = ["beam", "column", "element_type"]) {
  const model = withOtherColumn();
  bindModelPacks(model.modelId, packs);
  let report: ShearPlateFabricationReport | undefined;
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const [startColumn, endColumn] = [0, 20].map((x) => building.column(ctx, { level, at: { x: ft(x), y: ft(0) }, section: "W10X33", grade: "A992", height: ft(14), rotationDeg: 90 }));
      const beam = building.beam(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, section: "W18X35", grade: "A992", baseOffset: ft(12), mark: "B1" });
      report = structural.exportShearPlateFabrication(ctx, { ...connection, beam, startColumn: startColumn ?? "", endColumn: endColumn ?? "", ...change });
    },
  });
  try {
    return { report, output: await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE]), values: {}, scriptHash: "steel", packs }), after: report };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

describe("shear plate fabrication files from a script", () => {
  it("queues one file and returns the checked report", async () => {
    const r = await request({ fileName: "for the shop.zip", label: "B1" });
    expect(r.error).toBeUndefined();
    expect(r.output).toMatchObject({ exports: [{ target: "struct.shear_plate_fabrication", fileName: "NOT-FOR-FABRICATION_for-the-shop.zip", label: "NOT FOR FABRICATION: B1", options: { plateHeight: 228.6, boltRows: 3, holeDiameter: 20.6375 } }] });
    expect(r.after).toMatchObject({ status: "NOT FOR FABRICATION", bolts: { count: 6 }, pieces: [{ provisionalMark: "TEMP-b1", lengthMm: 5823.458 }, { provisionalMark: "TEMP-p1", quantity: 2 }] });
    expect(r.after?.files).toHaveLength(6);
  });

  it.each<[string, Partial<ShearPlateFabricationSpec>, RegExp]>([
    ["a contradiction", { plate: { ...connection.plate, height: inch(10) } }, /plateHeight/],
    ["a missing part", { bolts: undefined as never }, /give plate, bolts, weld and plateSide/],
    ["a misspelled size", { plate: { ...connection.plate, thick: inch(1) } as never }, /thick/],
    ["a bare number", { beamEndGap: 0.5 as never }, /beamEndGap is a length/],
    ["another grade than the model's", { beamGrade: "A36" }, /A992 in the model and A36/],
  ])("refuses %s and queues nothing", async (_name, change, why) => {
    const r = await request(change);
    expect(r.output).toBeUndefined();
    expect(r.error).toMatch(why);
  });

  it("needs every beam and column", async () => expect((await request({}, ["beam"])).error).toMatch(/Add .*"column"/));

  it.each(["steel shop drawings NC1", "DSTV file for a beam", "shear tab fabrication drawing"])("is found by %s", (words) => {
    expect(searchReference(words).slice(0, 5).map((e) => e.name)).toContain("structural.exportShearPlateFabrication");
  });
});
