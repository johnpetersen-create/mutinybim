/**
 * @jest-environment node
 *
 * Bug #7 (b, c): civil plans print elevations read from the model, in the
 * site's vertical datum when one is set.
 *
 * - Grading contours fall on whole datum feet and label datum elevations
 *   (project zero tied to 15.00' NAVD88: "EG 14'", not "EG -1'"), with a view
 *   switch back to project elevations.
 * - The grading and site plan overlays print the FFE from the ground-floor
 *   slab's top (never a canned 102.00'), in the datum, and leave it off when
 *   the slab's level is unknown.
 * - Spot grades from `generateGradingAnnotations` follow the same datum.
 */
import {
  DEFAULT_SETTINGS,
  asElementId,
  dimensionLabels,
  dimensionValues,
  type DrawingItem,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PlanGraphic,
  type PlanGraphicsContext,
  type Primitive,
  type Revision,
  type ViewElement,
  type ViewGraphicsContext,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import {
  CIVIL_PACK,
  CIVIL_SITE_GRAPHICS_ROW,
  CREATE_FEATURE_LINE,
  GRADING_SURFACE_KIND_ROW,
  IMPORT_LANDXML_SURFACES,
  civilElevationFrame,
  civilSiteViewPropsSchema,
  extractGradingContourChains,
  generateGradingAnnotations,
  readGradingSurfaces,
} from "../src";

const FT = 304.8;
const SET = PackSet.create([CIVIL_PACK]);

/** Existing grade falls from +1' (x = 0) to -2' (x = 60') in project elevations; proposed pad is flat at 0'. */
const LANDXML = `<?xml version="1.0"?><LandXML version="1.2"><Units><Imperial linearUnit="foot"/></Units><Surfaces>
<Surface name="Existing Grade"><Definition surfType="TIN"><Pnts><P id="1">0 0 1</P><P id="2">40 0 1</P><P id="3">40 60 -2</P><P id="4">0 60 -2</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
<Surface name="Proposed Pad"><Definition surfType="TIN"><Pnts><P id="1">0 0 0</P><P id="2">40 0 0</P><P id="3">40 60 0</P><P id="4">0 60 0</P></Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface>
</Surfaces></LandXML>`;

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  return withPackSet(SET, () =>
    withUpgradePolicy(
      () => true,
      () => {
        let m = model;
        for (const cmd of cmds) {
          const res = executeCommand(m, cmd);
          if (!res.ok) throw new Error(`${cmd.type}: ${res.error.code} — ${res.error.message}`);
          m = res.model;
        }
        return m;
      },
    ),
  );
}

interface SiteOptions {
  readonly verticalDatum?: string;
  /** Project zero's elevation in the datum, ft. */
  readonly projectZeroFt?: number;
  readonly levelFt?: number;
}

function siteModel(opts: SiteOptions = {}): ModelState {
  const base: ModelState = { modelId: "civil-datum", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const cmds: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: Math.round((opts.levelFt ?? 0) * FT) },
    {
      type: "create_element",
      elementId: "slab-l1",
      levelId: "L1",
      kind: "slab",
      placement: { kind: "area", outline: [{ x: 3048, y: 3048 }, { x: 9144, y: 3048 }, { x: 9144, y: 12192 }, { x: 3048, y: 12192 }] },
    } as Command,
    { type: IMPORT_LANDXML_SURFACES, landXml: LANDXML, levelId: "L1" } as unknown as Command,
    {
      type: CREATE_FEATURE_LINE,
      id: "fl-pad",
      name: "Building Pad",
      role: "building_pad",
      closed: true,
      levelId: "L1",
      vertices: [
        { xMm: 3048, yMm: 3048, elevationMm: 0, label: "FFE" },
        { xMm: 9144, yMm: 3048, elevationMm: 0, label: "FFE" },
        { xMm: 9144, yMm: 12192, elevationMm: 0, label: "FFE" },
        { xMm: 3048, yMm: 12192, elevationMm: 0, label: "FFE" },
      ],
    } as unknown as Command,
  ];
  if (opts.verticalDatum !== undefined) {
    cmds.push({ type: "set_site_crs", crs: { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: opts.verticalDatum, linearUnit: "ftUS", benchmarks: [{ id: "bm-1", name: "BM-1", elevationMm: Math.round(14.62 * FT) }] } } as Command);
  }
  if (opts.projectZeroFt !== undefined) {
    cmds.push({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 0, northSouth: 0, elevation: opts.projectZeroFt * FT } } as Command);
  }
  return run(base, cmds);
}

function planCtx(model: ModelState, viewHints?: PlanGraphicsContext["viewHints"]): PlanGraphicsContext {
  return {
    elements: model.elements,
    unitSystem: "imperial",
    scale: 240,
    levelId: "L1",
    detail: "medium",
    drawing: "view",
    lookingUp: false,
    discipline: "civil",
    ...(viewHints ? { viewHints } : {}),
    connectedTo: () => null,
  };
}

function contourLabels(model: ModelState, surfaceName: string, viewHints?: PlanGraphicsContext["viewHints"]): string[] {
  const surface = Object.values(model.elements).find((e) => (e as { name?: string }).name === surfaceName) as BimElement;
  const graphics = withPackSet(SET, () => GRADING_SURFACE_KIND_ROW.planGraphics?.(surface, planCtx(model, viewHints)) ?? []) as readonly PlanGraphic[];
  return [...new Set(graphics.flatMap((g) => (g.form === "text" ? [g.text] : [])))].sort();
}

function overlayTexts(model: ModelState, hints: object): string[] {
  const view = { id: "v-site", kind: "view", name: "Site", viewType: "floor_plan", props: { level: "L1", discipline: "civil", civilSite: hints } } as unknown as ViewElement;
  const prims: Primitive[] = [];
  const ctx: ViewGraphicsContext = {
    model,
    view,
    shown: new Map(),
    toPaper: (p) => ({ x: 200 + p.x / 240, y: 150 - p.y / 240 }),
    scale: 240,
    window: { min: { x: 0, y: 0 }, max: { x: 400, y: 300 } },
    prims,
  };
  withPackSet(SET, () => CIVIL_SITE_GRAPHICS_ROW.draw(ctx, hints));
  return prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
}

describe("civil elevations in the site's vertical datum", () => {
  it("reads project zero through the project base point's datum elevation, not a benchmark", () => {
    expect(civilElevationFrame(siteModel().elements)).toEqual({ offsetMm: 0, datum: null, site: null });
    const tied = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    expect(civilElevationFrame(tied.elements, "datum")).toEqual({ offsetMm: 15 * FT, datum: "NAVD88", site: { datum: "NAVD88", projectZeroMm: 15 * FT } });
    expect(civilElevationFrame(tied.elements, "project")).toEqual({ offsetMm: 0, datum: null, site: { datum: "NAVD88", projectZeroMm: 15 * FT } });
    expect(civilElevationFrame(tied.elements).datum).toBeNull();
    const untied = siteModel({ verticalDatum: "NAVD88" });
    expect(civilElevationFrame(untied.elements, "datum")).toEqual({ offsetMm: 0, datum: null, site: null });
    expect(overlayTexts(untied, { mode: "grading", elevations: "datum", showLegend: false })).toContain("ELEVATIONS: PROJECT — NO VERIFIED VERTICAL TIE");
    const bad = { ...tied.elements, site: { ...tied.elements.site, basePointShared: { elevation: NaN } } as BimElement };
    expect(civilElevationFrame(bad, "datum").datum).toBeNull();
  });

  it("labels contours in project elevations when the site has no vertical datum", () => {
    expect(contourLabels(siteModel(), "Existing Grade")).toEqual(["EG -1'", "EG 0'"]);
  });

  it("labels contours in NAVD88 when project zero is tied to 15.00', and back in project elevations on request", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    expect(contourLabels(model, "Existing Grade", { civilSite: { mode: "grading", elevations: "datum" } })).toEqual(["EG 14'", "EG 15'"]);
    expect(contourLabels(model, "Existing Grade")).toEqual(["EG -1'", "EG 0'"]);
    expect(contourLabels(model, "Existing Grade", { civilSite: { mode: "off", elevations: "datum" } })).toEqual(["EG -1'", "EG 0'"]);
    expect(contourLabels(model, "Existing Grade", { civilSite: { mode: "grading", elevations: "project" } })).toEqual(["EG -1'", "EG 0'"]);
  });

  it("puts contours on whole datum feet when project zero sits between them", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15.4 });
    const existing = readGradingSurfaces(model.elements).surfaces.find((s) => s.role === "existing");
    if (!existing) throw new Error("no existing surface");
    const chains = extractGradingContourChains(existing, { units: "imperial", elevationOffsetMm: 15.4 * FT });
    // Datum range 13.4'..16.4' → whole-foot contours at 14', 15', 16', cut at -1.4', -0.4', 0.6' in the model.
    expect([...new Set(chains.map((c) => c.label))].sort()).toEqual(["EG 14'", "EG 15'", "EG 16'"]);
    for (const c of chains) {
      expect(c.labelElevationMm - c.elevationMm).toBeCloseTo(15.4 * FT, 6);
      expect(Number.isInteger(Math.round((c.labelElevationMm / FT) * 1e6) / 1e6)).toBe(true);
    }
    expect(contourLabels(model, "Existing Grade", { civilSite: { mode: "grading", elevations: "datum" } })).toEqual(["EG 14'", "EG 15'", "EG 16'"]);
  });

  it("prints the grading pad FFE from the slab's top in the datum, never a canned number", () => {
    const tied = overlayTexts(siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 }), { mode: "grading", elevations: "datum", finishedFloorSlabId: "slab-l1" });
    expect(tied).toContain("PROPOSED BUILDING PAD — FFE 15.00' NAVD88");
    expect(tied).toEqual(expect.arrayContaining(["ELEVATIONS: NAVD88", "PROJECT ZERO = 15.00' NAVD88"]));
    expect(tied.join("|")).not.toContain("102.00");

    const project = overlayTexts(siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 }), { mode: "grading", elevations: "project", finishedFloorSlabId: "slab-l1" });
    expect(project).toContain("PROPOSED BUILDING PAD — FFE 0.00'");
    expect(project).toEqual(expect.arrayContaining(["ELEVATIONS: PROJECT", "PROJECT ZERO = 15.00' NAVD88"]));

    // No datum: the level's own elevation, read from the model.
    const raised = overlayTexts(siteModel({ levelFt: 4 }), { mode: "grading", elevations: "datum", finishedFloorSlabId: "slab-l1" });
    expect(raised).toContain("PROPOSED BUILDING PAD — FFE 4.00'");
    expect(raised).toContain("ELEVATIONS: PROJECT — NO VERIFIED VERTICAL TIE");
  });

  it("leaves the FFE off when the slab's level is not in the model", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    const slab = model.elements["slab-l1"] as BimElement & { placement: { levelId: string } };
    const orphan: ModelState = { ...model, elements: { ...model.elements, "slab-l1": { ...slab, placement: { ...slab.placement, levelId: "gone" } } as BimElement } };
    const texts = overlayTexts(orphan, { mode: "grading", elevations: "datum", finishedFloorSlabId: "slab-l1" });
    expect(texts).toContain("PROPOSED BUILDING PAD");
    expect(texts.some((t) => t.includes("FFE"))).toBe(false);
  });

  it("never assumes the largest slab is a finished floor, or substitutes one for a missing or sloped selection", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    const slab = model.elements["slab-l1"]!;
    if (slab.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("no placed slab");
    const hints = { mode: "grading", elevations: "datum" };
    expect(overlayTexts(model, hints).join("|")).not.toContain("FFE");
    expect(overlayTexts(model, { ...hints, finishedFloorSlabId: "missing" }).join("|")).not.toContain("FFE");
    const ramp = { ...slab, placement: { ...slab.placement, slope: { directionDeg: 0, rise: 0.05 } } };
    const sloping = { ...model, elements: { ...model.elements, [slab.id]: ramp } };
    expect(overlayTexts(sloping, { ...hints, finishedFloorSlabId: slab.id }).join("|")).not.toContain("FFE");
    const small = { ...slab, id: asElementId("small"), outline: slab.outline.map(({ x, y }) => ({ x: x / 3, y: y / 3 })), placement: { ...slab.placement, offsetMm: FT } } as BimElement;
    const pair = { ...model, elements: { ...model.elements, small } };
    expect(overlayTexts(pair, { ...hints, finishedFloorSlabId: "small" })).toContain("PROPOSED BUILDING PAD — FFE 16.00' NAVD88");
  });

  it("shifts movable spot labels in a datum view but leaves the project elevation and other plans alone", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    const spot = { shape: "dimension", points: [{ x: 3050, y: 3050 }, { x: 3600, y: 3600 }], dim: { kind: "spot_elevation", offsetMm: 0, prefix: "FG ", style: { units: "ft", roundTo: 0.01 } } } as unknown as DrawingItem;
    const view = (elevations: string) => ({ viewType: "floor_plan", props: { civilSite: { mode: "grading", elevations } } } as unknown as ViewElement);
    withPackSet(SET, () => {
      expect(dimensionValues(model, view("datum"), spot)).toEqual([0]);
      expect(dimensionLabels(model, view("datum"), spot)[0]).toMatch(/^FG 15/);
      expect(dimensionLabels(model, view("project"), spot)[0]).toMatch(/^FG 0/);
    });
  });

  it("prints the site plan FFE from the model as well", () => {
    const texts = overlayTexts(siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 }), { mode: "site_plan", showLegend: false, elevations: "datum", finishedFloorSlabId: "slab-l1" });
    expect(texts.some((t) => t.endsWith("|  FFE 15.00' NAVD88"))).toBe(true);
    expect(texts.join("|")).not.toContain("102.00");
  });

  it("prints spot grades in the datum and keeps model elevations alongside", () => {
    const model = siteModel({ verticalDatum: "NAVD88", projectZeroFt: 15 });
    const datum = withPackSet(SET, () => generateGradingAnnotations(model.elements, { units: "imperial", includeSlopeArrows: false, elevations: "datum" }));
    expect(datum.datum).toBe("NAVD88");
    expect(datum.spots.find((s) => s.prefix === "FFE")).toMatchObject({ label: "FFE 15.00", elevationMm: 0, labelElevationMm: 15 * FT });
    const project = withPackSet(SET, () => generateGradingAnnotations(model.elements, { units: "imperial", includeSlopeArrows: false, elevations: "project" }));
    expect(project.datum).toBeNull();
    expect(project.spots.find((s) => s.prefix === "FFE")?.label).toBe("FFE 0.00");
  });

  it("stores the elevations switch and refuses anything else", () => {
    expect(civilSiteViewPropsSchema.safeParse({ mode: "grading", elevations: "datum" }).success).toBe(true);
    expect(civilSiteViewPropsSchema.safeParse({ mode: "grading", elevations: "project" }).success).toBe(true);
    expect(civilSiteViewPropsSchema.safeParse({ mode: "grading", elevations: "survey" }).success).toBe(false);
  });
});
