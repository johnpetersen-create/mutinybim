/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` with a wall the file cuts a recess into. The import didn't always read one, so a model can hold
 * the wall whole; the file's own wall goes back out when nobody edited it, and an edit to the recess stops the export.
 * Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { BimElement, ModelState, Wall } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, importIfc, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { landImport } from "@permitzip/bim-kernel";
import { hostedCuts, keptSetsFingerprint } from "../../bim-kernel/src/import/kept-sets";
import { names, scene } from "./base-fixtures";
import { hostModel } from "./i9-fixtures";
import { all, importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

/** Wall A of the scene with a niche 80 deep in its left face, between its two doors, and a wall that starts at its end. */
const withSets = scene("mm", (t, _k, ids) => {
  const rel = t.storeyPlacements.get("Level 1") ?? null;
  const niche = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Niche',$,$,#${t.place(rel, t.axis3([2750, 100, 400]))},#${t.body([t.extrude(t.rect(800, 160), 1200)])},$,.OPENING.`);
  t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${ids.a},#${niche}`);
  t.wall("Level 1", "Neighbour", [6000, -100], 3000, 200, 3000, 90);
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

it("a wall that stayed linked before: its neighbour is untouched, the file comes back, and the wall is named as not in the model", () => {
  const m = imported(withSets);
  const id = wallNamed(m, withSets, "Wall A").id;
  // Its doors stayed linked with it.
  const before: ModelState = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([key, e]) => key !== id && !(e.kind === "opening" && e.hostId === id))) };
  const r = back(before, withSets);
  expect(textFrom(r)).toBe(withSets);
  expect(r.report.readsMore).toEqual([]);
  expect(r.report.missing.map((o) => o.name)).toContain("Wall A");
});
