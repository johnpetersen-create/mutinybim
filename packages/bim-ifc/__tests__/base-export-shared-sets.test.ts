/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` for a model imported by a version that read fewer of the file's objects than this one. The import
 * keeps a property set one object uses on that object, and one several use as a record of its own, so what an object
 * already there stores changes once another that uses the same set comes in. That alone isn't an edit. An edit of a set,
 * wherever it is stored, still is. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ifcImportRecord, keptSetsOf, landImport, landImportChunk, planIfcImport, type BimElement, type ImportSource, type ModelState } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, readIfcFile } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { names } from "./base-fixtures";
import { hostModel } from "./i9-fixtures";
import { all, importInto, run, sha384 } from "./record-fixtures";
import { join, port, segment, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

interface KeptSet { readonly name: string; readonly properties: readonly { readonly name: string; readonly value: object }[] }
type Stored = KeptSet | { readonly shared: string };
type Rec = Record<string, unknown> & { readonly id: string; readonly kind: string; readonly set?: KeptSet; readonly start?: { readonly x: number }; readonly provenance?: Record<string, unknown> & { readonly ifcSets?: readonly Stored[] } };
const rec = (el: BimElement | undefined): Rec => el as unknown as Rec;

/**
 * Ducts A and B stop at the faces of an elbow drawn with length, so the import draws both on to its corner and leaves
 * the mark off them. "Late" stands for what an older version left linked: it shares a property set with A and one with
 * the table, and nothing else does.
 */
const text = (() => {
  const t = start();
  const a = segment(t, "IFCDUCTSEGMENT", "Duct A", [0, 0, 3000], [900, 0, 3000], { r: 100 });
  const b = segment(t, "IFCDUCTSEGMENT", "Duct B", [1000, 100, 3000], [1000, 1000, 3000], { r: 100 });
  const late = segment(t, "IFCDUCTSEGMENT", "Late", [0, 6000, 3000], [3000, 6000, 3000], { r: 100 });
  const elbow = t.product("Level 1", "IFCDUCTFITTING", "Elbow", [0, 0, 0], t.body([t.extrude(t.rect(200, 200, [1000, 0]), 200, t.axis3([0, 0, 2900]))]), "$");
  for (const duct of [a, b]) join(t, port(t, duct.id, "To elbow", null), port(t, elbow, "To duct", null));
  const table = t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [9000, 9000, 0], t.body([t.extrude(t.rect(900, 600), 750)]));
  t.pset("Mechanical", [a.id, b.id, late.id, elbow], { "System Name": "SA 1", "System Classification": "Supply Air" });
  t.pset("Zone", [a.id, late.id], { Zone: "one" });
  t.pset("Room", [table, late.id], { Room: "101" });
  return t.text();
})();

const named = (m: ModelState, name: string): Rec => {
  const id = names(text).get(name);
  const el = Object.values(m.elements).find((e) => id !== undefined && rec(e).provenance?.ifcGlobalId === id);
  if (!el) throw new Error(`no ${name}`);
  return rec(el);
};
const patched = (m: ModelState, id: string, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id], ...fields } as unknown as BimElement } });
const withSets = (m: ModelState, el: Rec, ifcSets: readonly Stored[]): ModelState => patched(m, el.id, { provenance: { ...el.provenance, ifcSets } });

/** The model as a version that couldn't read "Late" imported the file, with or without the record of the import. */
function older(record: boolean): ModelState {
  const read = readIfcFile(text, sha384(text), { sourceId: "ver-v1", label: "Sample", disciplines: ["mechanical"] });
  const late = read.products.filter((p) => p.name === "Late").map((p) => p.sourceId);
  const source: ImportSource = {
    ...read,
    products: read.products.filter((p) => !late.includes(p.sourceId)),
    groups: read.groups.map((g) => ({ ...g, ...(g.memberIds ? { memberIds: g.memberIds.filter((id) => !late.includes(id)) } : {}) })),
  };
  return all(() => {
    const host = hostModel();
    const { records } = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: "v1" });
    const landed = landImport(host, records).model;
    if (!record) return landed;
    const made = ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: "v1", planned: records });
    if (!made) throw new Error("no record");
    const r = landImportChunk(landed, [made]);
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  });
}

const back = (m: ModelState, keepOriginal = false) => exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), ...(keepOriginal ? { keepOriginal } : {}) });
function refusal(m: ModelState, keepOriginal = false): string {
  try {
    back(m, keepOriginal);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}

const zoneOf = (el: Rec): number => (el.provenance?.ifcSets ?? []).findIndex((s) => "name" in s && s.name === "Zone");
const edited = (set: KeptSet): KeptSet => ({ ...set, properties: set.properties.map((p) => ({ ...p, value: { ...p.value, value: "edited" } })) });

describe.each([["without its record", false], ["with its record", true]])("an older import %s", (_which, record) => {
  const model = older(record);
  const [ductA, table] = [named(model, "Duct A"), named(model, "Table")];
  const at = zoneOf(ductA);
  const stored = ductA.provenance?.ifcSets ?? [];
  const zone = stored[at] as KeptSet;

  /** Duct A's set as a record of its own, with other fields. */
  const apart = (fields: object): ModelState => {
    const like = Object.values(model.elements).map(rec).find((el) => el.kind === "ifc_set");
    if (!like) throw new Error("no shared set");
    return patched(withSets(model, ductA, stored.map((s, i) => (i === at ? { shared: "mine" } : s))), "mine", { ...like, id: "mine", ...fields });
  };

  it("stores a set on its object that this version stores apart", () => {
    const now = importInto(hostModel(), text).model;
    expect(at).toBeGreaterThanOrEqual(0);
    expect(zoneOf(named(now, "Duct A"))).toBe(-1);
    expect(keptSetsOf(now.elements[ductA.id], now.elements)).toEqual(keptSetsOf(model.elements[ductA.id], model.elements));
    // The duct was drawn on to the elbow, so nothing but its record tells whether it was edited.
    expect(ductA.provenance?.ifcSetsOf).toBeUndefined();
    expect(table.provenance?.ifcSetsOf).toBeDefined();
  });

  it("goes back as the same file when nobody changed anything", () => {
    expect(textOfBytes(back(model).bytes)).toBe(text);
  });

  it("writes a moved object where it is now", () => {
    const r = back(run(model, { type: "move_elements", ids: [table.id], delta: { x: 500, y: 0 } }));
    expect(r.report.moved).toHaveLength(1);
    // Read again, the table alone is somewhere else, and by just that.
    const again = importInto(hostModel(), textOfBytes(r.bytes)).model;
    const fresh = importInto(hostModel(), text).model;
    const at = (m: ModelState, name: string) => named(m, name).position as { readonly x: number; readonly y: number };
    expect([at(again, "Table").x - at(fresh, "Table").x, at(again, "Table").y - at(fresh, "Table").y]).toEqual([500, 0]);
    for (const name of ["Duct A", "Duct B", "Late"]) expect(named(again, name).start).toEqual(named(fresh, name).start);
  });

  it.each<[string, () => ModelState]>([
    ["edited", () => withSets(model, ductA, stored.map((s, i) => (i === at ? edited(zone) : s)))],
    ["renamed", () => withSets(model, ductA, stored.map((s, i) => (i === at ? { ...zone, name: "Mine" } : s)))],
    ["taken off", () => withSets(model, ductA, stored.filter((_, i) => i !== at))],
    ["edited and stored apart", () => apart({ set: edited(zone) })],
    ["stored apart in a record that was deleted", () => apart({ set: zone, deleted: true })],
    ["stored apart in a record that isn't there", () => withSets(model, ductA, stored.map((s, i) => (i === at ? { shared: "nowhere" } : s)))],
  ])("stops when a duct's set was %s, whatever is asked for", (_how, change) => {
    for (const keepOriginal of [false, true]) expect(refusal(change(), keepOriginal)).toContain("Duct A");
  });

  it("goes back as the same file, and names it, when a shared set was deleted that the file still gives", () => {
    const shared = stored.flatMap((s) => ("shared" in s ? [s.shared] : []));
    expect(shared).toHaveLength(1);
    const r = back(patched(model, shared[0]!, { deleted: true }));
    expect(textOfBytes(r.bytes)).toBe(text);
    // The sets that only this version shares are named too, with nothing deleted.
    const mechanical = (records: readonly string[]) => records.filter((what) => what.includes('"Mechanical"'));
    expect(mechanical(back(model).report.missingRecords)).toEqual([]);
    expect(mechanical(r.report.missingRecords)).toHaveLength(1);
  });

  it("stops when a duct without a mark was changed otherwise, or came from elsewhere", () => {
    expect(refusal(patched(model, ductA.id, { mark: "Mine" }), true)).toContain("Duct A");
    expect(refusal(patched(model, ductA.id, { start: { ...ductA.start, x: 40 } }), true)).toContain("Duct A");
    expect(refusal(patched(model, ductA.id, { provenance: { ...ductA.provenance, ifcReferenceId: "other" } }), true)).toContain("Duct A");
  });

  it("stops when a moved object's set was edited too", () => {
    const moved = run(model, { type: "move_elements", ids: [table.id], delta: { x: 500, y: 0 } });
    const el = named(moved, "Table");
    const sets = (el.provenance?.ifcSets ?? []).map((s) => ("name" in s && s.name === "Room" ? edited(s) : s));
    expect(refusal(withSets(moved, el, sets), true)).toContain("Table");
  });
});

describe("a set that reading them together would hide, on a duct with neither a mark nor the import's record", () => {
  const model = older(false);
  const ductA = named(model, "Duct A");
  const stored = ductA.provenance?.ifcSets ?? [];
  const at = zoneOf(ductA);

  it.each<[string, () => ModelState]>([
    ["one that isn't a set", () => withSets(model, ductA, [...stored, { shared: named(model, "Table").id }])],
    ["an edited one that the right one overrides", () => withSets(model, ductA, stored.flatMap((s, i) => (i === at ? [edited(s as KeptSet), s] : [s])))],
  ])("stops the export: %s", (_what, change) => {
    const m = change();
    expect(keptSetsOf(m.elements[ductA.id], m.elements)).toEqual(keptSetsOf(model.elements[ductA.id], model.elements));
    for (const keepOriginal of [false, true]) expect(refusal(m, keepOriginal)).toContain("Duct A");
  });
});

it("a model that stores every set on its objects goes back as the same file, without the import's record", () => {
  const { landed } = importInto(hostModel(), text);
  const sets = new Map(Object.values(landed.elements).map(rec).flatMap((el) => (el.kind === "ifc_set" && el.set ? [[el.id, el.set] as const] : [])));
  expect(sets.size).toBeGreaterThan(0);
  const own = Object.values(landed.elements).map(rec).filter((el) => el.provenance?.ifcSets !== undefined);
  const unshared = own.reduce((m, el) => withSets(m, el, (el.provenance?.ifcSets ?? []).map((s) => ("shared" in s ? (sets.get(s.shared) ?? s) : s))), landed);
  expect(textOfBytes(back(unshared).bytes)).toBe(text);
});
