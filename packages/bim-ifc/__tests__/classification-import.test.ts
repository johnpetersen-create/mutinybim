/**
 * @jest-environment node
 *
 * Classification codes on IFC import (#2145). Another tool's file ties codes to its walls and wall types
 * (IfcRelAssociatesClassification → IfcClassificationReference → IfcClassification), and the import dropped them:
 * the walls came in with no codes. Each converted element now stores the codes the file gives it, its own first and
 * then its type's for every list it doesn't code itself, under a list named from the file's IfcClassification, and the
 * report says what it stored and names every code it left in the linked file, with the reason.
 *
 * Fails on main: the walls have no `classification` and the report has no `classification`.
 */
import { hasKeptSets, importedClassificationSystem, keptQuantitiesHold, keptSetsCurrent, landImport, planIfcImport, resolveClassification, withUpgradePolicy, type BimElement } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource, readStep } from "../src";
import { classificationRefsByObject } from "../src/import/classification-refs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { PROJECT } from "./a13a-ifc-support";

const codesOf = (r: BimElement | undefined) => (r && "classification" in r ? r.classification : undefined);

/** Four walls, two of one type; the file codes the type and three of the walls in three lists, and the fourth wall in none. */
function codedFile(): { text: string; walls: Record<string, string> } {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const ids = [1, 2, 3, 4].map((i) => t.wall("Level 1", `Wall ${i}`, [0, i * 2000], 6000, 200, 3000));
  const [w1, w2, w3, w4] = ids as [number, number, number, number];
  const wallType = t.type("IFCWALLTYPE", "Partition A", [w1, w2], "STANDARD");
  const masterformat = t.add("IFCCLASSIFICATION", "'CSI','2018',$,'MasterFormat 2018',$,$,$");
  const uniformat = t.add("IFCCLASSIFICATION", "$,$,$,'Uniformat II',$,$,$");
  // A division reference whose own reference sits in it: a code reached through a parent still names its list.
  const division = t.add("IFCCLASSIFICATIONREFERENCE", `$,'09',$,#${masterformat},$,$`);
  const typeCode = t.add("IFCCLASSIFICATIONREFERENCE", `$,'09 21 16','Gypsum board assemblies',#${division},$,$`);
  const ownCode = t.add("IFCCLASSIFICATIONREFERENCE", `$,'09 22 16',$,#${masterformat},$,$`);
  const otherOwn = t.add("IFCCLASSIFICATIONREFERENCE", `$,'09 29 00',$,#${masterformat},$,$`);
  const shell = t.add("IFCCLASSIFICATIONREFERENCE", `$,'C1010',$,#${uniformat},$,$`);
  // No list and no identification: the code is its Name, and it has nowhere to go.
  const loose = t.add("IFCCLASSIFICATIONREFERENCE", "$,$,'LOOSE-1',$,$,$");
  const rel = (members: readonly number[], ref: number) => t.add("IFCRELASSOCIATESCLASSIFICATION", `${t.guid()},$,$,$,(${members.map((m) => `#${m}`).join(",")}),#${ref}`);
  rel([wallType], typeCode);
  rel([w2], ownCode);
  // Two codes from one list on one wall: it keeps the first.
  rel([w3], shell);
  rel([w3], ownCode);
  // A separate reference with the same list and code adds neither a stored nor a refused code.
  rel([w3], t.add("IFCCLASSIFICATIONREFERENCE", `$,'09 22 16',$,#${masterformat},$,$`));
  rel([w3], otherOwn);
  rel([w4], loose);
  const length = t.add("IFCQUANTITYLENGTH", "'Length',$,$,6000.,$");
  const quantities = t.add("IFCELEMENTQUANTITY", `${t.guid()},$,'Qto_WallBaseQuantities',$,$,(#${length})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${w3}),#${quantities}`);
  const text = t.text();
  const file = readStep(text);
  const walls: Record<string, string> = {};
  ids.forEach((id, i) => {
    const e = file.entities.get(id);
    const g = e?.args[0];
    if (g?.kind === "string") walls[`w${i + 1}`] = g.value;
  });
  return { text, walls };
}

describe("classification codes on IFC import (#2145)", () => {
  it("reads each object's codes with its list name, through parent references, and IFC2X3's ItemReference", () => {
    const { text } = codedFile();
    const file = readStep(text);
    const byObject = classificationRefsByObject(file, [...file.entities.values()].filter((e) => e.type === "IFCRELASSOCIATESCLASSIFICATION"));
    const all = [...byObject.values()].flat();
    expect(all).toContainEqual({ system: "MasterFormat 2018", code: "09 21 16" });
    expect(all).toContainEqual({ system: "Uniformat II", code: "C1010" });
    expect(all.filter((c) => c.code === "09 22 16")).toHaveLength(2);
    expect(all).toContainEqual({ system: null, code: "LOOSE-1" });
    // IFC2X3 writes the code in the same place, as ItemReference.
    const legacy = readStep(["ISO-10303-21;", "HEADER;", "FILE_SCHEMA(('IFC2X3'));", "ENDSEC;", "DATA;",
      "#1=IFCCLASSIFICATION('CSI','2004',$,'MasterFormat 2004');",
      "#2=IFCCLASSIFICATIONREFERENCE($,'09250',$,#1);",
      "#3=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'W',$,$,$,$,$);",
      "#4=IFCRELASSOCIATESCLASSIFICATION('3O2Fr$t4X7Zf8NOew3FLOH',$,$,$,(#3),#2);",
      "ENDSEC;", "END-ISO-10303-21;"].join("\n"));
    expect(classificationRefsByObject(legacy, [...legacy.entities.values()].filter((e) => e.type === "IFCRELASSOCIATESCLASSIFICATION")).get(3)).toEqual([{ system: "MasterFormat 2004", code: "09250" }]);
  });

  it("stores the codes on the converted walls, its own over its type's, and names every code it leaves out", () => {
    const { text, walls } = codedFile();
    const source = readIfcSource(text, { sourceId: "coded", label: "Coded walls", disciplines: ["architecture"] });
    const w1 = source.products.find((p) => p.sourceId === walls.w1);
    expect(w1?.classifications).toEqual({ own: [], type: [{ system: "MasterFormat 2018", code: "09 21 16" }] });
    const plan = importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "coded", label: "Coded walls", disciplines: ["architecture"] });
    const record = (w: string) => plan.records.find((r) => r.id === plan.converted.get(walls[w] ?? ""));
    expect(codesOf(record("w1"))).toEqual([{ system: "ifc:masterformat_2018", code: "09 21 16" }]);
    expect(codesOf(record("w2"))).toEqual([{ system: "ifc:masterformat_2018", code: "09 22 16" }]);
    expect(codesOf(record("w3"))).toEqual([{ system: "ifc:uniformat_ii", code: "C1010" }, { system: "ifc:masterformat_2018", code: "09 22 16" }]);
    expect(codesOf(record("w4"))).toBeUndefined();
    const report = plan.report.classification;
    expect(report).toMatchObject({
      stored: 4, elements: 3, leftOut: 3,
      lists: [{ name: "MasterFormat 2018", system: "ifc:masterformat_2018", codes: 3 }, { name: "Uniformat II", system: "ifc:uniformat_ii", codes: 1 }],
    });
    expect(report?.leftOutCodes).toEqual(expect.arrayContaining([
      { sourceId: walls.w2, list: "MasterFormat 2018", code: "09 21 16", reason: "its own code 09 22 16 in that list wins over its type's" },
      { sourceId: walls.w3, list: "MasterFormat 2018", code: "09 29 00", reason: "it already has 09 22 16 in that list, and an element keeps one code a list" },
      { sourceId: walls.w4, list: null, code: "LOOSE-1", reason: "the file names no code list for it" },
    ]));
    expect(plan.report.notes).toContainEqual('Stored 4 classification codes on 3 elements, in "MasterFormat 2018" as ifc:masterformat_2018, "Uniformat II" as ifc:uniformat_ii.');
    expect(plan.report.notes).toContainEqual(expect.stringMatching(/^Left 3 classification codes in the linked file: /));
    // Landed, the codes read back as any stored code does.
    const landed = withUpgradePolicy(() => true, () => landImport(hostModel(), plan.records));
    expect(landed.dropped).toEqual([]);
    const wall = landed.model.elements[plan.converted.get(walls.w3 ?? "") ?? ""];
    // The file's quantity is current on arrival, even when the same wall also carries codes.
    expect(hasKeptSets(wall)).toBe(true);
    expect(wall && keptSetsCurrent(wall, landed.model.elements)).toBe(true);
    expect(wall && keptQuantitiesHold(wall, landed.model.elements)).toBe(true);
    expect(wall && resolveClassification(landed.model.elements, wall).map((c) => `${c.system} ${c.code} ${c.from}`)).toEqual(["ifc:uniformat_ii C1010 instance", "ifc:masterformat_2018 09 22 16 instance"]);
  });

  it("leaves every code out, with the reason, when the destination can't store codes", () => {
    const { text } = codedFile();
    const source = readIfcSource(text, { sourceId: "coded", label: "Coded walls", disciplines: ["architecture"] });
    const blocked = planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "v1", classificationBlocked: "the server can't store classification codes yet" });
    expect(blocked.records.some((r) => codesOf(r) !== undefined)).toBe(false);
    expect(blocked.report.classification).toMatchObject({ stored: 0, elements: 0, lists: [], leftOut: 7 });
    expect(blocked.report.classification?.leftOutCodes.every((c) => c.reason === "the server can't store classification codes yet")).toBe(true);
  });

  it("names a list by its id when the file writes one, and by a loaded list's name", () => {
    expect(importedClassificationSystem("firm:csi_2018")).toBe("firm:csi_2018");
    expect(importedClassificationSystem("Firm cost codes")).toBe("firm:cost_codes");
    expect(importedClassificationSystem("  Uniclass 2015 (Pr) ")).toBe("ifc:uniclass_2015_pr");
    expect(importedClassificationSystem("Système Française")).toBe("ifc:systeme_francaise");
    expect(importedClassificationSystem("分类")).toMatch(/^ifc:list_[0-9a-z]+$/);
    expect(importedClassificationSystem("x".repeat(200))).toHaveLength(96);
    const long = "Facility classification reference ".repeat(4);
    expect(importedClassificationSystem(long + "2018")).not.toBe(importedClassificationSystem(long + "2025"));
  });

  it("round trip: an export's codes come back in the lists they were stored in", () => {
    const m = twoLevels("coded-round-trip");
    m.ok({ type: "create_element_type", typeId: "wt", name: "Partition A", forKinds: ["wall"] });
    const wall = (id: string, y: number, typeId?: string) =>
      m.ok({ type: "create_element", elementId: id, levelId: "L1", kind: "wall", ...(typeId ? { typeId } : {}), size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
    wall("w1", 0, "wt");
    wall("w2", 2000, "wt");
    wall("w3", 4000);
    m.ok({ type: "set_classification", elementIds: ["wt"], system: "firm:csi_2018", code: "09 21 16" });
    m.ok({ type: "set_classification", elementIds: ["w2"], system: "firm:csi_2018", code: "09 22 16" });
    m.ok({ type: "set_classification", elementIds: ["w3"], system: "firm:cost_codes", code: "PL-01" });
    const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-28T00:00:00" });
    const plan = importIfc(out.text, { model: hostModel(), referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture"] });
    const back = (id: string) => codesOf(plan.records.find((r) => r.id === plan.converted.get(out.report.globalIds[id] ?? "")));
    expect(back("w1")).toEqual([{ system: "firm:csi_2018", code: "09 21 16" }]);
    expect(back("w2")).toEqual([{ system: "firm:csi_2018", code: "09 22 16" }]);
    expect(back("w3")).toEqual([{ system: "firm:cost_codes", code: "PL-01" }]);
  });
});
