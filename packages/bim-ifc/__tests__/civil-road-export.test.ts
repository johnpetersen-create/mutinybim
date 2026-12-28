/**
 * @jest-environment node
 *
 * A road's strips leave as their own IFC elements, each with a body: lanes and sidewalks as pavements, curbs as kerbs,
 * a verge as a named geographic element.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { commandSchema, withUpgradePolicy } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { danglingReferences, entityCounts, exportIfc, readStep } from "../src";

installFirstPartyAddOns();

it("writes each strip of a road as its own element", () => {
  const m = twoLevels("ifc-civil-road");
  withUpgradePolicy(() => true, () => {
    m.ok(commandSchema.parse({ type: "civil.create_alignment", id: "cl", name: "Mill Lane", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 60_000, y: 0, radiusMm: 30_000 }, { x: 60_000, y: 50_000 }] }));
    const lane = { use: "lane", widthMm: 3500, depthMm: 200 };
    m.ok(commandSchema.parse({ type: "civil.layout_road", roadId: "mill", name: "Mill Lane", alignmentId: "cl", left: [lane, { use: "curb", widthMm: 150, stepMm: 150, depthMm: 400 }, { use: "verge", widthMm: 1000, depthMm: 100 }], right: [lane] }));
  });
  const { text } = exportIfc({ model: m.head, project: { id: "4a7c9e21-8b3d-4f6a-9c12-7e5f8a2b4c6e", name: "Road" }, timeStamp: "2026-12-28T00:00:00Z" });
  const file = readStep(text);
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({ IFCALIGNMENT: 1, IFCALIGNMENTHORIZONTAL: 1, IFCALIGNMENTVERTICAL: 1, IFCPAVEMENT: 2, IFCKERB: 1, IFCGEOGRAPHICELEMENT: 1 });
  expect(text).toMatch(/=IFCKERB\('[^']+',[^,]*,'Curb, left'/);
  expect(text).not.toContain("IFCFURNISHINGELEMENT(");
  expect(text).toMatch(/=IFCALIGNMENT\([^;]*,#\d+,#\d+[,)]/);
  // Every strip has a placed shape.
  expect([...text.matchAll(/=IFC(?:PAVEMENT|KERB|GEOGRAPHICELEMENT)\(([^;]*)\);/g)].map((e) => /#\d+,#\d+/.test(e[1] ?? ""))).toEqual([true, true, true, true]);
});
