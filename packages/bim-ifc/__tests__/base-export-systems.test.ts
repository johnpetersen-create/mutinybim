/**
 * @jest-environment node
 *
 * Writing an older import back onto its file when this version reads one of its systems as another kind. The import's
 * record says whether anyone edited the system: if nobody did, the file goes back byte for byte. Without a record that
 * can't be told, so it takes keepOriginal. An edit a person made is never left out unsaid.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { elementsOfKind, ifcImportRecord, landImport, landImportChunk, planIfcImport, type BimElement, type ImportSource, type ModelState } from "@permitzip/bim-kernel";
import * as renewedMarks from "../../bim-kernel/src/import/renewed-marks";
import { exportIfcOntoBase, readIfcFile } from "../src";
import { IfcBaseRefusal } from "../src/base-moves";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostModel } from "./i9-fixtures";
import { all, importInto, sha384 } from "./record-fixtures";
import { join, material, port, segment, start } from "./revit-mep-fixtures";

installFirstPartyAddOns();

interface Stated { readonly name: string; readonly objectType?: string; /** Null: an IfcSystem, which has none. Empty: none given. */ readonly type?: string | null }

/** Two joined pipes in a system called `stated`, or in none, and a cold water pipe apart from them: in system objects, or only in Revit's words. */
function fileWith(stated: Stated | null, words: boolean, valve = false): string {
  const t = start();
  const a = segment(t, "IFCPIPESEGMENT", "A", [0, 0, 3000], [3000, 0, 2900], { r: 24.13 }), b = segment(t, "IFCPIPESEGMENT", "B", [3000, 0, 2900], [6000, 0, 2800], { r: 24.13 });
  const cold = segment(t, "IFCPIPESEGMENT", "Cold", [0, 5000, 3000], [3000, 5000, 3000], { r: 24.13 });
  join(t, a.ports[1]!, b.ports[0]!);
  if (valve) {
    const id = t.product("Level 1", "IFCVALVE", "Valve", [0, 0, 0], t.body([t.extrude(t.rect(100, 60), 60, t.axis3([1000, 8000, 2970]))]), "$");
    const size = t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(38.1),$");
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${port(t, id, "Out", [1050, 8000, 3000], [1, 0, 0])}),#${t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_DistributionPortTypePipe',$,(#${size})`)}`);
  }
  const system = (name: string, objectType: string | undefined, type: string | null): number => {
    const said = `${t.guid()},$,'${name}',$,${objectType ? `'${objectType}'` : "$"}`;
    return type === null ? t.add("IFCSYSTEM", said) : t.add("IFCDISTRIBUTIONSYSTEM", `${said},$,${type ? `.${type}.` : "$"}`);
  };
  const cw: Stated = { name: "Domestic Cold Water" };
  for (const [ids, said, id] of [[[a.id, b.id], stated, "S 1"], [[cold.id], cw, "S 2"]] as const) {
    if (!said) continue;
    const { name, objectType, type = "NOTDEFINED" } = said;
    if (words) t.pset("Mechanical", [...ids], { "System Name": id, "System Classification": objectType ?? name });
    else t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(${ids.map((one) => `#${one}`).join(",")}),$,#${system(name, objectType, type)}`);
  }
  material(t, "PVC", [a.id, b.id, cold.id]);
  return t.text();
}

const readFile = (text: string): ImportSource => readIfcFile(text, sha384(text), { sourceId: "ver-v1", label: "Two systems", disciplines: ["plumbing"] });
const pipesOf = (model: ModelState) => elementsOfKind(model.elements, "run_segment").length;
const kindsIn = (model: ModelState) => elementsOfKind(model.elements, "mep_system").map((s) => s.systemKind).sort();

/** A record as an import made it before a drain could keep a slope flatter than its system asks for: such a drain is then refused. */
function withoutSlopeAtImport(r: BimElement): BimElement {
  if (r.kind !== "run_segment" || r.provenance?.ifcSlopeAtImport === undefined) return r;
  const { ifcSlopeAtImport: _, ...provenance } = r.provenance;
  return { ...r, provenance };
}

/** A model holding an import of `source`, with the import's record or without. `older`: as made before level drains came in. */
function importOf(source: ImportSource, record: boolean, older = false): ModelState {
  return all(() => {
    const host = hostModel();
    const planned = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" }).records;
    const records = older ? planned.map(withoutSlopeAtImport) : planned;
    // Landing left the mark it was planned with on what lost a joint.
    const unrenewed = jest.spyOn(renewedMarks, "withMarkRenewed").mockImplementation((_planned, next) => next);
    const landed = landImport(host, records).model;
    unrenewed.mockRestore();
    if (!record) return landed;
    const stored = landImportChunk(landed, [ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records })!]);
    if (!stored.ok) throw new Error(stored.error.message);
    return stored.model;
  });
}

/** A model holding the file's import as it was made when the system was read as `kind`, or its pipes stayed linked (null), with the import's record or without. */
function olderImport(text: string, kind: string | null, record: boolean): ModelState {
  const now = readFile(text), group = now.groups.find((g) => (g.memberIds?.length ?? 0) > 1);
  const members = group?.memberIds;
  if (!group || !members) throw new Error("the file has a system of more than one piece");
  const source: ImportSource = kind === null
    ? { ...now, products: now.products.filter((p) => !members.includes(p.sourceId)), groups: now.groups.filter((g) => g !== group) }
    : { ...now, groups: now.groups.map((g) => (g === group ? { ...g, stated: { classId: null, ...g.stated, systemKind: kind } } : g)) };
  return importOf(source, record, true);
}

/** What writing the model back onto its file gives: the file as it was, with what the report warns of, or the objects that stop it. */
function writtenBack(model: ModelState, text: string, keepOriginal: boolean): { readonly same: boolean; readonly said: string } {
  try {
    const { bytes, report } = exportIfcOntoBase({ model, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) });
    return { same: textOfBytes(bytes) === text, said: report.warnings.join(" / ") };
  } catch (error) {
    if (!(error instanceof IfcBaseRefusal)) throw error;
    return { same: false, said: error.objects.map((o) => o.object).join(" / ") };
  }
}

describe("a model that holds an import made before", () => {
  const RETURN: Stated = { name: "Domestic Hot Water Return" }, VENTILATION: Stated = { name: "Ventilation" };

  it.each<[string, Stated, boolean, string | null, string]>([
    ["a return", RETURN, false, "domestic_hot_water", "domestic_hot_water_return"],
    ["a return in Revit's words", RETURN, true, "domestic_hot_water", "domestic_hot_water_return"],
    ["a dry system", { name: "Fire Protection Dry", type: "FIREPROTECTION" }, false, "fire_protection_wet", "fire_protection_dry"],
    ["a storm system on the site", { name: "Storm (site)" }, false, "storm", "civil.storm"],
    ["a storm system on the site in Revit's words", { name: "Storm (site)" }, true, "storm", "civil.storm"],
    ["\"Ventilation\"", VENTILATION, false, "vent", "other"],
    ["a kind of the author's own", { name: "X-7", objectType: "Special gases", type: "USERDEFINED" }, false, "hydronic_supply", "other"],
  ])("writes back to its file byte for byte with its record, and without it with keepOriginal: %s", (_, stated, words, before, after) => {
    const text = fileWith(stated, words), older = olderImport(text, before, true), without = olderImport(text, before, false);
    expect(kindsIn(older)).toContain(before);
    expect(kindsIn(importInto(hostModel(), text).model)).toContain(after);
    const name = words ? "S 1" : stated.name;
    for (const keepOriginal of [false, true]) {
      const { same, said } = writtenBack(older, text, keepOriginal);
      expect([same, said]).toEqual([true, expect.stringContaining(`reads it otherwise: mep system "${name}"`)]);
    }
    expect(writtenBack(without, text, false)).toEqual({ same: false, said: expect.stringMatching(/^mep system "[^"]*" \(imp\.v1\.[^"]*\)$/) });
    expect(writtenBack(without, text, true)).toEqual({ same: true, said: expect.stringContaining(`any edit to it isn't in the file: mep system "${name}"`) });
  });

  it.each<[string, Stated, boolean, string | null]>([
    ["read alike then and now", { name: "Sanitary" }, false, "sanitary"],
    ["read alike then and now, in Revit's words", { name: "Sanitary" }, true, "sanitary"],
    ["read alike then and now for its IFC type", { name: "Fire Protection Wet", type: "FIREPROTECTION" }, false, "fire_protection_wet"],
    ["that didn't come in then", { name: "Fire Protection Wet" }, true, null],
    ["that didn't come in then (dry)", { name: "Fire Protection Dry" }, true, null],
  ])("writes back as it did for a system %s", (_, stated, words, before) => {
    const text = fileWith(stated, words);
    for (const record of [true, false]) for (const keepOriginal of [false, true]) {
      const { same, said } = writtenBack(olderImport(text, before, record), text, keepOriginal);
      expect(same).toBe(true);
      expect(said).not.toMatch(/otherwise|isn't in the file: mep system/);
    }
  });

  it.each<[string, Stated, boolean]>([
    ["only in Revit's words", VENTILATION, true],
    ["an IfcSystem", { ...VENTILATION, type: null }, false],
    ["with an empty IFC type", { ...VENTILATION, type: "" }, false],
    ["with IFC type VENTILATION", { ...VENTILATION, type: "VENTILATION" }, false],
  ])("whose pipes came in as vents for \"Ventilation\", %s, and stay linked now, needs keepOriginal and its record", (_, stated, words) => {
    const text = fileWith(stated, words);
    expect(pipesOf(importInto(hostModel(), text).model)).toBe(1);
    const back = (record: boolean, keepOriginal: boolean) => writtenBack(olderImport(text, "vent", record), text, keepOriginal).same;
    expect([back(true, false), back(true, true), back(false, false), back(false, true)]).toEqual([false, true, false, false]);
  });

  it("names a system a person edited since, apart from one that is only read otherwise now", () => {
    const text = fileWith(RETURN, false), older = olderImport(text, "domestic_hot_water", true);
    const cold = elementsOfKind(older.elements, "mep_system").find((s) => s.systemKind === "domestic_cold_water")!;
    const edited: ModelState = { ...older, elements: { ...older.elements, [cold.id]: { ...cold, name: "Renamed here" } } };
    const stopped = writtenBack(edited, text, false);
    expect(stopped.said).toMatch(/^mep system "Renamed here" [^/]*$/);
    const kept = writtenBack(edited, text, true);
    expect(kept.same).toBe(true);
    expect(kept.said).toMatch(/Edited in the model, and not in the new file: mep system "Renamed here" [^/]*differs in name/);
    expect(kept.said).toMatch(/reads it otherwise: mep system "Domestic Hot Water Return"/);
  });

  it.each([["name", { name: "Renamed here" }], ["kind", { systemKind: "gas" }]])("never drops an edit to a system's %s unsaid, with its record or without", (_, edit) => {
    const text = fileWith(RETURN, false);
    for (const record of [true, false]) {
      const older = olderImport(text, "domestic_hot_water", record), hot = elementsOfKind(older.elements, "mep_system").find((s) => s.systemKind === "domestic_hot_water")!;
      const edited: ModelState = { ...older, elements: { ...older.elements, [hot.id]: { ...hot, ...edit } } };
      expect(writtenBack(edited, text, false)).toEqual({ same: false, said: expect.stringContaining("mep system") });
      expect(writtenBack(edited, text, true).said).toMatch(/not in the new file: mep system|any edit to it isn't in the file: mep system/);
    }
  });

  /** Older models with one system of two pipes: with a GlobalId from the file, or the one the import makes for pipes in no system. */
  const SORTS = [["the file's own system", false], ["the system of pipes in none", true]] as const;
  const EDITS: readonly (readonly [string, object | null])[] = [["renamed", { name: "Renamed here" }], ["of another kind", { systemKind: "gas" }], ["with other pipe slopes", { design: { pipe: { slopes: [{ maxNominalIn: 4, inPerFt: 0.125 }] } } }], ["deleted with its pipes", null]];

  it.each(SORTS.flatMap(([sort, none]) => EDITS.flatMap(([what, edit]) => [true, false].map((record) => ({ sort, none, what, edit, record })))))("$sort, $what since: only keepOriginal leaves the edit out, and the report names it (import record: $record)", ({ none, edit, record }) => {
    // The return is also read otherwise now, so an edit to it isn't taken for that.
    const text = none ? fileWith(null, false) : fileWith(RETURN, false);
    const older = none ? importOf(readFile(text), record) : olderImport(text, "domestic_hot_water", record);
    const system = elementsOfKind(older.elements, "mep_system").find((s) => s.systemKind !== "domestic_cold_water")!;
    const elements: Record<string, BimElement> = { ...older.elements };
    if (edit) elements[system.id] = { ...system, ...edit } as BimElement;
    else for (const e of Object.values(older.elements)) if (e.id === system.id || (e.kind === "run_segment" && e.systemId === system.id)) delete elements[e.id];
    const model: ModelState = { ...older, elements };
    const plain = writtenBack(model, text, false), kept = writtenBack(model, text, true);
    if (edit) {
      expect(plain).toEqual({ same: false, said: expect.stringMatching(/^mep system "[^/]*$/) });
      expect(kept).toEqual({ same: true, said: expect.stringMatching(record ? /Edited in the model, and not in the new file: mep system "/ : /any edit to it isn't in the file: mep system "/) });
      expect(kept.said).not.toContain("reads it otherwise");
    } else for (const { same, said } of [plain, kept]) expect([same, said]).toEqual([true, expect.stringMatching(/deleted since\) are still in the file: .*mep.system/)]);
  });

  it.each([true, false])("a pipe a person moved to the other system stops it, with keepOriginal too (import record: %s)", (record) => {
    const text = fileWith(RETURN, false), older = olderImport(text, "domestic_hot_water", record);
    const cold = elementsOfKind(older.elements, "mep_system").find((s) => s.systemKind === "domestic_cold_water")!;
    const a = elementsOfKind(older.elements, "run_segment").find((r) => r.systemId !== cold.id)!;
    const moved: ModelState = { ...older, elements: { ...older.elements, [a.id]: { ...a, systemId: cold.id } } };
    for (const keepOriginal of [false, true]) expect(writtenBack(moved, text, keepOriginal)).toEqual({ same: false, said: expect.stringContaining("IfcPipeSegment") });
  });

  it("reads the pipes in such a system as it did: only the system differs", () => {
    const text = fileWith(RETURN, false), older = olderImport(text, "domestic_hot_water", false).elements;
    const now = all(() => landImport(hostModel(), planIfcImport(readFile(text), { model: hostModel(), referenceId: "ref", sourceKey: "v1" }).records).model).elements;
    expect(Object.keys(now).filter((id) => JSON.stringify(now[id]) !== JSON.stringify(older[id])).map((id) => now[id]?.kind)).toEqual(["mep_system"]);
  });

  /** Two level pipes with an elbow between them and a valve at the end, all joined, in one system: an object of the file, or only Revit's words. */
  function withFittings(name: string, words = false): string {
    const t = start();
    const a = segment(t, "IFCPIPESEGMENT", "A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 }), b = segment(t, "IFCPIPESEGMENT", "B", [3000, 0, 3000], [3000, 3000, 3000], { r: 24.13 });
    const elbow = t.product("Level 1", "IFCPIPEFITTING", "Elbow", [0, 0, 0], t.body([t.extrude(t.rect(20, 20), 20, t.axis3([3000, 0, 2990]))]), ".BEND.");
    const valve = t.product("Level 1", "IFCVALVE", "Valve", [0, 0, 0], t.body([t.extrude(t.rect(100, 60), 60, t.axis3([-50, 0, 2970]))]), "$");
    const outlet = port(t, valve, "Out", [0, 0, 3000], [1, 0, 0]);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${outlet}),#${t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_DistributionPortTypePipe',$,(#${t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(38.1),$")})`)}`);
    join(t, a.ports[0]!, outlet);
    join(t, a.ports[1]!, port(t, elbow, "In", [3000, 0, 3000], [-1, 0, 0]));
    join(t, b.ports[0]!, port(t, elbow, "Out", [3000, 0, 3000], [0, 1, 0]));
    const pieces = [a.id, b.id, elbow, valve];
    if (words) t.pset("Mechanical", pieces, { "System Name": "S 1", "System Classification": name });
    else t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(${pieces.map((id) => `#${id}`).join(",")}),$,#${t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,'${name}',$,$,$,.NOTDEFINED.`)}`);
    material(t, "PVC", [a.id, b.id]);
    return t.text();
  }

  it("holds for a system with an elbow and a valve in it: they differ only in what the valve's type says its opening carries", () => {
    const text = withFittings(RETURN.name), older = olderImport(text, "domestic_hot_water", true), now = importOf(readFile(text), true);
    for (const { elements } of [older, now]) {
      expect(elementsOfKind(elements, "run_fitting").flatMap((f) => f.ports.map((p) => Boolean(p.link)))).toEqual([true, true]);
      expect(elementsOfKind(elements, "part").map((p) => Object.keys(p.links ?? {}).length)).toEqual([1]);
    }
    const differ = Object.keys(now.elements).filter((id) => now.elements[id]?.kind !== ("ifc_import" as string) && JSON.stringify(now.elements[id]) !== JSON.stringify(older.elements[id]));
    expect(differ.map((id) => now.elements[id]?.kind).sort()).toEqual(["mep_system", "part_type"]);
    for (const keepOriginal of [false, true]) expect(writtenBack(older, text, keepOriginal)).toEqual({ same: true, said: expect.stringContaining("reads them otherwise") });
    const without = olderImport(text, "domestic_hot_water", false);
    expect(writtenBack(without, text, false).same).toBe(false);
    expect(writtenBack(without, text, true)).toEqual({ same: true, said: expect.stringMatching(/any edit to them isn't in the file: .*mep system/) });
  });

  it.each([["storm", "Storm (site)"], ["condensate", "Steam Condensate Return"]])("stops when level pipes that were refused as %s come in only now, in \"%s\", and join the elbow that was there", (before, name) => {
    for (const words of [false, true]) {
      const text = withFittings(name, words);
      expect(pipesOf(importInto(hostModel(), text).model)).toBe(2);
      const same = [true, false].map((record) => {
        const older = olderImport(text, before, record);
        expect(pipesOf(older)).toBe(0);
        expect(elementsOfKind(older.elements, "run_fitting").flatMap((f) => f.ports.map((p) => Boolean(p.link)))).toEqual([false, false]);
        return [false, true].map((keepOriginal) => writtenBack(older, text, keepOriginal).same);
      });
      // With the file's own system objects its record and keepOriginal get it through. With only Revit's words nothing does.
      expect(same).toEqual([[false, !words], [false, false]]);
    }
  });

  it.each([true, false])("writes a moved valve while an edited system stays the file's and is named (import record: %s)", (record) => {
    const text = fileWith(RETURN, false, true), older = olderImport(text, "domestic_hot_water", record);
    const [valve] = elementsOfKind(older.elements, "part"), hot = elementsOfKind(older.elements, "mep_system").find((s) => s.systemKind === "domestic_hot_water")!;
    const model: ModelState = { ...older, elements: { ...older.elements, [hot.id]: { ...hot, name: "Renamed here" }, [valve!.id]: { ...valve!, position: { x: valve!.position.x + 700, y: valve!.position.y } } } };
    const { bytes, report } = exportIfcOntoBase({ model, base: bytesOfText(text), keepOriginal: true });
    expect(report.moved.map((o) => o.name)).toEqual(["Valve"]);
    expect(report.warnings.join(" / ")).toMatch(/mep system "/);
    const back = importInto(hostModel(), textOfBytes(bytes)).model.elements;
    expect(elementsOfKind(back, "part")[0]!.position.x - valve!.position.x).toBeCloseTo(700, 3);
    expect(elementsOfKind(back, "mep_system").map((s) => s.name).sort()).toEqual(["Domestic Cold Water", "Domestic Hot Water Return"]);
  });

  it.each([true, false])("keeps its systems and pipes when the file comes in again beside it (only Revit's words: %s)", (words) => {
    const text = fileWith(VENTILATION, words), older = olderImport(text, "vent", false);
    expect(kindsIn(older)).toEqual(["domestic_cold_water", "vent"]);
    const again = all(() => landImport(older, planIfcImport(readFile(text), { model: older, referenceId: "ref", sourceKey: "v2" }).records));
    expect(again.dropped).toEqual([]);
    for (const kind of ["run_segment", "mep_system"] as const) for (const e of elementsOfKind(older.elements, kind)) expect(again.model.elements[e.id]).toEqual(e);
    const added = elementsOfKind(again.model.elements, "mep_system").filter((s) => !older.elements[s.id]).map((s) => s.systemKind).sort();
    expect(added).toEqual(words ? ["domestic_cold_water"] : ["domestic_cold_water", "other"]);
  });

  it.each([true, false])("a new import writes back to its file byte for byte (only Revit's words: %s)", (words) => {
    const text = fileWith(VENTILATION, words), { model } = importInto(hostModel(), text);
    expect(pipesOf(model)).toBe(words ? 1 : 3);
    expect(writtenBack(model, text, false).same).toBe(true);
  });
});
