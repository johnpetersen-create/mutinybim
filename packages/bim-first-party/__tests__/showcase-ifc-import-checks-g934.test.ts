/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-934 (#2339): six objects come in through the kernel's import path with the reader's object receipt on,
 * and the sheet lists the receipt's class, storey, system and slab checks for each: Preserved, Changed, Unread and
 * Not carried all appear. The demo sits clear of every other sheet's.
 */
import { buildViewScene, validateModel, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
import { IFC_IMPORT_CHECKS_IDS, IFC_IMPORT_CHECKS_ORIGIN, IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID, IFC_IMPORT_CHECKS_SHOWCASE_SHEET, IFC_IMPORT_CHECKS_SYSTEM_ID } from "../src/seed/showcase-ifc-import-checks";

const model: ModelState = createShowcaseDemoModel("showcase-g934");
const ours = new Set<string>([...Object.values(IFC_IMPORT_CHECKS_IDS), IFC_IMPORT_CHECKS_SYSTEM_ID, IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID]);

function tableRows(): Record<string, string>[] {
  const table = model.elements["view-g934-ifc-import-checks"];
  return Reflect.get(Reflect.get(Reflect.get(Reflect.get(table ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];
}

it("lands the two walls, two slabs and the duct in its system", () => {
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.wall]?.kind).toBe("wall");
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.wallTwice]?.kind).toBe("wall");
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.floor]?.kind).toBe("slab");
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.sunken]?.kind).toBe("slab");
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.duct]).toMatchObject({ kind: "run_segment", systemId: IFC_IMPORT_CHECKS_SYSTEM_ID });
});

it("reads the pipe's system as a hot water return, not the supply its name also says", () => {
  expect(model.elements[IFC_IMPORT_CHECKS_IDS.pipe]).toMatchObject({ kind: "run_segment", systemId: IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID });
  expect(model.elements[IFC_IMPORT_CHECKS_RETURN_SYSTEM_ID]).toMatchObject({ kind: "mep_system", systemKind: "domestic_hot_water_return" });
  expect(JSON.stringify(Object.values(model.elements).filter((el) => JSON.stringify(el).includes("note-g934-ifc-import-checks")))).toContain("came in as: Domestic hot water return.");
});

it("keeps the imported examples out of the campus wall inventory and quantity takeoffs", () => {
  for (const id of Object.values(IFC_IMPORT_CHECKS_IDS)) {
    const el = model.elements[id];
    expect(isShowcaseStudyGroup(el && "groupId" in el ? el.groupId : undefined)).toBe(true);
  }
});

it("explains the omitted wall profile on the sheet instead of inventing solid material", () => {
  expect(model.elements["imp.showcase-ifc-checks.0cHeCkWaLlBoUnD0dQX3x7"]).toBeUndefined();
  expect(JSON.stringify(model.elements["note-g934-ifc-import-checks"])).toContain("W-CHK-3 stays linked because only the outside size");
});

it("draws all six checked objects in the plan", () => {
  const { primitives } = buildViewScene(model, "view-g934-ifc-import-checks-plan", [], { traceSources: true }).scene;
  const drawn = new Set(primitives.filter((p) => p.kind !== "text").map((p) => p.source?.elementId));
  for (const id of Object.values(IFC_IMPORT_CHECKS_IDS)) expect(drawn.has(id)).toBe(true);
});

it("puts G-934 in the sheet list once, its table read from the receipt's object checks", () => {
  expect(model.elements[IFC_IMPORT_CHECKS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-934" });
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-934")).toHaveLength(1);
  expect(tableRows().map((r) => [r.object, r.check, r.file, r.landed, r.result])).toEqual([
    ["W-CHK-1", "IFC class", "IfcWall", "IfcWall", "Preserved"],
    ["W-CHK-1", "Building storey", "0cHeCkStOrEyL1dQX3x8v1", "None", "Not carried"],
    ["W-CHK-2", "IFC class", "IfcWallStandardCase", "IfcWall", "Changed"],
    ["W-CHK-2", "Building storey", "Not stated", "None", "Unread"],
    ["F-CHK-1", "IFC class", "IfcSlab", "IfcSlab", "Preserved"],
    ["F-CHK-1", "Building storey", "0cHeCkStOrEyL1dQX3x8v1", "None", "Not carried"],
    ["F-CHK-1", "Slab bottom elevation", "-200 mm", "-200 mm", "Preserved"],
    ["F-CHK-1", "Slab thickness", "200 mm", "200 mm", "Preserved"],
    ["F-CHK-2", "IFC class", "IfcSlab", "IfcSlab", "Preserved"],
    ["F-CHK-2", "Building storey", "0cHeCkStOrEyL1dQX3x8v1", "None", "Not carried"],
    ["F-CHK-2", "Slab bottom elevation", "-500 mm", "-500 mm", "Preserved"],
    ["F-CHK-2", "Slab thickness", "200 mm", "200 mm", "Preserved"],
    ["D-CHK-1", "IFC class", "IfcDuctSegment", "IfcDuctSegment", "Preserved"],
    ["D-CHK-1", "Building storey", "0cHeCkStOrEyL1dQX3x8v1", "None", "Not carried"],
    ["D-CHK-1", "Distribution system", "0cHeCkSuPpLyAiRdQX3x81", "0cHeCkSuPpLyAiRdQX3x81", "Preserved"],
    ["P-CHK-1", "IFC class", "IfcPipeSegment", "IfcPipeSegment", "Preserved"],
    ["P-CHK-1", "Building storey", "0cHeCkStOrEyL1dQX3x8v1", "None", "Not carried"],
    ["P-CHK-1", "Distribution system", "0cHeCkHoTrEtUrNdQX3x82", "0cHeCkHoTrEtUrNdQX3x82", "Preserved"],
  ]);
  const note = JSON.stringify(model.elements["note-g934-ifc-import-checks"] ?? Object.values(model.elements).find((e) => JSON.stringify(e).includes("note-g934-ifc-import-checks")));
  expect(note).toContain("not a whole-file fidelity check");
});

it("keeps clear of the rest of the Showcase", () => {
  const { x, y } = IFC_IMPORT_CHECKS_ORIGIN;
  // The demo spans 6.5 m by 11.5 m round its origin; nothing else lies within 30 m of that.
  const near = (p: { x: number; y: number }) => p.x > x - 30_000 && p.x < x + 37_000 && p.y > y - 33_500 && p.y < y + 39_000;
  const points = (el: BimElement): { x: number; y: number }[] => {
    const r = el as { position?: { x: number; y: number }; start?: { x: number; y: number }; end?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; placement?: { outline?: readonly { x: number; y: number }[]; position?: { x: number; y: number } } };
    return [r.position, r.start, r.end, ...(r.outline ?? []), ...(r.placement?.outline ?? []), r.placement?.position].filter((p): p is { x: number; y: number } => !!p && typeof p.x === "number" && typeof p.y === "number");
  };
  const others = Object.values(model.elements).filter((el) => !ours.has(el.id) && el.kind !== "view" && el.kind !== "sheet" && points(el).some(near));
  expect(others.map((el) => el.id)).toEqual([]);
});

it("leaves the model valid", () => {
  const issues = validateModel(model).filter((i) => i.elementIds?.some((id) => ours.has(id) || id.includes("g934")));
  expect(issues).toEqual([]);
});
