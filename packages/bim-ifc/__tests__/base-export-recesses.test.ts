/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` with a wall the file cuts a recess into. The import didn't always read one, so a model can hold
 * the wall whole; the file's own wall goes back out when nobody edited it, and an edit to the recess stops the export.
 * Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { BimElement, ModelState, Wall } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, importIfc, readIfcSource, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { landImport, planIfcImport } from "@permitzip/bim-kernel";
import { hostedCuts, keptSetsFingerprint, keptSetsOf } from "../../bim-kernel/src/import/kept-sets";
import { names, scene } from "./base-fixtures";
import { hostModel } from "./i9-fixtures";
import { all, importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

/** Wall A of the scene with a niche 80 deep in its left face, between its two doors, and a wall that starts at its end. */
const withSets = scene("mm", (t, _k, ids) => {
  const wall = ids.a!;
  const rel = t.storeyPlacements.get("Level 1") ?? null;
  const niche = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Niche',$,$,#${t.place(rel, t.axis3([2750, 100, 400]))},#${t.body([t.extrude(t.rect(800, 160), 1200)])},$,.OPENING.`);
  t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${niche}`);
  const neighbour = t.wall("Level 1", "Neighbour", [6000, -100], 3000, 200, 3000, 90);
  // One set on both, so it is kept once for the two when both come in.
  t.pset("Pset_Finish", [wall, neighbour], { Finish: "Paint" });
});
/** The same file with no property set on anything, so no wall carries an import's mark. */
const bare = withSets.split("\n").filter((l) => !/=IFCRELDEFINESBYPROPERTIES\(/.test(l)).join("\n");

const imported = (text: string): ModelState => all(() => landImport(hostModel(), importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: ["architecture"] }).records).model);
const wallNamed = (m: ModelState, text: string, name: string): Wall => {
  const el = Object.values(m.elements).find((e) => "provenance" in e && e.provenance?.ifcGlobalId === names(text).get(name));
  if (el?.kind !== "wall") throw new Error(`no ${name}`);
  return el;
};
/** The model as an importer that didn't read recesses left it: the wall whole, with that importer's own mark. */
function older(m: ModelState): ModelState {
  const elements: Record<string, BimElement> = { ...m.elements };
  for (const e of Object.values(m.elements)) {
    if (e.kind !== "wall" || !e.cuts) continue;
    const { cuts: _cuts, ...whole } = e;
    elements[e.id] = whole;
    if (whole.provenance?.ifcSetsOf) elements[e.id] = { ...whole, provenance: { ...whole.provenance, ifcSetsOf: keptSetsFingerprint(whole, hostedCuts(elements, e.id)) } };
  }
  return { ...m, elements };
}
const back = (m: ModelState, text: string): IfcBaseExportResult => exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text) });
const textFrom = (r: IfcBaseExportResult) => textOfBytes(r.bytes);
function refusal(m: ModelState, text: string): string {
  try {
    back(m, text);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}

it("the scene's wall comes in with its recess, and only the older import has it whole", () => {
  for (const text of [withSets, bare]) {
    expect(wallNamed(imported(text), text, "Wall A").cuts).toHaveLength(1);
    expect(wallNamed(older(imported(text)), text, "Wall A").cuts).toBeUndefined();
  }
  expect(wallNamed(imported(withSets), withSets, "Wall A").provenance?.ifcSetsOf).toBeDefined();
  expect(wallNamed(imported(bare), bare, "Wall A").provenance?.ifcSetsOf).toBeUndefined();
});

it("a new import nobody touched: the same bytes, and nothing named", () => {
  for (const text of [withSets, bare]) {
    const r = back(imported(text), text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.readsMore).toEqual([]);
  }
});

it("an older import nobody touched, with property sets: the same bytes, and the report names the wall", () => {
  const r = back(older(imported(withSets)), withSets);
  expect(textFrom(r)).toBe(withSets);
  expect(r.report.readsMore.map((o) => o.name)).toEqual(["Wall A"]);
});

it("one with no property sets: the import's record shows nobody edited it; without the record the export stops", () => {
  const recorded = importInto(hostModel(), bare, "v1", undefined, {}, older).model;
  expect(wallNamed(recorded, bare, "Wall A").cuts).toBeUndefined();
  const r = back(recorded, bare);
  expect(textFrom(r)).toBe(bare);
  expect(r.report.readsMore.map((o) => o.name)).toEqual(["Wall A"]);
  expect(refusal(older(imported(bare)), bare)).toMatch(/"Wall A".*cuts/);
});

it("an older import whose wall was moved: stops and names it", () => {
  const m = older(imported(withSets));
  expect(refusal(run(m, { type: "move_elements", ids: [wallNamed(m, withSets, "Wall A").id], delta: { x: 0, y: -400 } }), withSets)).toMatch(/"Wall A"/);
});

it("a new import whose recess was removed or resized: stops and names it", () => {
  const m = imported(withSets);
  const { id: wallId, cuts } = wallNamed(m, withSets, "Wall A");
  const [cut] = cuts ?? [];
  if (!cut || !("depthMm" in cut)) throw new Error("no recess");
  const { id: cutId, ...is } = cut;
  for (const next of [null, { ...is, kind: "recess" as const, depthMm: 60 }]) expect(refusal(run(m, { type: "set_wall_cut", wallId, cutId, cut: next }), withSets)).toMatch(/"Wall A".*changed: cuts/);
});

describe("an older import where the wall and its doors stayed linked", () => {
  const linked = (text: string): ModelState => all(() => {
    const source = readIfcSource(text, { sourceId: "ver-1", label: "Sample", disciplines: ["architecture"] });
    return landImport(hostModel(), planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "v1", wallCutsBlocked: "recesses weren't read" }).records).model;
  });
  /** A record without where its property sets are kept, and those sets as they read. */
  const read = (m: ModelState, el: BimElement) => {
    const { provenance, ...rest } = el as BimElement & { provenance?: Record<string, unknown> };
    const { ifcSets: _sets, ...from } = provenance ?? {};
    return { ...rest, provenance: from, sets: keptSetsOf(el, m.elements) };
  };

  it.each([["with property sets", withSets], ["without", bare]])("%s: everything that came in then is the same now, but for where a shared set is kept", (_name, text) => {
    const before = linked(text), now = imported(text);
    const were = Object.values(before.elements);
    expect(were.filter((e) => e.kind === "wall")).toHaveLength(2);
    expect(were.filter((e) => e.kind === "opening" && e.hostId === wallNamed(now, text, "Wall A").id)).toEqual([]);
    for (const el of were) expect(read(now, now.elements[el.id]!)).toEqual(read(before, el));
    const moved = were.filter((el) => JSON.stringify(now.elements[el.id]) !== JSON.stringify(el)).map((el) => el.id).sort();
    expect(moved).toEqual(text === bare ? [] : ["Wall B", "Neighbour"].map((n) => wallNamed(before, text, n).id).sort());
    // What the new import adds: the wall, its two doors, and the sets it shares.
    const added = Object.values(now.elements).filter((el) => !before.elements[el.id]).map((el) => String(el.kind)).sort();
    expect(added).toEqual([...(text === bare ? [] : ["ifc_set", "ifc_set"]), "opening", "opening", "wall"]);
  });

  it.each([["with property sets", withSets, 2], ["without", bare, 0]])("%s: the same bytes, the wall and its doors named as not in the model, and nothing else", (_name, text, sets) => {
    const { bytes, report } = back(linked(text), text);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.missing.map((o) => o.name).sort()).toEqual(["Door", "Door", "Wall A"]);
    expect(report.missingRecords).toHaveLength(sets);
    expect(report.readsMore).toEqual([]);
    expect(report.keptOriginal).toEqual([]);
  });

  it("a neighbour that isn't as the import made it would stop the export", () => {
    for (const text of [withSets, bare]) {
      const m = linked(text);
      const wall = wallNamed(m, text, "Neighbour");
      expect(refusal({ ...m, elements: { ...m.elements, [wall.id]: { ...wall, thickness: wall.thickness + 10 } } }, text)).toMatch(/"Neighbour"/);
    }
  });
});

it.each([
  ["foot", [0, 0, 1500], [0, 0, -1], [0, 0, 0], [0, 0, 1], [1, 0, 0], [[1000, 40], [2500, 40], [2500, 100], [1000, 100], [1000, 40]]],
  ["side", [0, 40, 0], [0, 1, 0], [0, 40, 0], [0, -1, 0], [1, 0, 0], [[1000, 0], [2500, 0], [2500, 3000], [1000, 3000], [1000, 0]]],
] as const)("a wall with a recess cut in its own shape from the %s: the same bytes, with it in the model or, from before, still linked", (_from, at, out, frame, up, along, points) => {
  const text = scene("mm", (t) => {
    const plane = t.add("IFCPLANE", `#${t.axis3(at, out)}`);
    const ring = t.add("IFCPOLYLINE", `(${points.map(([x, y]) => `#${t.pt(x, y)}`).join(",")})`);
    const half = t.add("IFCPOLYGONALBOUNDEDHALFSPACE", `#${plane},.F.,#${t.axis3(frame, up, along)},#${ring}`);
    const solid = t.add("IFCBOOLEANCLIPPINGRESULT", `.DIFFERENCE.,#${t.extrude(t.rect(4000, 200, [2000, 0]), 3000)},#${half}`);
    t.product("Level 1", "IFCWALL", "Furred", [0, 20000, 0], t.body([solid], "Body", "Clipping"), ".STANDARD.", { axis: [1, 0, 0] });
  });
  const now = imported(text);
  const furred = wallNamed(now, text, "Furred");
  expect(furred.cuts).toHaveLength(1);
  const { [furred.id]: _wall, ...rest } = now.elements;
  for (const m of [now, { ...now, elements: rest }]) expect(textFrom(back(m, text))).toBe(text);
  const { cuts: _cuts, ...whole } = furred;
  expect(refusal({ ...now, elements: { ...now.elements, [furred.id]: whole } }, text)).toMatch(/can't be written onto the original file yet/);
});
