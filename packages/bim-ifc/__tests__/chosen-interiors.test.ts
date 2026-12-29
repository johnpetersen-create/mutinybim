/** @jest-environment node */
import { asElementId, type Ceiling } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { danglingReferences, exportIfc, IFC_EXPORT_TARGET, readStep, rootedEntities } from "../src";
import { num, ofType } from "./a13a-ifc-support";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const ceiling: Ceiling = {
  id: asElementId("lining"), version: 1, authoredRev: {}, kind: "ceiling", form: "flat",
  levelId: asElementId("lvl-1"), spaceId: asElementId("sp-101"), heightMm: 2600, thicknessMm: 16,
  outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 6000 }, { x: 0, y: 6000 }],
};
const project = { id: PROJECT_ID, name: "Sample kitchen" };
const input = (ids: string[], lining = ceiling) => ({
  model: syntheticModel([lining]), project, timeStamp: TIME_STAMP,
  scope: { kind: "elements" as const, ids: ids.map(asElementId) },
});

it("keeps the room height from the next storey without sending that storey or the parent space", () => {
  const selection = input(["room-101", "lining"]);
  const whole = exportIfc(selection).report.globalIds;
  const out = exportTo("ifc", selection);
  const file = readStep(new TextDecoder().decode(out.bytes));
  expect(danglingReferences(file)).toEqual([]);
  expect(ofType(file, "IFCBUILDINGSTOREY")).toHaveLength(1);
  expect(ofType(file, "IFCSPACE")).toHaveLength(1);
  expect(ofType(file, "IFCCOVERING")).toHaveLength(1);
  expect(ofType(file, "IFCEXTRUDEDAREASOLID").map((e) => num(e, 3))).toEqual(expect.arrayContaining([4000, 16]));
  const roots = rootedEntities(file).map((e) => e.globalId);
  expect(roots).toEqual(expect.arrayContaining([whole["room-101"], whole.lining]));
  expect(roots).not.toContain(whole["sp-101"]);
  expect(roots).not.toContain(whole["lvl-2"]);
  expect(IFC_EXPORT_TARGET.report?.(selection).counts).toEqual(out.row.counts);
});

it("refuses an open ceiling and a stale explicit level before writing any part of a selection", () => {
  const ids = ["room-101", "lining"];
  expect(() => exportTo("ifc", input(ids, { ...ceiling, form: "open_to_structure" }))).toThrow(/lining.*open to structure/i);
  expect(() => exportTo("ifc", input(ids, { ...ceiling, levelId: asElementId("missing") }))).toThrow(/lining.*no valid level/);
});

it("uses a room's explicit floor ahead of its partition and keeps its stated height", () => {
  const selection = input(["room-101"]);
  const room = selection.model.elements["room-101"];
  if (room?.kind !== "room") throw new Error("Missing test room");
  const onFloor = (level: string) => syntheticModel([{
    ...room, heightMm: 2650,
    placement: { kind: "area", levelId: asElementId(level), outline: room.outline, offsetMm: 75, vertical: "bottom" },
  }]);
  const out = exportTo("ifc", { ...selection, model: onFloor("lvl-2") });
  const file = readStep(new TextDecoder().decode(out.bytes));
  expect(ofType(file, "IFCBUILDINGSTOREY").map((e) => num(e, 9))).toEqual([4000]);
  expect(ofType(file, "IFCEXTRUDEDAREASOLID").map((e) => num(e, 3))).toEqual([2650]);
  expect(() => exportTo("ifc", { ...selection, model: onFloor("missing") })).toThrow(/room-101.*no valid level/);
});
