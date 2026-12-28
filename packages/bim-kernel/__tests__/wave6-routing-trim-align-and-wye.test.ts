/**
 * @jest-environment node
 *
 * Wave 6 — Issues #1056 & #1059 kernel primitives:
 * - No S-bend / giant-loop on nearby perpendicular pipe connect (`auto_connect_runs` & `planOrthogonalLRoute`)
 * - No illegal diagonal on small parallel offset (`planOrthogonalLRoute`)
 * - `trim_extend_runs` (`corner`, `single`, `multiple`)
 * - `align_elements` (`center`, `x`, `y`, `elevation`) for runs, parts, and walls
 * - Spatial `openEndsNear` index backed by the 4 m `runsNear` grid
 * - Single-source-of-truth `resolveSegmentFlowDirection` on sloped, flat (`flowForestOf`), and neighbour-sloped runs
 * - Fine (double-line) 2D host-wall break across hosted tee/wye fitting spans
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  canonicalJson,
  legalRunAngles,
  openEndsNear,
  planCommit,
  planOrthogonalLRoute,
  resolveSegmentFlowDirection,
  resolveSegmentFlowSign,
  validateModel,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
  type Vec2,
} from "../src";
import { drawRunSegment } from "../src/drawing/runs";
import { pipeFittingBody, hostedHalfLength } from "../src/routing/pipe/geometry";
import { resolveFitting } from "../src/routing/fittings/library";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-14T00:00:00.000Z";
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Cold Water 1" };
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary 1" };
const PIPE2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "copper" as const };
const PIPE3_PVC = { shape: "pipe" as const, nominalMm: 3 * IN, material: "pvc" as const };
const PIPE2_PVC = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };
const RECT12 = { shape: "rect" as const, width: 12 * IN, height: 10 * IN };
const Z = 10 * FT;

let seq = 0;
class TestModel {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(id = "wave6-kernel") {
    this.head = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  submit(command: Command) {
    seq += 1;
    const base = this.head.revision;
    const req: CommandRequest = {
      idempotencyKey: `w6k-${seq}`,
      baseRevision: base,
      actor: { id: "engineer", name: "Engineer", kind: "human" },
      command,
      clientSessionId: "wave6",
    };
    const decision = withUpgradePolicy(
      () => true,
      () => planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log),
    );
    if (decision.ok) {
      expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
      this.head = decision.model;
      this.log.push(decision.changeset);
    }
    return decision;
  }
  ok(command: Command): Changeset {
    const d = this.submit(command);
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    return d.changeset;
  }
  refused(command: Command): string {
    const before = this.head;
    const d = this.submit(command);
    if (d.ok) throw new Error(`expected ${command.type} to be refused`);
    expect(this.head).toBe(before);
    return d.error.message;
  }
  segments(): RunSegment[] {
    return Object.values(this.head.elements).filter((e): e is RunSegment => e.kind === "run_segment");
  }
  fittings(): RunFitting[] {
    return Object.values(this.head.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
  }
}

function legAngleDeg(a: Vec2, b: Vec2): number {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  return (Math.atan2(Math.min(dx, dy), Math.max(dx, dy)) * 180) / Math.PI;
}

describe("Wave 6 (#1056) — S-bend/loop elimination in planOrthogonalLRoute and auto_connect_runs", () => {
  it("planOrthogonalLRoute never emits an arbitrary diagonal for parallel/opposite slight offsets", () => {
    const start: Vec2 = { x: 0, y: 0 };
    const end: Vec2 = { x: 1000, y: 60 }; // small 60 mm lateral offset (< minLeg 120)
    const orthOnly = planOrthogonalLRoute({
      from: start,
      to: end,
      startDir: { x: 1, y: 0 },
      endDir: { x: -1, y: 0 },
      minLegMm: 120,
      legal: legalRunAngles({ domain: "pipe", discreteTurnAngles: [90] }),
    });
    expect(orthOnly).not.toBeNull();
    const ptsOrth = [start, ...(orthOnly ?? [])];
    for (let i = 0; i + 1 < ptsOrth.length; i++) {
      const a = ptsOrth[i]!;
      const b = ptsOrth[i + 1]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-3) continue;
      // Every segment must be strictly orthogonal (0° or 90°).
      expect(legAngleDeg(a, b)).toBeLessThan(0.5);
    }

    const with45 = planOrthogonalLRoute({
      from: start,
      to: { x: 1000, y: 140 },
      startDir: { x: 1, y: 0 },
      endDir: { x: -1, y: 0 },
      minLegMm: 120,
      legal: legalRunAngles({ domain: "pipe", discreteTurnAngles: [45, 90] }),
    });
    expect(with45).not.toBeNull();
    const pts45 = [start, ...(with45 ?? [])];
    for (let i = 0; i + 1 < pts45.length; i++) {
      const a = pts45[i]!;
      const b = pts45[i + 1]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-3) continue;
      const deg = legAngleDeg(a, b);
      // Every segment must be strictly 0°/90° or 45°.
      expect(deg < 0.5 || Math.abs(deg - 45) < 0.5).toBe(true);
    }
  });

  it("planOrthogonalLRoute takes the direct single-corner intersection instead of an overshoot hook when perpendicular rays converge nearby", () => {
    const start: Vec2 = { x: 1000, y: 0 };
    const end: Vec2 = { x: 1080, y: 80 }; // both 80 mm (< minLeg 150) from corner (1080, 0)
    const pts = planOrthogonalLRoute({
      from: start,
      to: end,
      startDir: { x: 1, y: 0 },
      endDir: { x: 0, y: -1 },
      minLegMm: 150,
    });
    expect(pts).toEqual([{ x: 1080, y: 0 }, { x: 1080, y: 80 }]);
  });

  it("auto_connect_runs joins two nearby perpendicular open pipe ends with a single corner elbow and zero S-bend legs", () => {
    const m = new TestModel("no-sbend");
    // Pipe A runs east from x=0 to x=1950 at y=0 (50 mm short of corner x=2000, y=0 — less than clearMm).
    m.ok({
      type: "route_run",
      idPrefix: "pa",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 0, y: 0 }, { x: 1950, y: 0 }],
    });
    // Pipe B runs north from y=50 to y=2000 at x=2000 (open start faces south toward corner x=2000, y=0).
    m.ok({
      type: "route_run",
      idPrefix: "pb",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 2000, y: 50 }, { x: 2000, y: 2000 }],
    });

    m.ok({
      type: "auto_connect_runs",
      a: { elementId: "pa-s1", port: "end" },
      b: { elementId: "pb-s1", port: "start" },
      idPrefix: "join-ab",
    });

    // Direct corner join: still exactly 2 segments and 1 elbow at (2000, 0) — zero extra S-bend/loop segments!
    expect(m.segments()).toHaveLength(2);
    const elbows = m.fittings().filter((f) => f.fittingType === "elbow");
    expect(elbows).toHaveLength(1);
    expect(elbows[0]!.position.x).toBeCloseTo(2000, 1);
    expect(elbows[0]!.position.y).toBeCloseTo(0, 1);
    expect(validateModel(m.head)).toEqual([]);
  });
});

describe("Wave 6 (#1056) — trim_extend_runs and align_elements", () => {
  it("trim_extend_runs(mode: 'corner') trims and extends two perpendicular runs to meet at one elbow, and refuses parallel runs", () => {
    const m = new TestModel("trim-corner");
    // Seg A overshoots x=2000 (runs x=0..2800 at y=0); Seg B stops short at y=400 (runs y=400..2000 at x=2000).
    m.ok({
      type: "route_run",
      idPrefix: "a",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 0, y: 0 }, { x: 2800, y: 0 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "b",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 2000, y: 400 }, { x: 2000, y: 2000 }],
    });
    // Parallel run C at y=1000
    m.ok({
      type: "route_run",
      idPrefix: "c",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 0, y: 1000 }, { x: 1500, y: 1000 }],
    });

    expect(m.refused({ type: "trim_extend_runs", mode: "corner", primaryId: "a-s1", targetIds: ["c-s1"] })).toMatch(/parallel/i);

    m.ok({
      type: "trim_extend_runs",
      mode: "corner",
      primaryId: "a-s1",
      targetIds: ["b-s1"],
      keepSide: "start",
      idPrefix: "cor",
    });

    const segA = m.head.elements["a-s1"] as RunSegment;
    const segB = m.head.elements["b-s1"] as RunSegment;
    expect(segA.end.x).toBeCloseTo(2000, 1);
    expect(segA.end.y).toBeCloseTo(0, 1);
    expect(segB.start.x).toBeCloseTo(2000, 1);
    expect(segB.start.y).toBeCloseTo(0, 1);
    expect(m.fittings().filter((f) => f.fittingType === "elbow")).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("trim_extend_runs(mode: 'single' & 'multiple') trims/extends to wall and joins into a same-system trunk", () => {
    const m = new TestModel("trim-multi");
    m.ok({
      type: "create_element",
      elementId: "wall-east",
      kind: "wall",
      levelId: "lvl-1",
      placement: { kind: "line", start: { x: 4000, y: -1000 }, end: { x: 4000, y: 4000 } },
      size: { thicknessMm: 150, heightMm: 3000 },
    });
    m.ok({
      type: "route_run",
      idPrefix: "trunk",
      levelId: "lvl-1",
      domain: "duct",
      size: RECT12,
      system: SA,
      elevationMm: Z,
      points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "b1",
      levelId: "lvl-1",
      domain: "duct",
      size: RECT12,
      system: SA,
      elevationMm: Z,
      points: [{ x: 1500, y: 1800 }, { x: 1500, y: 500 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "b2",
      levelId: "lvl-1",
      domain: "duct",
      size: RECT12,
      system: SA,
      elevationMm: Z,
      points: [{ x: 2000, y: 1500 }, { x: 3200, y: 1500 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "b3",
      levelId: "lvl-1",
      domain: "duct",
      size: RECT12,
      system: SA,
      elevationMm: Z,
      points: [{ x: 2000, y: 2500 }, { x: 3000, y: 2500 }],
    });

    // Single mode: extend b1 into same-system trunk -> places a branch takeoff cleanly.
    m.ok({
      type: "trim_extend_runs",
      mode: "single",
      primaryId: "trunk-s1",
      targetIds: ["b1-s1"],
      idPrefix: "tap-b1",
    });
    const trunk = m.head.elements["trunk-s1"] as RunSegment;
    expect(trunk.branches.length).toBe(1);

    // Multiple mode: extend b2 and b3 to meet wall-east at x=4000.
    m.ok({
      type: "trim_extend_runs",
      mode: "multiple",
      primaryId: "wall-east",
      targetIds: ["b2-s1", "b3-s1"],
    });
    expect((m.head.elements["b2-s1"] as RunSegment).end.x).toBeCloseTo(4000, 1);
    expect((m.head.elements["b3-s1"] as RunSegment).end.x).toBeCloseTo(4000, 1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("align_elements aligns parallel runs (center + elevation) with connected fittings following, plus walls", () => {
    const m = new TestModel("align-test");
    m.ok({
      type: "route_run",
      idPrefix: "ref",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z + 300,
      points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }],
    });
    // L-shaped run: seg 1 parallel to ref at y=1600, z=Z; seg 2 turns north from x=3000.
    m.ok({
      type: "route_run",
      idPrefix: "mov",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 500, y: 1600 }, { x: 3000, y: 1600 }, { x: 3000, y: 3200 }],
    });
    m.ok({
      type: "create_element",
      elementId: "w-ref",
      kind: "wall",
      levelId: "lvl-1",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
      size: { thicknessMm: 150, heightMm: 3000 },
    });
    m.ok({
      type: "create_element",
      elementId: "w-mov",
      kind: "wall",
      levelId: "lvl-1",
      placement: { kind: "line", start: { x: 500, y: 350 }, end: { x: 2500, y: 350 } },
      size: { thicknessMm: 150, heightMm: 3000 },
    });

    // Centerline align parallel run segment (connected elbow & leg 2 follow via drag_run!).
    m.ok({ type: "align_elements", referenceId: "ref-s1", elementIds: ["mov-s1"], axis: "center" });
    expect((m.head.elements["mov-s1"] as RunSegment).start.y).toBeCloseTo(1000, 1);
    expect((m.head.elements["mov-s2"] as RunSegment).start.y).toBeCloseTo(1000, 1);

    // Elevation align run segment to ref-s1 (Z + 300).
    m.ok({ type: "align_elements", referenceId: "ref-s1", elementIds: ["mov-s1"], axis: "elevation" });
    expect((m.head.elements["mov-s1"] as RunSegment).start.z).toBeCloseTo(Z + 300, 1);

    // Centerline align parallel wall.
    m.ok({ type: "align_elements", referenceId: "w-ref", elementIds: ["w-mov"], axis: "center" });
    const wMov = m.head.elements["w-mov"];
    expect(wMov?.kind === "wall" && wMov.start.y).toBeCloseTo(0, 1);
    expect(validateModel(m.head)).toEqual([]);
  });
});

describe("align_elements between levels", () => {
  const UP = 3000;
  /** Level 2 is 3 m up. A 2" run and a box stand on each level at the same place in plan. */
  function twoLevels(): TestModel {
    const m = new TestModel("align-levels");
    m.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: UP });
    m.ok({
      type: "save_part_types",
      types: [{
        typeId: "pt-box",
        definition: {
          familyName: "Equipment", typeName: "Box", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], tagFields: [],
          source: { kind: "builtin", libraryVersion: "1" }, connectors: [],
          geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
        },
      }],
    });
    for (const [n, levelId] of [[1, "lvl-1"], [2, "lvl-2"]] as const) {
      m.ok({ type: "route_run", idPrefix: `r${n}`, levelId, domain: "pipe", size: PIPE2, system: { ...CW, id: `sys-cw-${n}` }, elevationMm: 500, points: [{ x: 4000, y: 1000 * n }, { x: 7000, y: 1000 * n }] });
      m.ok({ type: "place_part", partId: `box${n}`, typeId: "pt-box", levelId, position: { x: 1000, y: 5000 * n }, offsetMm: 200, mark: `B-${n}` });
    }
    return m;
  }
  const floor = (levelId: string) => (levelId === "lvl-2" ? UP : 0);
  /** Height above the project's zero. */
  function height(m: TestModel, id: string): number {
    const el = m.head.elements[id];
    if (el?.kind === "run_segment") return floor(el.levelId) + (el.start.z + el.end.z) / 2;
    if (el?.kind === "part") return floor(el.levelId) + el.offsetMm;
    throw new Error(`no height on ${id}`);
  }

  it.each(["r2-s1", "box2"])("%s aligned to the level it stands on goes to that level, not a storey above it", (id) => {
    const m = twoLevels();
    m.ok({ type: "align_elements", referenceId: "lvl-2", elementIds: [id], axis: "elevation" });
    expect(height(m, id)).toBeCloseTo(UP, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each([["r1-s1", "r2-s1"], ["r1-s1", "box2"], ["box1", "r2-s1"], ["box1", "box2"], ["r2-s1", "box1"]])(
    "with %s as the reference, %s on another level goes to the same true height", (referenceId, id) => {
      const m = twoLevels();
      const want = height(m, referenceId);
      m.ok({ type: "align_elements", referenceId, elementIds: [id], axis: "elevation" });
      expect(height(m, id)).toBeCloseTo(want, 3);
    });

  it.each([undefined, "center", "x", "y"] as const)("a level is refused for axis %s and nothing moves to the origin", (axis) => {
    const m = twoLevels();
    for (const id of ["r2-s1", "box2"]) {
      expect(m.refused({ type: "align_elements", referenceId: "lvl-2", elementIds: [id], ...(axis ? { axis } : {}) }))
        .toBe("Level 2 is a level, so it only sets a height. Align by elevation, or pick a run, wall, grid, column or part to line up with.");
    }
  });
});

describe("Wave 6 (#1056 & #1059) — openEndsNear, resolveSegmentFlowDirection, and Fine 2D host-wall break", () => {
  it("openEndsNear finds nearby open ends via the 4 m spatial grid, sorted by distance and filtered cleanly", () => {
    const m = new TestModel("open-ends-near");
    m.ok({
      type: "route_run",
      idPrefix: "r1",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2,
      system: CW,
      elevationMm: Z,
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1200 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "r2",
      levelId: "lvl-1",
      domain: "duct",
      size: RECT12,
      system: SA,
      elevationMm: Z,
      points: [{ x: 1100, y: 1250 }, { x: 2500, y: 1250 }],
    });

    // Near (1000, 1200): r1-s2:end is at distance 0, r2-s1:start is at ~111.8 mm; r1-s1:end / r1-s2:start are linked to elbow so excluded!
    const allNear = openEndsNear(m.head.elements, "lvl-1", { x: 1000, y: 1200 }, 300);
    expect(allNear.map((e) => `${e.elementId}:${e.port}`)).toEqual(["r1-s2:end", "r2-s1:start"]);
    expect(allNear[0]!.distanceMm).toBeCloseTo(0, 2);

    // Filter by domain
    const pipeOnly = openEndsNear(m.head.elements, "lvl-1", { x: 1000, y: 1200 }, 300, { domain: "pipe" });
    expect(pipeOnly.map((e) => `${e.elementId}:${e.port}`)).toEqual(["r1-s2:end"]);

    // Exclude element
    const excl = openEndsNear(m.head.elements, "lvl-1", { x: 1000, y: 1200 }, 300, { excludeElementIds: ["r1-s2"] });
    expect(excl.map((e) => `${e.elementId}:${e.port}`)).toEqual(["r2-s1:start"]);
  });

  it("resolveSegmentFlowDirection resolves sloped downhill and flat trunks via flowForestOf", () => {
    const m = new TestModel("flow-dir");
    // Sloped sanitary run pitched downhill toward start (-X, sign = -1) via `set_slope`.
    m.ok({
      type: "route_run",
      idPrefix: "sloped",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE3_PVC,
      system: SAN,
      elevationMm: 1000,
      slopeInPerFt: 0.25,
      points: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
      ],
    });
    m.ok({
      type: "set_slope",
      segmentId: "sloped-s1",
      inPerFt: 0.25,
      flow: "toward_start",
    });
    const slopedSeg = m.head.elements["sloped-s1"] as RunSegment;
    const slopedDir = resolveSegmentFlowDirection(m.head.elements, slopedSeg);
    expect(slopedDir.x).toBeLessThan(-0.99);
    expect(resolveSegmentFlowSign(m.head.elements, slopedSeg)).toBe(-1);

    // Flat segment connected at `end` to a sloped segment draining into `flat-s1:end`:
    // Step 3 (neighbor-slope fallback) infers flow moves away from `end` toward `start` (-X, sign = -1)!
    m.ok({
      type: "route_run",
      idPrefix: "flat",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE3_PVC,
      system: SAN,
      elevationMm: 900,
      slopeInPerFt: 0.25,
      points: [{ x: 0, y: 2000 }, { x: 4000, y: 2000 }],
    });
    m.ok({
      type: "route_run",
      idPrefix: "tail",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE3_PVC,
      system: SAN,
      from: { kind: "run_end", elementId: "flat-s1", port: "end" },
      points: [{ x: 5500, y: 2000 }],
    });
    m.ok({
      type: "set_slope",
      segmentId: "tail-s1",
      inPerFt: 0.25,
      flow: "toward_start",
    });
    const origFlat = m.head.elements["flat-s1"] as RunSegment;
    // Level `flat-s1` in a synthetic snapshot (both ends at z = origFlat.end.z) while `tail-s1` slopes downhill into `flat-s1:end`.
    const flatSnap: RunSegment = {
      ...origFlat,
      start: { ...origFlat.start, z: origFlat.end.z },
    };
    const elementsWithFlat = { ...m.head.elements, [flatSnap.id]: flatSnap };
    expect(resolveSegmentFlowDirection(elementsWithFlat, flatSnap).x).toBeLessThan(-0.99);
    expect(resolveSegmentFlowSign(elementsWithFlat, flatSnap)).toBe(-1);
  });

  it("Fine (double-line) 2D drawRunSegment breaks host trunk outer walls across hosted tee/wye body spans", () => {
    const m = new TestModel("fine-wall-break");
    m.ok({
      type: "route_run",
      idPrefix: "main",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE3_PVC,
      system: SAN,
      elevationMm: 1000,
      slopeInPerFt: 0.25,
      points: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
      ],
    });
    m.ok({
      type: "route_run",
      idPrefix: "br",
      levelId: "lvl-1",
      domain: "pipe",
      size: PIPE2_PVC,
      system: SAN,
      from: { kind: "run_branch", segmentId: "main-s1" },
      points: [{ x: 2000, y: 0 }, { x: 2000, y: 1200 }],
    });

    const main = m.head.elements["main-s1"] as RunSegment;
    const bf = m.head.elements[main.branches[0]!] as RunFitting;
    const sys = m.head.elements[main.systemId];
    const rf = resolveFitting(sys?.kind === "mep_system" ? sys : null, bf);
    expect(rf).not.toBeNull();
    const half = rf?.family.pipe ? hostedHalfLength(m.head.elements, bf, rf) : 0;

    const segLines: Array<{ a: Vec2; b: Vec2 }> = [];
    drawRunSegment(m.head, main, (a, b) => segLines.push({ a, b }), null, 48, { detail: "fine" });

    // Every horizontal wall line along main-s1 (y != 0) must be split around x=2000 when the fitting has a pipe body span.
    const horizontalWalls = segLines.filter((l) => Math.abs(l.a.y - l.b.y) < 1e-3 && Math.abs(l.a.x - l.b.x) > 50);
    if (half > 1) {
      // Two sides (top + bottom wall) x 2 pieces (before and after fitting) = 4 wall segments, none crossing x=2000!
      expect(horizontalWalls.length).toBeGreaterThanOrEqual(4);
      for (const l of horizontalWalls) {
        const minX = Math.min(l.a.x, l.b.x);
        const maxX = Math.max(l.a.x, l.b.x);
        expect(minX < 2000 && maxX > 2000).toBe(false);
      }
      // Also verify pipeFittingBody builds cleanly for the hosted fitting.
      const body = pipeFittingBody(m.head.elements, bf, rf!);
      expect(body.tubes.length).toBeGreaterThanOrEqual(2);
    }
  });
});
