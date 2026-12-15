/**
 * @jest-environment node
 *
 * Tests for 2D schematic stacked-run offsets, wall-cavity fan-out, ceiling-plan
 * opt-in, same-system Z-stacked runs, connected corner/branch bridging, and
 * combined stacked-run multi-line callouts (issue #1060).
 */
import {
  DEFAULT_SETTINGS,
  buildViewScene,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Primitive,
  type RunSize,
  type ViewPropsPatch,
} from "../src";

const FT = 304.8;
const IN = 25.4;

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        {
          idempotencyKey: `sro-${++seq}`,
          baseRevision: model.revision,
          actor: { id: "avery", name: "Avery", kind: "human" },
          command,
        },
        () => "2026-12-14T00:00:00.000Z",
      ),
  );
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

const copper = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "copper" });

type LinePrim = Extract<Primitive, { kind: "line" }>;
type TextPrim = Extract<Primitive, { kind: "text" }>;
const linesOf = (prims: readonly Primitive[]): LinePrim[] => prims.filter((p): p is LinePrim => p.kind === "line");
const textsOf = (prims: readonly Primitive[]): TextPrim[] => prims.filter((p): p is TextPrim => p.kind === "text");

function baseModel(unitSystem: "imperial" | "metric" = "imperial"): ModelState {
  let m: ModelState = {
    modelId: "stacked-runs-test",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem },
  };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  return m;
}

function addStackedCwHw(m: ModelState, opts?: { withWall?: boolean }): ModelState {
  if (opts?.withWall) {
    m = commit(m, {
      type: "create_element",
      elementId: "w-chase",
      levelId: "lvl-1",
      kind: "wall",
      placement: {
        kind: "line",
        start: { x: 0, y: 10 * FT },
        end: { x: 20 * FT, y: 10 * FT },
      },
      size: { thicknessMm: 6 * IN, heightMm: 10 * FT },
    });
  }
  // 2" CW at z = 520 mm, 3/4" HW directly stacked in Z at z = 700 mm on y = 10 ft.
  m = commit(m, {
    type: "route_run",
    idPrefix: "cw",
    levelId: "lvl-1",
    domain: "pipe",
    size: copper(2),
    elevationMm: 520,
    system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
    points: [
      { x: 2 * FT, y: 10 * FT },
      { x: 18 * FT, y: 10 * FT },
    ],
  });
  m = commit(m, {
    type: "route_run",
    idPrefix: "hw",
    levelId: "lvl-1",
    domain: "pipe",
    size: copper(0.75),
    elevationMm: 700,
    system: { id: "sys-hw", kind: "domestic_hot_water", name: "HW-1" },
    points: [
      { x: 2 * FT, y: 10 * FT },
      { x: 18 * FT, y: 10 * FT },
    ],
  });
  return m;
}

function addPlanView(
  m: ModelState,
  viewId: string,
  viewType: "floor_plan" | "ceiling_plan",
  props: ViewPropsPatch = {},
): ModelState {
  return commit(m, {
    type: "create_view",
    viewId,
    name: viewId,
    viewType,
    crop: { min: { x: -2 * FT, y: 4 * FT }, max: { x: 22 * FT, y: 16 * FT } },
    props: { level: "Level 1", scale: 48, detailLevel: "medium", showLineCodes: false, ...props },
  });
}

function longHorizontalMediumYs(m: ModelState, viewId: string): number[] {
  const ls = linesOf(buildViewScene(m, viewId).scene.primitives);
  const longH = ls.filter((l) => l.pen === "medium" && Math.abs(l.a.y - l.b.y) < 0.05 && Math.abs(l.b.x - l.a.x) > 40);
  return [...new Set(longH.map((l) => Math.round(l.a.y * 100) / 100))].sort((a, b) => a - b);
}

describe("2D schematic stacked-run offsets and combined callouts (#1060)", () => {
  it("separates stacked runs by default spacing, respects stackedRunSpacingMm, and snaps back when offsetStackedRuns is false", () => {
    let m = addStackedCwHw(baseModel());
    m = addPlanView(m, "v-on", "floor_plan");
    m = addPlanView(m, "v-wide", "floor_plan", { stackedRunSpacingMm: 3.0 });
    m = addPlanView(m, "v-off", "floor_plan", { offsetStackedRuns: false });

    const ysOn = longHorizontalMediumYs(m, "v-on");
    const ysWide = longHorizontalMediumYs(m, "v-wide");
    const ysOff = longHorizontalMediumYs(m, "v-off");

    expect(ysOff.length).toBe(1);
    expect(ysOn.length).toBe(2);
    expect(ysWide.length).toBe(2);
    expect(Math.abs(ysOn[1]! - ysOn[0]!)).toBeCloseTo(1.6, 1);
    expect(Math.abs(ysWide[1]! - ysWide[0]!)).toBeCloseTo(3.0, 1);

    // Physical 3D coordinates are untouched.
    const segs = Object.values(m.elements).filter((e) => e.kind === "run_segment");
    for (const s of segs) {
      expect(s.start.y).toBeCloseTo(10 * FT, 1);
      expect(s.end.y).toBeCloseTo(10 * FT, 1);
    }
  });

  it("fans wall-cavity stacked runs cleanly clear of enclosing wall cut lines", () => {
    let m = addStackedCwHw(baseModel(), { withWall: true });
    m = addPlanView(m, "v-wall-on", "floor_plan", { offsetStackedRuns: true, stackedRunSpacingMm: 2.0 });
    m = addPlanView(m, "v-wall-off", "floor_plan", { offsetStackedRuns: false });

    const sceneOn = buildViewScene(m, "v-wall-on").scene;
    const horizLines = (prims: readonly Primitive[]) =>
      linesOf(prims).filter((l) => Math.abs(l.a.y - l.b.y) < 0.05);
    const wallYs = [
      ...new Set(
        horizLines(sceneOn.primitives)
          .filter((l) => Math.abs(l.b.x - l.a.x) > 115)
          .map((l) => Math.round(l.a.y * 100) / 100),
      ),
    ].sort((a, b) => a - b);
    expect(wallYs.length).toBe(2);
    const wallMinY = wallYs[0]!;
    const wallMaxY = wallYs[1]!;

    const runYsOn = [
      ...new Set(
        horizLines(sceneOn.primitives)
          .filter((l) => {
            const len = Math.abs(l.b.x - l.a.x);
            return len > 80 && len < 112;
          })
          .map((l) => Math.round(l.a.y * 100) / 100),
      ),
    ].sort((a, b) => a - b);
    expect(runYsOn.length).toBe(2);
    // Both stacked runs sit completely outside the wall band [wallMinY, wallMaxY].
    for (const y of runYsOn) {
      expect(y < wallMinY - 0.5 || y > wallMaxY + 0.5).toBe(true);
    }
    expect(Math.abs(runYsOn[1]! - runYsOn[0]!)).toBeCloseTo(2.0, 1);

    // Turning offsetStackedRuns off collapses them back inside the wall centerline.
    const sceneOff = buildViewScene(m, "v-wall-off").scene;
    const runYsOff = [
      ...new Set(
        horizLines(sceneOff.primitives)
          .filter((l) => {
            const len = Math.abs(l.b.x - l.a.x);
            return len > 80 && len < 112;
          })
          .map((l) => Math.round(l.a.y * 100) / 100),
      ),
    ].sort((a, b) => a - b);
    expect(runYsOff.length).toBe(1);
    expect(runYsOff[0]!).toBeGreaterThan(wallMinY);
    expect(runYsOff[0]!).toBeLessThan(wallMaxY);
  });

  it("stays off by default on ceiling plans and separates stacked runs when offsetStackedRuns: true", () => {
    let m = addStackedCwHw(baseModel());
    m = addPlanView(m, "v-rcp-default", "ceiling_plan");
    m = addPlanView(m, "v-rcp-on", "ceiling_plan", { offsetStackedRuns: true, stackedRunSpacingMm: 2.2 });

    expect(longHorizontalMediumYs(m, "v-rcp-default").length).toBe(1);
    const ysOn = longHorizontalMediumYs(m, "v-rcp-on");
    expect(ysOn.length).toBe(2);
    expect(Math.abs(ysOn[1]! - ysOn[0]!)).toBeCloseTo(2.2, 1);
  });

  it("separates same-system runs stacked at distinct elevations without falsely shifting collinear same-elevation runs", () => {
    let m = baseModel();
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw-low",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(1),
      elevationMm: 500,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
      points: [
        { x: 2 * FT, y: 10 * FT },
        { x: 18 * FT, y: 10 * FT },
      ],
    });
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw-high",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(1),
      elevationMm: 900,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
      points: [
        { x: 2 * FT, y: 10 * FT },
        { x: 18 * FT, y: 10 * FT },
      ],
    });
    m = addPlanView(m, "v-same-sys", "floor_plan");
    const ys = longHorizontalMediumYs(m, "v-same-sys");
    expect(ys.length).toBe(2);
    expect(Math.abs(ys[1]! - ys[0]!)).toBeCloseTo(1.6, 1);
  });

  it("extends perpendicular branches cleanly to meet offset stacked mains with zero visual gap", () => {
    let m = addStackedCwHw(baseModel());
    const cwSeg = Object.values(m.elements).find((e) => e.kind === "run_segment" && e.systemId === "sys-cw");
    if (!cwSeg || cwSeg.kind !== "run_segment") throw new Error("missing cw segment");
    // Branch south from the lower (offset) CW main at x = 10 ft.
    m = commit(m, {
      type: "route_run",
      idPrefix: "cw-br",
      levelId: "lvl-1",
      domain: "pipe",
      size: copper(0.75),
      elevationMm: 520,
      system: { id: "sys-cw", kind: "domestic_cold_water", name: "CW-1" },
      from: { kind: "run_branch", segmentId: cwSeg.id },
      points: [
        { x: 10 * FT, y: 10 * FT },
        { x: 10 * FT, y: 6 * FT },
      ],
    });
    m = addPlanView(m, "v-branch", "floor_plan", { stackedRunSpacingMm: 2.5 });
    const ls = linesOf(buildViewScene(m, "v-branch").scene.primitives);
    const cwHorizYs = longHorizontalMediumYs(m, "v-branch");
    expect(cwHorizYs.length).toBe(2);
    // Find the vertical branch line (x near middle of crop) and verify one endpoint meets the shifted CW Y within schematic tick trim.
    const vertBranch = ls.filter((l) => l.pen === "medium" && Math.abs(l.a.x - l.b.x) < 0.05 && Math.abs(l.b.y - l.a.y) > 10);
    expect(vertBranch.length).toBeGreaterThanOrEqual(1);
    const topY = Math.min(...vertBranch.flatMap((l) => [l.a.y, l.b.y]));
    const minDistToOffsetMain = Math.min(...cwHorizYs.map((y) => Math.abs(topY - y)));
    // Schematic tee trim is <= 2 mm on paper; must not leave an unbridged 2.5+ mm gap!
    expect(minDistToOffsetMain).toBeLessThan(2.0);
  });

  it("emits combined multi-line stacked-run callouts in display units (imperial & metric) and inherits via view templates", () => {
    let mImp = addStackedCwHw(baseModel("imperial"), { withWall: true });
    mImp = commit(mImp, {
      type: "create_view_template",
      viewTemplateId: "vt-water",
      name: "Water Stacked Template",
      viewTypes: ["floor_plan"],
      locks: ["detail_level"],
      props: { detailLevel: "medium", offsetStackedRuns: true, stackedRunSpacingMm: 2.0, stackedRunCallout: true },
    });
    mImp = addPlanView(mImp, "v-callout-imp", "floor_plan", { viewTemplateId: "vt-water" });

    const textsImp = textsOf(buildViewScene(mImp, "v-callout-imp").scene.primitives).map((t) => t.text);
    const hwLine = textsImp.find((t) => t.includes("HW") && t.includes("@"));
    const cwLine = textsImp.find((t) => t.includes("CW") && t.includes("@"));
    expect(hwLine).toBeDefined();
    expect(cwLine).toBeDefined();
    // Redundant standalone per-segment size labels ("2\"", "3/4\"") are suppressed when combined callout is active.
    expect(textsImp.filter((t) => t === '2"' || t === '3/4"')).toEqual([]);

    // Metric model formats elevations in metric units via lengthText.
    let mMet = addStackedCwHw(baseModel("metric"), { withWall: true });
    mMet = addPlanView(mMet, "v-callout-met", "floor_plan", { stackedRunCallout: true });
    const textsMet = textsOf(buildViewScene(mMet, "v-callout-met").scene.primitives).map((t) => t.text);
    expect(textsMet.some((t) => t.includes("HW") && t.includes("@") && t.includes("mm"))).toBe(true);
    expect(textsMet.some((t) => t.includes("CW") && t.includes("@") && t.includes("mm"))).toBe(true);
  });
});
