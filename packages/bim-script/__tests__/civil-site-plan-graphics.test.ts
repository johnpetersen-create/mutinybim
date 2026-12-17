/**
 * @jest-environment node
 *
 * Bug #7 (a, c): a script sets a plan's civil site graphics with
 * `civil.setSitePlanGraphics` (no raw `set_view_properties`) and ties project
 * zero to the vertical datum with `building.setSiteCrs({ projectBaseElevation })`.
 * The printed sheet then labels contours and the pad FFE in NAVD88.
 */
import { withUpgradePolicy, DEFAULT_SETTINGS, buildSheetSceneFor, executeCommand, modelToShared, siteOf, INTERNAL_ORIGIN, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, civil, defineScript, documents, runScript, searchReference, sliceModel, units } from "../src";

const FT = 304.8;
const ft = units.ft;

/** Existing grade falls from +1' to -2' in project elevations; proposed pad flat at 0'. */
const LANDXML = `<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces>
<Surface name="Existing Grade"><Definition surfType="TIN"><Pnts><P id="1">0 0 1</P><P id="2">40 0 1</P><P id="3">40 60 -2</P><P id="4">0 60 -2</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

const features = Object.values(PROTOCOL_FEATURES);

async function apply(modelId: string, script: ReturnType<typeof defineScript>, base?: ModelState) {
  const set = PackSet.create([CIVIL_PACK]);
  bindModelPacks(modelId, set);
  const start: ModelState = base ?? { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), scriptHash: `sha256:${modelId}`, values: {}, packs: set });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}: ${JSON.stringify(out).slice(0, 400)}`);
  let after: ModelState | null = null;
  const checked = withPackSet(set, () => checkScriptOutput(start, out, { features, onAfterEdits: (m) => { after = m; } }));
  if (!checked.ok || !after) throw new Error(`script refused: ${JSON.stringify(checked).slice(0, 600)}`);
  return { model: after as ModelState, set, out };
}

const gradingScript = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "view"] },
  parameters: {},
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0), id: "L1" });
    building.setSiteCrs(ctx, { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS", benchmarks: [{ id: "bm-1", name: "BM-1", elevation: ft(14.62) }], projectBaseElevation: ft(15) });
    building.floor(ctx, { level: l1, points: [{ x: ft(10), y: ft(10) }, { x: ft(30), y: ft(10) }, { x: ft(30), y: ft(40) }, { x: ft(10), y: ft(40) }], thickness: units.in(6), id: "slab-l1" });
    civil.importLandXml(ctx, { landXml: LANDXML, level: l1 });
    const plan = documents.planView(ctx, { level: l1, name: "Grading Plan", scale: 120, discipline: "civil", id: "v-grading" });
    civil.setSitePlanGraphics(ctx, plan, { mode: "grading", maskBuildingInterior: true, elevations: "datum", finishedFloorSlabId: "slab-l1" });
    const sheet = documents.sheet(ctx, { number: "C-102", name: "Grading Plan (NAVD88)", discipline: "civil", id: "s-c102" });
    documents.place(ctx, sheet, plan, { x: units.mm(260), y: units.mm(200) });
  },
});

function sheetTexts(model: ModelState, set: PackSet, sheetId: string): string[] {
  const scene = withPackSet(set, () => buildSheetSceneFor(model, sheetId, { projectName: "Datum test" }));
  return scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
}

describe("civil.setSitePlanGraphics and the vertical datum", () => {
  it("is found by the reference for the words people use", () => {
    for (const q of ["civil site plan graphics", "grading plan contours ffe", "navd88 contour labels", "site plan overlay view"]) {
      expect(searchReference(q, 5).map((h) => h.name)).toContain("civil.setSitePlanGraphics");
    }
    expect(searchReference("project base elevation vertical datum", 5).map((h) => h.name)).toContain("building.setSiteCrs");
  });

  it("stores the overlay on the view and prints contours and the pad FFE in NAVD88 on the sheet", async () => {
    const { model, set } = await apply("civil-plan-graphics-datum", gradingScript);
    const view = model.elements["v-grading"] as ViewElement;
    expect((view.props as { civilSite?: unknown }).civilSite).toEqual({ mode: "grading", maskBuildingInterior: true, elevations: "datum", finishedFloorSlabId: "slab-l1" });
    expect(modelToShared(siteOf(model), INTERNAL_ORIGIN).elevation).toBeCloseTo(15 * FT, 6);

    const texts = sheetTexts(model, set, "s-c102");
    expect(texts).toEqual(expect.arrayContaining(["PROPOSED BUILDING PAD — FFE 15.00' NAVD88", "ELEVATIONS: NAVD88", "PROJECT ZERO = 15.00' NAVD88"]));
    // The printed contour labels are datum feet (14' and 15' NAVD88 cross the plan), never project feet.
    const contours = texts.filter((t) => t.startsWith("EG "));
    expect(contours.length).toBeGreaterThan(0);
    expect(contours.every((t) => t === "EG 14'" || t === "EG 15'")).toBe(true);
    expect(texts.join("|")).not.toContain("102.00");
  });

  it("merges a later change into the view's settings and switches the sheet to project elevations", async () => {
    const first = await apply("civil-plan-graphics-merge", gradingScript);
    const toProject = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["view"] },
      parameters: {},
      run(ctx) {
        civil.setSitePlanGraphics(ctx, "Grading Plan", { elevations: "project" });
      },
    });
    const { model, set } = await apply("civil-plan-graphics-merge", toProject, first.model);
    expect(((model.elements["v-grading"] as ViewElement).props as { civilSite?: unknown }).civilSite).toEqual({ mode: "grading", maskBuildingInterior: true, elevations: "project", finishedFloorSlabId: "slab-l1" });
    const texts = sheetTexts(model, set, "s-c102");
    expect(texts).toEqual(expect.arrayContaining(["PROPOSED BUILDING PAD — FFE 0.00'", "ELEVATIONS: PROJECT", "PROJECT ZERO = 15.00' NAVD88"]));
    const contours = texts.filter((t) => t.startsWith("EG "));
    expect(contours.length).toBeGreaterThan(0);
    expect(contours.every((t) => t === "EG -1'" || t === "EG 0'")).toBe(true);
  });

  it("refuses an unknown option, a missing view, a non-plan view and a first call with no mode", async () => {
    const tries: Record<string, (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void> = {
      unknown: (ctx) => civil.setSitePlanGraphics(ctx, "Grading Plan", { mode: "grading", contours: true } as never),
      badDatum: (ctx) => building.setSiteCrs(ctx, { projectBaseElevation: ft(5) }),
      missing: (ctx) => civil.setSitePlanGraphics(ctx, "No Such View", { mode: "grading" }),
      badMode: (ctx) => civil.setSitePlanGraphics(ctx, "Grading Plan", { mode: "topo" as never }),
      section: (ctx) => {
        const s = documents.sectionView(ctx, { name: "Sec", from: { x: ft(0), y: ft(0) }, to: { x: ft(10), y: ft(0) } });
        civil.setSitePlanGraphics(ctx, s, { mode: "grading" });
      },
      noMode: (ctx) => {
        const l = building.level(ctx, { name: "L2", elevation: ft(12) });
        const p = documents.planView(ctx, { level: l, name: "Bare plan" });
        civil.setSitePlanGraphics(ctx, p, { showLegend: false });
      },
    };
    const messages: Record<string, string> = {};
    for (const [name, body] of Object.entries(tries)) {
      const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["view"] }, parameters: {}, run: (ctx) => { body(ctx); } });
      const base: ModelState = { modelId: `refuse-${name}`, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      messages[name] = await runScript(script, { slice: sliceModel(base, script.manifest.reads, [], features), scriptHash: `sha256:refuse-${name}`, values: {} }).then(
        (out) => `no error: ${out.kind}`,
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
    }
    expect(messages.unknown).toMatch(/unknown option "contours"/);
    expect(messages.badDatum).toMatch(/needs a verticalDatum/);
    expect(messages.missing).toMatch(/no view "No Such View"/);
    expect(messages.badMode).toMatch(/mode "topo" isn't one of/);
    expect(messages.section).toMatch(/civil site graphics draw on floor\/site plans/);
    expect(messages.noMode).toMatch(/give a mode/);
  });

  it("moves project zero only vertically, keeping the site's easting and northing", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        building.setSiteCrs(ctx, { verticalDatum: "NAVD88", projectBaseElevation: ft(15) });
      },
    });
    // A site already placed on the survey grid; every slice carries the site record, so its plan coordinates stay.
    const empty: ModelState = { modelId: "crs-keeps-grid", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const placed = executeCommand(empty, { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 3_500_000, northSouth: 1_200_000, elevation: 0 } });
    if (!placed.ok) throw new Error(placed.error.message);
    const moved = executeCommand(placed.model, { type: "set_project_origin", mode: "move_point", position: { x: 0, y: 0, z: 2 * FT } });
    if (!moved.ok) throw new Error(moved.error.message);
    const named = withUpgradePolicy(() => true, () => executeCommand(moved.model, { type: "set_site_crs", crs: { verticalDatum: "NAVD88" } }));
    if (!named.ok) throw new Error(named.error.message);
    const { model } = await apply("crs-keeps-grid", script, named.model);
    expect(modelToShared(siteOf(model), INTERNAL_ORIGIN).elevation).toBeCloseTo(15 * FT, 6);
    expect(siteOf(model).basePointShared).toEqual({ eastWest: 3_500_000, northSouth: 1_200_000, elevation: 17 * FT });
    expect(siteOf(model).crs?.verticalDatum).toBe("NAVD88");
  });
});
