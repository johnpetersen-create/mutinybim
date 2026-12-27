/**
 * @jest-environment node
 *
 * #2117: the export's `counts.elements` follows one rule a reader can check against the file. It is every IfcElement
 * the file holds except feature elements (openings, voids): model records and the parts written for them alike, such
 * as a roof's body slab and a stair's flight. `counts.openings` counts every IfcOpeningElement: an opening nothing
 * fills, written as the hole itself, and the voids behind doors and windows.
 *
 * Fails before the fix: an unfilled opening written as an IfcOpeningElement counted as an element, the roof's slab
 * and the stair's flight did not, and there was no `openings` count.
 */
import { exportTo } from "@permitzip/bim-kernel/formats";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { isElementEntity, isFeatureElementEntity } from "../src/schema-ifc4x3";
import { exportIfc, readStep } from "../src";
import { PROJECT, ofType } from "./a13a-ifc-support";

const ROOM = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4000 },
  { x: 0, y: 4000 },
];

function building() {
  const m = twoLevels();
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, points: ROOM, closed: true });
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "101", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  m.ok({ type: "create_hosted", elementId: "o1", kind: "opening", openingType: "opening", hostId: "w-3", s: 3000, side: 1, size: { widthMm: 1000, heightMm: 2100 } });
  m.ok({ type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: ROOM } });
  m.ok({ type: "create_element", elementId: "s", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 4000, y: 1000 } } });
  return m.head;
}

describe("IFC export element counts (#2117)", () => {
  const model = building();
  const { text, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-22T00:00:00" });
  const file = readStep(text);
  const written = [...file.entities.values()].filter((e) => isElementEntity(e.type));

  it("the model has what the rule must cover: parts, an unfilled opening and a door's void", () => {
    expect(ofType(file, "IFCROOF")).toHaveLength(1);
    expect(ofType(file, "IFCSLAB").length).toBeGreaterThanOrEqual(1);
    expect(ofType(file, "IFCSTAIRFLIGHT").length).toBeGreaterThanOrEqual(1);
    expect(ofType(file, "IFCDOOR")).toHaveLength(1);
    // The door's void and the unfilled opening, written as the hole itself.
    expect(ofType(file, "IFCOPENINGELEMENT")).toHaveLength(2);
  });

  it("counts.elements is every IfcElement in the file that is not a feature element", () => {
    const elements = written.filter((e) => !isFeatureElementEntity(e.type));
    expect(report.counts.elements).toBe(elements.length);
  });

  it("counts.openings is every IfcOpeningElement in the file", () => {
    expect(report.counts.openings).toBe(ofType(file, "IFCOPENINGELEMENT").length);
    expect(written.filter((e) => isFeatureElementEntity(e.type))).toHaveLength(report.counts.openings);
  });

  it("byEntity agrees with the file for every element entity, and reaches the export row", () => {
    const byType = new Map<string, number>();
    for (const e of written) byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    const reported = Object.fromEntries(Object.entries(report.byEntity).filter(([entity]) => isElementEntity(entity)).map(([entity, n]) => [entity.toUpperCase(), n]));
    expect(reported).toEqual(Object.fromEntries(byType));
    const via = exportTo("ifc", { model, project: PROJECT, timeStamp: "2026-12-22T00:00:00", scope: { kind: "model" } });
    expect(via.row.byEntity).toEqual(report.byEntity);
    expect(via.row.counts).toMatchObject({ elements: report.counts.elements, openings: report.counts.openings });
  });
});
