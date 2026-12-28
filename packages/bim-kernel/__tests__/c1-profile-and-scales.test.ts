/**
 * @jest-environment node
 *
 * Issue #313 — Civil Phase 1 Foundations:
 * - Engineering & dual-scale formatting (`ENGINEERING_SCALES`, `engineeringScaleLabel`, `dualScaleLabel`, `scaleLabel`)
 * - Station-elevation profile view creation, updates, `VIEW_PROFILE_FEATURE` gating, and 10x exaggerated sheet rendering
 * - Graphic scale bar (`drawGraphicScaleBar`)
 * - Survey & grading primitives (`spotElevationPrimitives`, `slopeArrowPrimitives`,
 *   `segmentBearingDistance`, `arcCurveSummary`, `inlineTextLinePrimitives`, `hatchPolygonPrimitives`)
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  buildSheetSceneFor,
  commandSchema,
  executeCommand,
  sceneToSvg,
  withUpgradePolicy,
  type ModelState,
  type Primitive,
  type ViewElement,
  type Viewport,
} from "../src";
import {
  ENGINEERING_SCALES,
  VIEW_PROFILE_FEATURE,
  PROFILE_BAND_ELEVATION_FEATURE,
  dualScaleLabel,
  engineeringScaleLabel,
  scaleLabel,
  type ProfileViewSpec,
} from "../src/documents";
import { toDocumentRecord } from "../src/commands/views";
import { cropIsOn } from "../src/crop";
import { drawProfileView, formatProfileStation, profileLayoutMetrics } from "../src/drawing/profile-view";
import { drawGraphicScaleBar } from "../src/drawing/scale-bar";
import { viewMapping } from "../src/view-mapping/mapping";
import {
  arcCurveSummary,
  hatchPolygonPrimitives,
  inlineTextLinePrimitives,
  segmentBearingDistance,
  slopeArrowPrimitives,
  spotElevationPrimitives,
} from "../src/annotation/survey-primitives";

const FT = 304.8;

function emptyModel(id: string): ModelState {
  return { modelId: id, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function run(model: ModelState, raw: unknown): ModelState {
  const res = executeCommand(model, commandSchema.parse(raw));
  if (!res.ok) throw new Error(`Command failed: ${res.error.code}: ${res.error.message}`);
  return res.model;
}

function makeSampleProfileSpec(overrides?: Partial<ProfileViewSpec>): ProfileViewSpec {
  return {
    horizontalScale: 600, // 1" = 50'
    verticalScale: 60, // 1" = 5' (10x vertical exaggeration)
    startStationMm: 0,
    endStationMm: 400 * FT,
    minElevationMm: 90 * FT,
    maxElevationMm: 120 * FT,
    stationMajorStepMm: 100 * FT,
    elevationMajorStepMm: 5 * FT,
    stationStyle: "us_feet",
    series: [
      {
        id: "eg",
        label: "EG",
        style: "dashed",
        points: [
          { stationMm: 0, elevationMm: 113.0 * FT },
          { stationMm: 200 * FT, elevationMm: 111.5 * FT },
          { stationMm: 400 * FT, elevationMm: 109.2 * FT },
        ],
      },
      {
        id: "fg",
        label: "FG",
        style: "solid",
        pen: "medium",
        points: [
          { stationMm: 0, elevationMm: 113.5 * FT },
          { stationMm: 200 * FT, elevationMm: 112.0 * FT },
          { stationMm: 400 * FT, elevationMm: 110.0 * FT },
        ],
      },
      {
        id: "hgl",
        label: "HGL",
        style: "halftone",
        points: [
          { stationMm: 50 * FT, elevationMm: 104.2 * FT },
          { stationMm: 350 * FT, elevationMm: 102.6 * FT },
        ],
      },
    ],
    structures: [
      {
        id: "mh-1",
        label: "MH-1",
        stationMm: 50 * FT,
        topMm: 112.5 * FT,
        bottomMm: 101.0 * FT,
        widthMm: 4 * FT,
        inverts: [{ label: "OUT", elevationMm: 102.0 * FT }],
      },
      {
        id: "mh-2",
        label: "MH-2",
        stationMm: 350 * FT,
        topMm: 109.8 * FT,
        bottomMm: 99.0 * FT,
        widthMm: 4 * FT,
        inverts: [
          { label: "IN", elevationMm: 100.5 * FT },
          { label: "OUT", elevationMm: 100.3 * FT },
        ],
      },
    ],
    runs: [
      {
        id: "run-1",
        label: '18" RCP',
        startStationMm: 50 * FT,
        startInvertMm: 102.0 * FT,
        endStationMm: 350 * FT,
        endInvertMm: 100.5 * FT,
        diameterMm: 1.5 * FT,
        slopeLabel: "0.50%",
      },
    ],
    crossings: [
      {
        id: "x-1",
        label: '12" WM',
        stationMm: 200 * FT,
        elevationMm: 105.25 * FT,
        diameterMm: 1.0 * FT,
      },
    ],
    bands: [
      {
        label: "EXISTING GRADE",
        values: [
          { stationMm: 0, text: "113.00" },
          { stationMm: 100 * FT, text: "112.25" },
          { stationMm: 200 * FT, text: "111.50" },
          { stationMm: 300 * FT, text: "110.35" },
          { stationMm: 400 * FT, text: "109.20" },
        ],
      },
      {
        label: "PROPOSED INVERT",
        values: [
          { stationMm: 50 * FT, text: "102.00" },
          { stationMm: 350 * FT, text: "100.50" },
        ],
      },
    ],
    ...overrides,
  };
}

describe("engineering and dual scale formatting", () => {
  it("lists standard civil engineering scales and preserves architectural scaleLabel", () => {
    expect(ENGINEERING_SCALES.map((s) => s.scale)).toEqual([120, 240, 360, 480, 600, 720, 1200, 2400, 6000, 24000]);
    expect(ENGINEERING_SCALES.find((s) => s.scale === 240)?.label).toBe('1" = 20\'');
    expect(ENGINEERING_SCALES.find((s) => s.scale === 600)?.label).toBe('1" = 50\'');

    // Existing architectural scale labels remain intact
    expect(scaleLabel(48)).toBe('1/4" = 1\'-0"');
    expect(scaleLabel(96)).toBe('1/8" = 1\'-0"');
    expect(scaleLabel(192)).toBe('1/16" = 1\'-0"');
    // Engineering scales also resolve through scaleLabel
    expect(scaleLabel(240)).toBe('1" = 20\'');
    expect(scaleLabel(600)).toBe('1" = 50\'');
    // Arbitrary ratios fall back cleanly
    expect(scaleLabel(100)).toBe("1:100");
    // A metric project keeps the exact plotted ratio even when a viewport's
    // denominator also names a US architectural or engineering scale.
    expect(scaleLabel(96, "metric")).toBe("1:96");
    expect(scaleLabel(240, "metric")).toBe("1:240");
  });

  it("formats engineeringScaleLabel and dualScaleLabel for imperial and metric", () => {
    expect(engineeringScaleLabel(600)).toBe('1" = 50\'');
    expect(engineeringScaleLabel(60)).toBe('1" = 5\'');
    expect(engineeringScaleLabel(240)).toBe('1" = 20\'');
    expect(engineeringScaleLabel(18)).toBe("1:18");
    expect(engineeringScaleLabel(500, "metric")).toBe("1:500");

    expect(dualScaleLabel(600, 60)).toBe('1" = 50\' H, 1" = 5\' V');
    expect(dualScaleLabel(240, 24)).toBe('1" = 20\' H, 1" = 2\' V');
    expect(dualScaleLabel(500, 50, "metric")).toBe("1:500 H, 1:50 V");
  });
});

it("converts measured profile bands with the axis and preserves literal data gaps", () => {
  for (const stationStyle of ["metric", "us_feet"] as const) {
    const spec = makeSampleProfileSpec({ stationStyle, bands: [{ label: "GRADE", values: [
      { stationMm: 0, elevationMm: -3048 }, { stationMm: 100 * FT, text: "NO GROUND" },
    ] }] });
    const command = { type: "create_view", viewId: "vp", name: "Profile", viewType: "profile", props: { profile: spec } };
    expect(commandSchema.safeParse(command).success).toBe(true);
    const invalid = (value: unknown) => ({ ...command, props: { profile: { ...spec, bands: [{ label: "GRADE", values: [value] }] } } });
    expect(commandSchema.safeParse(invalid({ stationMm: 0, elevationMm: 0, text: "both" })).success).toBe(false);
    expect(commandSchema.safeParse(invalid({ stationMm: 0, elevationMm: Infinity })).success).toBe(false);
    const metrics = profileLayoutMetrics(spec);
    const labels = drawProfileView(spec, {
      center: { x: 300, y: 200 }, size: { x: metrics.totalWidthMm, y: metrics.totalHeightMm }, scale: spec.horizontalScale,
    }).flatMap((p) => p.kind === "text" ? [p.text] : []);
    expect(labels).toContain(stationStyle === "metric" ? "-3.05" : "-10.00");
    expect(labels).toContain("NO GROUND");
  }
});

describe("profile view commands and VIEW_PROFILE_FEATURE gating", () => {
  it("requires a separate peer capability only for measured cells on creation and update", () => {
    const base = emptyModel("m-band");
    const old = (f: string) => f === VIEW_PROFILE_FEATURE;
    const current = (f: string) => old(f) || f === PROFILE_BAND_ELEVATION_FEATURE;
    const text = makeSampleProfileSpec();
    const measured = makeSampleProfileSpec({ bands: [{ label: "GRADE", values: [{ stationMm: 0, elevationMm: -3048 }] }] });
    const create = (profile: ProfileViewSpec) => commandSchema.parse({
      type: "create_view", viewId: "v-prof", name: "Grade", viewType: "profile", props: { profile },
    });
    const update = (profile: ProfileViewSpec) => commandSchema.parse({
      type: "set_view_properties", viewId: "v-prof", props: { profile },
    });
    const live = withUpgradePolicy(current, () => run(base, create(measured)));
    const before = live.elements["v-prof"];
    if (before?.kind !== "view") throw new Error("Missing measured profile");
    const copy = commandSchema.parse({ type: "duplicate_view", viewId: "v-prof", newViewId: "copy" });
    const edit = commandSchema.parse({ type: "set_view_properties", viewId: "v-prof", props: { scale: 200 } });
    const deleted = withUpgradePolicy(current, () => run(live, commandSchema.parse({ type: "delete_view", viewId: "v-prof" })));
    const restore = commandSchema.parse({ type: "restore_document_elements", items: [
      { elementId: "v-prof", before, expectedVersion: deleted.elements["v-prof"]?.version },
    ] });
    for (const [start, command] of [[live, copy], [deleted, restore]] as const) {
      expect(withUpgradePolicy(old, () => executeCommand(start, command))).toMatchObject({
        ok: false, error: { message: expect.stringMatching(/Measured profile elevations/) },
      });
      expect(withUpgradePolicy(current, () => executeCommand(start, command)).ok).toBe(true);
    }
    expect(withUpgradePolicy(old, () => executeCommand(live, edit)).ok).toBe(true);
    const changed = makeSampleProfileSpec({ bands: [{ label: "GRADE", values: [{ stationMm: 0, elevationMm: -3000 }] }] });
    expect(withUpgradePolicy(old, () => executeCommand(live, update(changed))).ok).toBe(false);
    const model = withUpgradePolicy(old, () => run(base, create(text)));
    expect(withUpgradePolicy(old, () => executeCommand(model, update({ ...text, verticalScale: 24 }))).ok).toBe(true);
    for (const [start, command] of [[base, create(measured)], [model, update(measured)]] as const) {
      const refusal = withUpgradePolicy(old, () => executeCommand(start, command));
      expect(refusal.ok).toBe(false);
      if (!refusal.ok) expect(refusal.error.message).toMatch(/Measured profile elevations/);
      expect(withUpgradePolicy(current, () => executeCommand(start, command)).ok).toBe(true);
    }
  });

  it("refuses create_view and set_view_properties when peer lacks views:profile and succeeds when advertised", () => {
    const base = emptyModel("m-prof");
    const spec = makeSampleProfileSpec();

    // Refused when peer does not advertise VIEW_PROFILE_FEATURE
    const refusedCreate = withUpgradePolicy(() => false, () =>
      executeCommand(
        base,
        commandSchema.parse({
          type: "create_view",
          viewId: "v-prof",
          name: "Storm Line A Profile",
          viewType: "profile",
          props: { profile: spec },
        }),
      ),
    );
    expect(refusedCreate.ok).toBe(false);
    if (!refusedCreate.ok) expect(refusedCreate.error.message).toMatch(/Profile views can't be saved yet/i);

    // Succeeds when peer advertises VIEW_PROFILE_FEATURE
    let model = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        run(base, {
          type: "create_view",
          viewId: "v-prof",
          name: "Storm Line A Profile",
          viewType: "profile",
          props: { profile: spec },
        }),
    );

    const view = model.elements["v-prof"] as ViewElement;
    expect(view.viewType).toBe("profile");
    expect(view.props?.scale).toBe(600);
    expect(view.props?.profile?.verticalScale).toBe(60);
    expect(cropIsOn(view)).toBe(false);
    expect(viewMapping(model, view).kind).toBe("profile");
    expect(toDocumentRecord(view)?.kind).toBe("view");

    // Refuses set_view_properties updating profile when peer lacks feature
    const refusedUpdate = withUpgradePolicy(() => false, () =>
      executeCommand(
        model,
        commandSchema.parse({
          type: "set_view_properties",
          viewId: "v-prof",
          props: { profile: { ...spec, horizontalScale: 240, verticalScale: 24 } },
        }),
      ),
    );
    expect(refusedUpdate.ok).toBe(false);

    // Place on sheet, then update profile scales via set_view_properties when advertised
    model = run(model, { type: "create_sheet", sheetId: "sh-c501", number: "C-501", name: "UTILITY PROFILES" });
    model = run(model, {
      type: "place_viewport",
      viewportId: "vp-prof",
      sheetId: "sh-c501",
      viewId: "v-prof",
      center: { x: 400, y: 300 },
    });
    const vpBefore = model.elements["vp-prof"] as Viewport;
    expect(vpBefore.scale).toBe(600);

    model = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        run(model, {
          type: "set_view_properties",
          viewId: "v-prof",
          props: { profile: { ...spec, horizontalScale: 480, verticalScale: 48 } },
        }),
    );
    const updatedView = model.elements["v-prof"] as ViewElement;
    const updatedVp = model.elements["vp-prof"] as Viewport;
    expect(updatedView.props?.scale).toBe(480);
    expect(updatedView.props?.profile?.horizontalScale).toBe(480);
    expect(updatedVp.scale).toBe(480);
    expect(updatedVp.size.x).toBeGreaterThan(vpBefore.size.x);
  });

  it("validates profile spec presence, station/elevation ordering, and view type", () => {
    const base = emptyModel("m-prof-val");
    const spec = makeSampleProfileSpec();

    const missingSpec = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        executeCommand(
          base,
          commandSchema.parse({ type: "create_view", viewId: "v-1", name: "Missing Spec", viewType: "profile" }),
        ),
    );
    expect(missingSpec.ok).toBe(false);

    const badStations = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        executeCommand(
          base,
          commandSchema.parse({
            type: "create_view",
            viewId: "v-2",
            name: "Bad Stations",
            viewType: "profile",
            props: { profile: { ...spec, startStationMm: 100 * FT, endStationMm: 100 * FT } },
          }),
        ),
    );
    expect(badStations.ok).toBe(false);

    const badElev = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        executeCommand(
          base,
          commandSchema.parse({
            type: "create_view",
            viewId: "v-3",
            name: "Bad Elev",
            viewType: "profile",
            props: { profile: { ...spec, minElevationMm: 120 * FT, maxElevationMm: 100 * FT } },
          }),
        ),
    );
    expect(badElev.ok).toBe(false);

    const wrongViewType = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        executeCommand(
          base,
          commandSchema.parse({
            type: "create_view",
            viewId: "v-4",
            name: "Plan With Profile",
            viewType: "floor_plan",
            props: { level: "L1", profile: spec },
          }),
        ),
    );
    expect(wrongViewType.ok).toBe(false);
  });
});

describe("profile view end-to-end rendering on a sheet", () => {
  it("formats US feet and metric stations accurately", () => {
    expect(formatProfileStation(0, "us_feet")).toBe("0+00");
    expect(formatProfileStation(150 * FT, "us_feet")).toBe("1+50");
    expect(formatProfileStation(1234.5 * FT, "us_feet")).toBe("12+34.50");
    expect(formatProfileStation(-50 * FT, "us_feet")).toBe("-0+50");

    expect(formatProfileStation(0, "metric")).toBe("0+000");
    expect(formatProfileStation(150_000, "metric")).toBe("0+150");
    expect(formatProfileStation(1_250_000, "metric")).toBe("1+250");
  });

  it("renders a 10x exaggerated profile (1\"=50' H, 1\"=5' V) onto a sheet via buildSheetSceneFor + sceneToSvg", () => {
    const spec = makeSampleProfileSpec();
    const metrics = profileLayoutMetrics(spec);
    expect(metrics.verticalExaggeration).toBeCloseTo(10, 6);
    expect(metrics.plotWidthMm).toBeCloseTo((400 * FT) / 600, 4);
    expect(metrics.plotHeightMm).toBeCloseTo((30 * FT) / 60, 4);

    // Check crossing ellipse directly in drawProfileView for 10x vertical exaggeration
    const directPrims = drawProfileView(spec, {
      center: { x: 300, y: 200 },
      size: { x: metrics.totalWidthMm, y: metrics.totalHeightMm },
      scale: spec.horizontalScale,
    });
    const ellipseFill = directPrims.find(
      (p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && p.points.length === 24,
    );
    expect(ellipseFill).toBeDefined();
    if (ellipseFill) {
      const xs = ellipseFill.points.map((pt) => pt.x);
      const ys = ellipseFill.points.map((pt) => pt.y);
      const rx = (Math.max(...xs) - Math.min(...xs)) / 2;
      const ry = (Math.max(...ys) - Math.min(...ys)) / 2;
      // 1 ft diameter at 1"=50' H gives radius 0.254 mm -> clamped to 0.7 mm; at 1"=5' V gives radius 2.54 mm
      // Verify crossing is tall and narrow (vertically exaggerated ellipse)
      expect(ry).toBeGreaterThan(rx * 3);
      expect(ry).toBeCloseTo((1.0 * FT) / (2 * 60), 2);
    }

    // Also test with a large crossing (6 ft dia) where neither rx nor ry hits the 0.7 mm visibility floor -> exact 10:1 ratio
    const largeCrossSpec = makeSampleProfileSpec({
      crossings: [{ id: "x-big", label: '72" CULV', stationMm: 200 * FT, elevationMm: 105 * FT, diameterMm: 6 * FT }],
    });
    const largeCrossMetrics = profileLayoutMetrics(largeCrossSpec);
    const largePrims = drawProfileView(largeCrossSpec, {
      center: { x: 300, y: 200 },
      size: { x: largeCrossMetrics.totalWidthMm, y: largeCrossMetrics.totalHeightMm },
      scale: largeCrossSpec.horizontalScale,
    });
    const bigEllipse = largePrims.find(
      (p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && p.points.length === 24,
    );
    expect(bigEllipse).toBeDefined();
    if (bigEllipse) {
      const xs = bigEllipse.points.map((pt) => pt.x);
      const ys = bigEllipse.points.map((pt) => pt.y);
      const rx = (Math.max(...xs) - Math.min(...xs)) / 2;
      const ry = (Math.max(...ys) - Math.min(...ys)) / 2;
      expect(ry / rx).toBeCloseTo(10, 4);
    }

    // End-to-end sheet build + SVG export
    let model = emptyModel("m-sheet-prof");
    model = withUpgradePolicy(
      (f) => f === VIEW_PROFILE_FEATURE,
      () =>
        run(model, {
          type: "create_view",
          viewId: "v-prof-1",
          name: "MAIN LINE PROFILE",
          viewType: "profile",
          props: { profile: spec },
        }),
    );
    model = run(model, {
      type: "create_sheet",
      sheetId: "sh-c501",
      number: "C-501",
      name: "SITE PROFILES",
    });
    model = run(model, {
      type: "place_viewport",
      viewportId: "vp-prof-1",
      sheetId: "sh-c501",
      viewId: "v-prof-1",
      center: { x: 420, y: 300 },
    });

    const scene = buildSheetSceneFor(model, "sh-c501", { projectName: "Civil Phase 1" });
    const texts = scene.primitives
      .filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text")
      .map((p) => p.text);
    const svg = sceneToSvg(scene);

    // Dual scale viewport title text
    expect(texts).toContain('SCALE: 1" = 50\' H, 1" = 5\' V');
    expect(svg).toContain("MAIN LINE PROFILE");

    // Station ticks
    for (const sta of ["0+00", "1+00", "2+00", "3+00", "4+00"]) {
      expect(texts).toContain(sta);
      expect(svg).toContain(`>${sta}<`);
    }

    // Elevation ticks
    for (const el of ["90", "95", "100", "105", "110", "115", "120"]) {
      expect(texts).toContain(el);
    }

    // Ground series & overlay curve
    expect(texts).toContain("EG");
    expect(texts).toContain("FG");
    expect(texts).toContain("HGL");

    // Structure shafts with rim & inverts
    expect(texts).toContain("MH-1");
    expect(texts).toContain("RIM 112.50");
    expect(texts).toContain("INV OUT 102.00");
    expect(texts).toContain("MH-2");
    expect(texts).toContain("RIM 109.80");
    expect(texts).toContain("INV IN 100.50");
    expect(texts).toContain("INV OUT 100.30");

    // Sloped run segment callout + double-line interior fill
    expect(texts).toContain('18" RCP @ 0.50%');
    const runFills = scene.primitives.filter(
      (p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && p.points.length === 4 && p.grey === 0.9,
    );
    expect(runFills.length).toBeGreaterThanOrEqual(1);

    // Crossing marker callout
    expect(texts).toContain('12" WM (EL 105.25)');

    // Data bands
    expect(texts).toContain("EXISTING GRADE");
    expect(texts).toContain("PROPOSED INVERT");
    expect(texts).toContain("113.00");
    expect(texts).toContain("100.50");
  });
});

describe("drawGraphicScaleBar", () => {
  it('draws accurately scaled alternating bar at 1" = 20\' (scale 240)', () => {
    const prims = drawGraphicScaleBar({ at: { x: 20, y: 40 }, scale: 240, unitSystem: "imperial" });
    const fills = prims.filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill");
    const texts = prims.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const rect = prims.find((p): p is Extract<Primitive, { kind: "rect" }> => p.kind === "rect");

    // 4 divisions x 2 checkerboard rows = 8 fills (4 black, 4 white)
    expect(fills).toHaveLength(8);
    expect(fills.filter((f) => f.grey === 0)).toHaveLength(4);
    expect(fills.filter((f) => f.grey === 1)).toHaveLength(4);

    // 5 tick labels from 0 to total FT
    expect(texts).toHaveLength(5);
    expect(texts[0]!.text).toBe("0");
    expect(texts[4]!.text).toMatch(/^\d+(\.\d+)? FT$/);

    const maxFeet = Number(texts[4]!.text.replace(" FT", ""));
    expect(rect).toBeDefined();
    // Exact paper width equals (maxFeet * 304.8 mm) / 240
    expect(rect!.size.x).toBeCloseTo((maxFeet * FT) / 240, 6);
    expect(texts[4]!.at.x - texts[0]!.at.x).toBeCloseTo(rect!.size.x, 6);
  });

  it('draws accurately scaled alternating bar at 1" = 50\' (scale 600)', () => {
    const prims = drawGraphicScaleBar({ at: { x: 100, y: 200 }, scale: 600, unitSystem: "imperial" });
    const texts = prims.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const rect = prims.find((p): p is Extract<Primitive, { kind: "rect" }> => p.kind === "rect");

    expect(texts).toHaveLength(5);
    expect(texts[0]!.text).toBe("0");
    expect(texts[4]!.text).toMatch(/^\d+(\.\d+)? FT$/);
    const maxFeet = Number(texts[4]!.text.replace(" FT", ""));
    expect(rect!.size.x).toBeCloseTo((maxFeet * FT) / 600, 6);
  });

  it("supports metric scale bars and rejects non-positive scales", () => {
    const metricPrims = drawGraphicScaleBar({ at: { x: 10, y: 10 }, scale: 500, unitSystem: "metric" });
    const texts = metricPrims.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const rect = metricPrims.find((p): p is Extract<Primitive, { kind: "rect" }> => p.kind === "rect");
    expect(texts[4]!.text).toMatch(/^\d+(\.\d+)? M$/);
    const maxMeters = Number(texts[4]!.text.replace(" M", ""));
    expect(rect!.size.x).toBeCloseTo((maxMeters * 1000) / 500, 6);

    expect(drawGraphicScaleBar({ at: { x: 0, y: 0 }, scale: 0 })).toEqual([]);
    expect(drawGraphicScaleBar({ at: { x: 0, y: 0 }, scale: -100 })).toEqual([]);
  });
});

describe("survey-primitives", () => {
  it("spotElevationPrimitives emits dual TC/BC and single FFE markers", () => {
    const dual = spotElevationPrimitives({
      at: { x: 10_000, y: 20_000 },
      elevationMm: 243.1 * FT,
      prefix: "TC",
      secondaryElevationMm: 242.6 * FT,
      secondaryPrefix: "BC",
      scale: 240,
    });
    const dualLines = dual.filter((p) => p.kind === "line");
    const dualCircle = dual.find((p) => p.kind === "circle");
    const dualText = dual.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    expect(dualLines).toHaveLength(2);
    expect(dualCircle).toBeDefined();
    expect(dualText?.text).toBe("TC 243.10 / BC 242.60");

    const single = spotElevationPrimitives({
      at: { x: 0, y: 0 },
      elevationMm: 243.3 * FT,
      prefix: "FFE",
      scale: 240,
    });
    const singleText = single.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    expect(singleText?.text).toBe("FFE 243.30");

    const metric = spotElevationPrimitives({
      at: { x: 0, y: 0 },
      elevationMm: 102_450,
      unit: "m",
      scale: 500,
    });
    const metricText = metric.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    expect(metricText?.text).toBe("102.45");
  });

  it("slopeArrowPrimitives computes percent and H:V ratio and always points down-grade", () => {
    // 100 ft run dropping 2 ft -> 2.00%, pointing from (0,0) to (100 ft, 0)
    const pct = slopeArrowPrimitives({
      from: { x: 0, y: 0 },
      to: { x: 100 * FT, y: 0 },
      startElevMm: 102 * FT,
      endElevMm: 100 * FT,
      format: "percent",
      scale: 240,
    });
    const pctText = pct.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const pctShaft = pct[0] as Extract<Primitive, { kind: "line" }>;
    expect(pctText?.text).toBe("2.00%");
    expect(pctShaft.a.x).toBe(0);
    expect(pctShaft.b.x).toBeCloseTo(100 * FT, 4);

    // Reverse elevation order: start lower than end -> arrow flips so tip points to lower end (0,0)
    const ratio = slopeArrowPrimitives({
      from: { x: 0, y: 0 },
      to: { x: 30 * FT, y: 0 },
      startElevMm: 100 * FT,
      endElevMm: 110 * FT,
      format: "ratio",
      scale: 240,
    });
    const ratioText = ratio.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const ratioShaft = ratio[0] as Extract<Primitive, { kind: "line" }>;
    expect(ratioText?.text).toBe("3:1");
    expect(ratioShaft.a.x).toBeCloseTo(30 * FT, 4);
    expect(ratioShaft.b.x).toBe(0);

    // Non-integer H:V ratio (2.5:1) and flat slope
    const ratioHalf = slopeArrowPrimitives({
      from: { x: 0, y: 0 },
      to: { x: 25 * FT, y: 0 },
      startElevMm: 110 * FT,
      endElevMm: 100 * FT,
      format: "ratio",
      scale: 240,
    });
    expect(ratioHalf.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text")?.text).toBe("2.5:1");

    const flat = slopeArrowPrimitives({
      from: { x: 0, y: 0 },
      to: { x: 10 * FT, y: 0 },
      startElevMm: 100 * FT,
      endElevMm: 100 * FT,
      format: "ratio",
      scale: 240,
    });
    expect(flat.find((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text")?.text).toBe("FLAT");
  });

  it("segmentBearingDistance computes DMS quadrant bearings across all four quadrants", () => {
    const north = segmentBearingDistance({ x: 0, y: 0 }, { x: 0, y: 100 * FT });
    expect(north.bearing).toBe('N 00°00\'00" E');
    expect(north.azimuthDeg).toBeCloseTo(0, 6);
    expect(north.distanceFt).toBeCloseTo(100, 6);
    expect(north.distanceM).toBeCloseTo(30.48, 6);

    const ne = segmentBearingDistance({ x: 0, y: 0 }, { x: 1000, y: 1000 });
    expect(ne.bearing).toBe('N 45°00\'00" E');
    expect(ne.azimuthDeg).toBeCloseTo(45, 6);

    const se = segmentBearingDistance({ x: 0, y: 0 }, { x: 1000, y: -1000 });
    expect(se.bearing).toBe('S 45°00\'00" E');
    expect(se.azimuthDeg).toBeCloseTo(135, 6);

    const sw = segmentBearingDistance({ x: 0, y: 0 }, { x: -1000, y: -1000 });
    expect(sw.bearing).toBe('S 45°00\'00" W');
    expect(sw.azimuthDeg).toBeCloseTo(225, 6);

    const nw = segmentBearingDistance({ x: 0, y: 0 }, { x: -1000, y: 1000 });
    expect(nw.bearing).toBe('N 45°00\'00" W');
    expect(nw.azimuthDeg).toBeCloseTo(315, 6);
  });

  it("arcCurveSummary computes radius, arc length, delta, chord, tangent, and center from bulge", () => {
    const r = 50 * FT;
    const bulge90Ccw = Math.tan(Math.PI / 8); // 90 deg left
    const ccw = arcCurveSummary({ x: r, y: 0 }, { x: 0, y: r }, bulge90Ccw);
    expect(ccw.direction).toBe("left");
    expect(ccw.radiusMm).toBeCloseTo(r, 4);
    expect(ccw.radiusFt).toBeCloseTo(50, 4);
    expect(ccw.deltaDeg).toBeCloseTo(90, 4);
    expect(ccw.deltaDms).toBe('90°00\'00"');
    expect(ccw.arcLengthMm).toBeCloseTo((r * Math.PI) / 2, 4);
    expect(ccw.chordLengthMm).toBeCloseTo(r * Math.SQRT2, 4);
    expect(ccw.tangentLengthMm).toBeCloseTo(r, 4);
    expect(ccw.chordBearing).toBe('N 45°00\'00" W');
    expect(ccw.center).not.toBeNull();
    expect(ccw.center!.x).toBeCloseTo(0, 4);
    expect(ccw.center!.y).toBeCloseTo(0, 4);

    // Negative bulge => right turn
    const cw = arcCurveSummary({ x: 0, y: r }, { x: r, y: 0 }, -bulge90Ccw);
    expect(cw.direction).toBe("right");
    expect(cw.radiusFt).toBeCloseTo(50, 4);
    expect(cw.center!.x).toBeCloseTo(0, 4);
    expect(cw.center!.y).toBeCloseTo(0, 4);

    // Zero bulge => straight
    const straight = arcCurveSummary({ x: 0, y: 0 }, { x: 100 * FT, y: 0 }, 0);
    expect(straight.direction).toBe("straight");
    expect(straight.radiusMm).toBe(Infinity);
    expect(straight.deltaDeg).toBe(0);
    expect(straight.center).toBeNull();
  });

  it("inlineTextLinePrimitives breaks the line cleanly around repeating inline text codes", () => {
    const scale = 240; // 1" = 20'
    // 200 ft = 60,960 mm => 254 mm on paper; at 25 mm spacing expect 10 inline codes
    const prims = inlineTextLinePrimitives({
      a: { x: 0, y: 0 },
      b: { x: 200 * FT, y: 0 },
      code: "LOD",
      scale,
      spacingPaperMm: 25,
    });
    const texts = prims.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text");
    const lines = prims.filter((p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line");

    expect(texts.length).toBeGreaterThanOrEqual(8);
    expect(texts.every((t) => t.text === "LOD")).toBe(true);
    expect(lines.length).toBe(texts.length + 1);

    // Verify no line segment passes through any text center (clean gap around every label)
    for (const t of texts) {
      for (const ln of lines) {
        const minX = Math.min(ln.a.x, ln.b.x);
        const maxX = Math.max(ln.a.x, ln.b.x);
        expect(t.at.x > minX + 1 && t.at.x < maxX - 1).toBe(false);
      }
    }

    // Short segment falls back to an unbroken line without text
    const short = inlineTextLinePrimitives({
      a: { x: 0, y: 0 },
      b: { x: 500, y: 0 },
      code: "LOD",
      scale,
    });
    expect(short).toHaveLength(1);
    expect(short[0]!.kind).toBe("line");
  });

  it("hatchPolygonPrimitives clips parallel and cross-hatch lines cleanly to convex and concave polygons", () => {
    // Non-convex L-shaped polygon: [0..1000, 0..1000] minus top-right quadrant [500..1000, 500..1000]
    const lShape = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 500 },
      { x: 500, y: 500 },
      { x: 500, y: 1000 },
      { x: 0, y: 1000 },
    ];
    const single = hatchPolygonPrimitives({ outline: lShape, angleDeg: 45, spacingModelMm: 100 });
    expect(single.length).toBeGreaterThan(5);
    for (const p of single) {
      expect(p.kind).toBe("line");
      if (p.kind !== "line") continue;
      // Midpoint of every clipped segment must be inside the L-shape (never in the cutout x > 500 && y > 500)
      const mx = (p.a.x + p.b.x) / 2;
      const my = (p.a.y + p.b.y) / 2;
      expect(mx >= -1e-3 && mx <= 1000 + 1e-3).toBe(true);
      expect(my >= -1e-3 && my <= 1000 + 1e-3).toBe(true);
      expect(mx > 501 && my > 501).toBe(false);
    }

    const cross = hatchPolygonPrimitives({ outline: lShape, angleDeg: 45, spacingModelMm: 100, crossHatch: true });
    expect(cross.length).toBeGreaterThan(single.length * 1.5);
  });
});
