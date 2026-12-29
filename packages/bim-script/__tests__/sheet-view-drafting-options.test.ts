/**
 * @jest-environment node
 *
 * A sheet, view or drafting helper that drops an option it doesn't read draws
 * something the script never asked for. Each row is a call that works, run once
 * as it is and once with a misspelt option added.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, drafting, runScript, sliceModel, units, type ScriptContext } from "../src";
import { ScriptRunError } from "../src/context";

installFirstPartyAddOns();

const { ft, in: inch, mm } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const paper = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const at3 = (x: number, y: number, z: number) => ({ ...at(x, y), z: ft(z) });
const [from, to] = [at(0, 0), at(20, 0)];
const crop = { from: at(0, 0), to: at(10, 10) };
const triangle = [at(0, 0), at(4, 0), at(4, 4)];
const view = "detail";

/** Helper, a spec it takes, a misspelt option, the option it should suggest. */
type Row = readonly [name: string, call: (ctx: ScriptContext, spec: never) => unknown, spec: object, typo: string, meant: string];

const DOCUMENTS: readonly Row[] = [
  ["planView", documents.planView, { level: "L1", name: "Plan 2", showClearanceOutlines: false }, "cutHieght", "cutHeight"],
  ["ceilingView", documents.ceilingView, { level: "L1", name: "RCP", showFloorUnderlay: true, showClearanceOutlines: true }, "detialLevel", "detailLevel"],
  ["sectionView", documents.sectionView, { name: "Section", from, to }, "dpeth", "depth"],
  ["elevationView", documents.elevationView, { name: "Elevation", from, to }, "directon", "direction"],
  ["detailView", documents.detailView, { name: "Detail 2" }, "sclae", "scale"],
  ["view3d", documents.view3d, { name: "3D 2" }, "lookForm", "lookFrom"],
  ["view3d.cropBox", (ctx, cropBox) => documents.view3d(ctx, { name: "3D 2", cropBox }), { center: at3(0, 0, 0), halfSize: at3(9, 9, 9) }, "rotatonDeg", "rotationDeg"],
  ["setCamera3d", (ctx, spec) => documents.setCamera3d(ctx, "3d", spec), { lookFrom: "top" }, "fovDegg", "fovDeg"],
  ["enlargedPlan", documents.enlargedPlan, { parent: "plan", name: "Enlarged", ...crop }, "scael", "scale"],
  ["callout", documents.callout, { view: "plan", target: view, ...crop }, "showLable", "showLabel"],
  ["setCalloutBoundary", (ctx, spec) => { documents.enlargedPlan(ctx, { parent: "plan", name: "Enlarged", calloutId: "bubble", ...crop }); documents.setCalloutBoundary(ctx, "bubble", spec); },
    { from: at(0, 0), to: at(8, 8) }, "syncViewCorp", "syncViewCrop"],
  ["setCrop", (ctx, spec) => documents.setCrop(ctx, "plan", spec), crop, "anotationCrop", "annotationCrop"],
  ["viewTemplate", documents.viewTemplate, { name: "Template", locks: ["detail_level", "annotations"], detailLevel: "fine", showClearanceOutlines: false }, "viewTyeps", "viewTypes"],
  ["sheet", documents.sheet, { number: "A-102", name: "Second" }, "disicpline", "discipline"],
  ["setSheet", (ctx, spec) => documents.setSheet(ctx, "sheet", spec), { name: "Renamed" }, "sortOder", "sortOrder"],
  ["place", (ctx, title) => documents.place(ctx, "sheet", "plan", paper(200, 200), 96, title), { title: "none" }, "rulerLength", "ruleLength"],
  ["setViewportTitle", (ctx, spec) => documents.setViewportTitle(ctx, documents.place(ctx, "sheet", "plan", paper(200, 200), 96), spec), { title: "none" }, "ofset", "offset"],
  ["setViewportNorthArrow", (ctx, spec) => documents.setViewportNorthArrow(ctx, documents.place(ctx, "sheet", "plan", paper(200, 200), 96), spec), { show: true }, "ofset", "offset"],
  ["tag", documents.tag, { view: "plan", element: "column", at: at(5, 5) }, "leadr", "leader"],
  ["dimension", documents.dimension, { view: "plan", from, to }, "ofset", "offset"],
  ["dimension (saved 3D view)", documents.dimension, { view: "3d", along: { element: "column", edge: "height" } }, "ofset", "offset"],
];

const DRAFTING: readonly Row[] = [
  ["view", drafting.view, { name: "Detail 2" }, "sclae", "scale"],
  ["fitCrop", (ctx, spec) => { drafting.line(ctx, { view, from, to }); return drafting.fitCrop(ctx, view, spec); }, { margin: inch(1) }, "modelMargn", "modelMargin"],
  ["line", drafting.line, { view, from, to }, "wieght", "weight"],
  ["rect", drafting.rect, { view, at: from, width: ft(2), height: ft(1) }, "linestyle", "lineStyle"],
  ["chain", drafting.chain, { view, points: triangle }, "clsoed", "closed"],
  ["polygon", drafting.polygon, { view, center: from, radius: ft(1), sides: 6 }, "inscribd", "inscribed"],
  ["arc", drafting.arc, { view, center: at(0, 0), start: at(1, 0), end: at(0, 1) }, "clockwize", "clockwise"],
  ["arcRadius", drafting.arcRadius, { view, start: at(0, 0), end: at(1, 0), radius: ft(1), toward: at(0, 1) }, "pattren", "pattern"],
  ["arcTangent", drafting.arcTangent, { view, from: at(0, 0), start: at(1, 0), end: at(2, 1) }, "categroy", "category"],
  ["circle", drafting.circle, { view, center: from, radius: ft(1) }, "color", "colour"],
  ["spline", drafting.spline, { view, points: triangle }, "clsoed", "closed"],
  ["region", drafting.region, { view, points: triangle }, "maksing", "masking"],
  ["component", drafting.component, { view, symbol: "break_line", at: from }, "rotatonDeg", "rotationDeg"],
  ["structuralSymbol", drafting.structuralSymbol, { view, kind: "bare_deck", at: from, note: "DECK" }, "rotatonDeg", "rotationDeg"],
  ["structuralSymbol.fields", (ctx, fields) => drafting.structuralSymbol(ctx, { view, kind: "bare_deck", at: from, fields }), { profile: "1.5B" }, "guage", "gauge"],
  ["repeat", drafting.repeat, { view, symbol: "break_line", from, to }, "spaicng", "spacing"],
  ["batt", drafting.batt, { view, from, to, thickness: inch(6) }, "wieght", "weight"],
  ["breakLine", drafting.breakLine, { view, from, to }, "makSide", "maskSide"],
  ["note", drafting.note, { view, at: from, text: "SEE PLAN" }, "textHieght", "textHeight"],
  ["note.leaders[0]", (ctx, leader) => drafting.note(ctx, { view, at: from, text: "SEE PLAN", leaders: [leader] }), { to }, "arow", "arrow"],
  ["editNote", (ctx, spec) => drafting.editNote(ctx, { note: drafting.note(ctx, { view, at: from, text: "SEE PLAN" }), ...(spec as object) }), { text: "SEE DETAIL" }, "textHieght", "textHeight"],
  ["detailTitle", drafting.detailTitle, { view, at: from, title: "SILL" }, "subtilte", "subtitle"],
  ["dimension", drafting.dimension, { view, from, to }, "sufix", "suffix"],
];

async function run(call: Row[1], spec: object) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
      building.column(ctx, { id: "column", level: "L1", at: at(5, 5), width: ft(1), depth: ft(1), height: ft(10) });
      documents.planView(ctx, { id: "plan", level: "L1", name: "Plan" });
      drafting.view(ctx, { id: view, name: "Detail" });
      documents.view3d(ctx, { id: "3d", name: "3D", projection: "orthographic" });
      // A locked view takes a dimension and refuses a new camera.
      if (call === documents.dimension) documents.setView(ctx, "3d", { locked: true });
      documents.sheet(ctx, { id: "sheet", number: "A-101", name: "First" });
      ctx.report("Result", JSON.stringify(call(ctx, spec as never) ?? null));
    },
  });
  const empty: ModelState = { modelId: "sheet-view-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], [...SERVER_FEATURES]), values: {}, scriptHash: "sha256:sheet-view-options" }));
}

describe.each([["documents", DOCUMENTS], ["drafting", DRAFTING]] as const)("a misspelt %s option", (_, rows) => {
  it.each(rows)("%s names it and the option it meant", async (_name, call, spec, typo, meant) => {
    await expect(run(call, spec)).resolves.toBeDefined();
    const stopped = run(call, { ...spec, [typo]: ft(1) });
    await expect(stopped).rejects.toBeInstanceOf(ScriptRunError);
    await expect(stopped).rejects.toThrow(`"${typo}" (did you mean "${meant}"?)`);
  });
});

it("refuses a dimension option that only the other kind of view reads", async () => {
  await expect(run(documents.dimension, { view: "plan", from, to, axis: "x" })).rejects.toThrow('Unknown documents.dimension option "axis"');
  await expect(run(documents.dimension, { view: "3d", along: { element: "column", edge: "height" }, direction: "vertical" })).rejects.toThrow('Unknown documents.dimension (saved 3D view) option "direction"');
});

it("names a misspelt end of a dimension, and suggests only what the view takes", async () => {
  await expect(run(documents.dimension, { view: "plan", from, to, axsi: "x" })).rejects.toThrow('Unknown documents.dimension option "axsi". Use');
  await expect(run(documents.dimension, { view: "plan", form: from, to })).rejects.toThrow('Unknown documents.dimension option "form" (did you mean "from"?)');
});

it("names a misspelt view on a 3D dimension, and still explains why a plan can't take one", async () => {
  const points = { from: { ...from, z: ft(0) }, to: { ...to, z: ft(0) } };
  for (const ends of [points, { along: { element: "column", edge: "height" } }]) {
    await expect(run(documents.dimension, { veiw: "3d", ...ends })).rejects.toThrow('Unknown documents.dimension (saved 3D view) option "veiw" (did you mean "view"?)');
    await expect(run(documents.dimension, { view: "plan", ...ends })).rejects.toThrow("are for a locked saved 3D view");
  }
});
