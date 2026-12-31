/**
 * @jest-environment node
 *
 * A steel column whose section no catalogue has is written as a block of its overall size, and the report says so.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { asRevision, DEFAULT_SETTINGS, measureElement, planIfcImport } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "../src";
import { PROJECT } from "./a13a-ifc-support";

installFirstPartyAddOns();

function write(section: string | null, steel = true) {
  const m = twoLevels();
  m.ok({ type: "create_element", elementId: "col", levelId: "L1", kind: "column", ...(steel ? { classId: "struct.column_steel", material: "steel" as const } : { material: "concrete" as const }), placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 168, depthMm: 168, heightMm: 3000 }, ...(section ? { values: { "struct.section": section } } : {}) });
  const values = measureElement(m.head.elements, m.head.elements.col!)!.values;
  return { ...exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-30T00:00:00" }), values };
}

it.each(["PIPE6STD", "HSS6.625X0.280", "L6X4X1/2"])("names %s", (section) => {
  const { text, report, values } = write(section);
  expect(text).toContain("IFCRECTANGLEPROFILEDEF");
  expect(values["qto.length"]).toBe(3);
  expect(values["qto.volume"]).toBeUndefined();
  expect(text).toContain("'Length'");
  expect(text).not.toContain("'CrossSectionArea'");
  expect(text).not.toContain("'NetVolume'");
  const source = readIfcSource(text, { sourceId: "rt", label: "Round trip", disciplines: ["structure"] });
  const column = source.products.find((p) => p.sourceId === report.globalIds.col)!;
  expect(column.geometry.unread).toContain("placeholder block");
  const model = { modelId: "read", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const plan = planIfcImport(source, { model, referenceId: "ref", sourceKey: "rt" });
  expect(plan.records.some((r) => r.kind === "column")).toBe(false);
  expect(report.approximated).toEqual([{ elementId: "col", ifcClass: "IfcColumn", kind: "placeholder_body", why: expect.stringContaining(section) }]);
  expect(report.warnings).toContain(report.approximated[0]?.why);
});

it.each(["W10X33", "HSS6X6X1/4"])("%s keeps its real shape and isn't named", (section) => {
  const { text, report } = write(section);
  expect(text).toMatch(/IFCARBITRARY(CLOSED|PROFILEDEFWITHVOIDS)/);
  expect(text).toContain("'NetVolume'");
  expect(text).toContain("'CrossSectionArea'");
  expect(report.approximated).toEqual([]);
});

it("a rectangular concrete column, and one with no section stated, aren't named", () => {
  expect(write("24x24", false).report.approximated).toEqual([]);
  expect(write(null).report.approximated).toEqual([]);
  expect(write("24x24", false).values["qto.volume"]).toBeCloseTo(0.084672, 7);
  expect(write(null).values["qto.volume"]).toBeCloseTo(0.084672, 7);
});

it.each(["PIPE6STD", "HSS6X6X1/4"])("measures the type's %s on an unclassed steel column", (section) => {
  const m = twoLevels();
  m.ok({ type: "create_element_type", typeId: "profile", name: "Post", forKinds: ["column"], values: { "struct.section": section } });
  m.ok({ type: "create_element", elementId: "post", levelId: "L1", kind: "column", typeId: "profile", material: "steel",
    placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: 168, depthMm: 168, heightMm: 3000 } });
  const values = measureElement(m.head.elements, m.head.elements.post!)!.values;
  const { text, report } = exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-30T00:00:00" });
  if (section === "PIPE6STD") {
    expect(values["qto.volume"]).toBeUndefined();
    expect(text).not.toContain("'NetVolume'");
    expect(report.approximated[0]?.why).toContain(section);
  } else {
    expect(values["qto.volume"]).toBeCloseTo(0.01112901, 7);
    expect(text).toContain("'NetVolume'");
    expect(report.approximated).toEqual([]);
  }
});
