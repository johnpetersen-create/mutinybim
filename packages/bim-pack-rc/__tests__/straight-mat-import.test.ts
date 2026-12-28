/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { importIfc } from "@permitzip/bim-ifc";
import { executeCommand, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { straightBarMat } from "@permitzip/bim-pack-structural";
import { measure } from "@permitzip/bim-units";
import { exported, ofType } from "../../bim-ifc/__tests__/a13a-ifc-support";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { buildBbsSchedule, decodeRebarSet, RC_COMMAND, RC_PACK } from "../src";

const mm = (value: number) => measure("length", value, "mm");

function matFile(level = "L1") {
  installFirstPartyAddOns();
  const mat = twoLevels("mat-source");
  for (const command of straightBarMat(level, {
    at: { x: mm(100), y: mm(200) }, xLength: mm(800), yLength: mm(600), xCount: 1, yCount: 1,
    diameter: mm(16), spacing: mm(100), bottomCenter: mm(-200), clearGap: mm(5), lower: "x", mark: "M",
  }, suffix => "bar-" + suffix)) mat.ok(command);
  return exported(mat.head);
}

function read(text: string, model: ModelState) {
  return importIfc(text, { model, sourceId: "source", referenceId: "link", sourceKey: "mat", label: "Mat", disciplines: ["structure"] });
}

it.each([["L1", 0], ["L2", 4000]] as const)("edits both directions of an upstream straight mat on %s and reopens the result", (level, z) => {
  const { text, file } = matFile(level);
  expect(ofType(file, "IFCEXTRUDEDAREASOLID")).toHaveLength(2);
  const base = twoLevels("mat-return").head;
  withPackSet(PackSet.create([RC_PACK]), () => withUpgradePolicy(() => true, () => {
    const plan = read(text, base);
    expect(plan.records).toHaveLength(2);
    const { model, dropped } = landImport(base, plan.records);
    expect(dropped).toEqual([]);
    const bars = Object.values(model.elements).filter(e => decodeRebarSet(e));
    const x = bars.find(e => decodeRebarSet(e)?.spec.barMark === "M-x-1");
    const y = bars.find(e => decodeRebarSet(e)?.spec.barMark === "M-y-1");
    if (!x || !y) throw new Error("Missing mat bars");
    expect(decodeRebarSet(x)?.importedPaths).toEqual([{ radiusMm: 8, pointsMm: [
      { x: -300, y: 200, z: z - 200 }, { x: 500, y: 200, z: z - 200 },
    ] }]);
    expect(decodeRebarSet(y)?.importedPaths).toEqual([{ radiusMm: 8, pointsMm: [
      { x: expect.closeTo(100), y: -100, z: z - 179 }, { x: expect.closeTo(100), y: 500, z: z - 179 },
    ] }]);
    expect(buildBbsSchedule(model.elements)).toMatchObject({ totalBarCount: 2, totalLengthM: 1.4 });
    const pointsMm = [{ x: -300, y: 200, z: z - 200 }, { x: 700, y: 200, z: z - 200 }];
    const edited = executeCommand(model, { type: RC_COMMAND.updateRebarSet, id: x.id, pathEdits: [{ index: 0, pointsMm }] });
    if (!edited.ok) throw new Error(edited.error.message);
    const saved = exported(edited.model);
    expect(ofType(saved.file, "IFCSWEPTDISKSOLID")).toHaveLength(2);
    const reopened = landImport(base, read(saved.text, base).records).model;
    const schedule = buildBbsSchedule(reopened.elements);
    expect(schedule.rows).toHaveLength(2);
    expect(schedule.rows.map(row => row.steelGrade)).toEqual(["Unspecified", "Unspecified"]);
    expect(schedule.totalLengthM).toBeCloseTo(1.6, 8);
    const first = Object.values(reopened.elements).find(e => decodeRebarSet(e)?.spec.barMark === "M-x-1");
    expect(decodeRebarSet(first)?.spec.steelGrade).toBeUndefined();
    expect(decodeRebarSet(first)?.spec.barSurface).toBeUndefined();
    expect(decodeRebarSet(first)?.importedPaths?.[0]?.pointsMm).toEqual(pointsMm);
  }));
});

it.each(["mixed", "bore", "wrong size", "wrong length", "partial"])("keeps a %s bar linked without losing its independently valid neighbour", (variant) => {
  const { text, file } = matFile();
  const solid = ofType(file, "IFCEXTRUDEDAREASOLID")[0]!;
  const sibling = ofType(file, "IFCEXTRUDEDAREASOLID")[1]!;
  const circle = ofType(file, "IFCCIRCLEPROFILEDEF")[0]!;
  const bar = ofType(file, "IFCREINFORCINGBAR")[0]!;
  const changed = text.split("\n").map(line => {
    if (variant === "wrong length" && line.startsWith(`#${bar.id}=`)) return line.replace(",800.,", ",850.,");
    if (variant === "wrong size" && line.startsWith(`#${bar.id}=`)) return line.replace(",16.,", ",20.,");
    if (variant === "bore" && line.startsWith(`#${circle.id}=`)) return line.replace("IFCCIRCLEPROFILEDEF", "IFCCIRCLEHOLLOWPROFILEDEF").replace(");", ",2.);");
    if (line.includes("IFCSHAPEREPRESENTATION") && line.includes(`(#${solid.id})`)) {
      if (variant === "mixed") return line.replace(`(#${solid.id})`, `(#${solid.id},#${sibling.id})`);
      if (variant === "partial") return line.replace(`(#${solid.id})`, `(#${solid.id},#999999)`);
    }
    return line;
  }).join("\n");
  expect(changed).not.toEqual(text);
  const base = twoLevels("mat-reject").head;
  withPackSet(PackSet.create([RC_PACK]), () => withUpgradePolicy(() => true, () => {
    const plan = read(changed, base);
    expect(plan.records).toHaveLength(1);
    expect(decodeRebarSet(plan.records[0])?.spec.barMark).toBe("M-y-1");
    expect(plan.report.classes.flatMap(c => c.linked)).toMatchObject([{ count: 1 }]);
  }));
});
