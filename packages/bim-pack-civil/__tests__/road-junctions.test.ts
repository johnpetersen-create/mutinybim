/**
 * @jest-environment node
 *
 * A side road ending on a through road. The expected figures are worked by hand in each test, not taken from the code.
 */
import { asElementId, buildViewScene, closedTriangleMeshVolumeM3, DEFAULT_SETTINGS, kindRowOf, measureRuleFor, playCopy, renderCalcBlock, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, runPackLint, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { CIVIL_ROAD_REPORT_READ, CIVIL_ROAD_GROUND_READ, gradeRoad, ROAD_GROUND_SHEET, roadGroundSheetSpec, roadJunctionSheetSpec, CIVIL_JUNCTION_REPORT_READ, CIVIL_ROAD_NETWORK_READ, JUNCTION_BROKEN_RULE, junctionPartAreaOf, roadGroundReport, roadJunctionReport, roadNetwork, roadReport, roadStrips, ROAD_JUNCTION_SHEET, ROAD_JUNCTION_SHEET_ID, solveJunction, type RoadJunctionReport } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const M = 1000;
const LEVEL = { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 10 * M };
/** 100 m east, rising 2 m. */
const MAIN = { type: "civil.create_alignment", id: "main", name: "Main Street", levelId: "lvl", points: [{ x: 0, y: 0 }, { x: 100 * M, y: 0 }], profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: 100 * M, elevationMm: 2 * M }] };
/** 40 m north to the middle of Main Street, level at 1 m. */
const SIDE = { type: "civil.create_alignment", id: "side", name: "Side Lane", levelId: "lvl", points: [{ x: 50 * M, y: -40 * M }, { x: 50 * M, y: 0 }], profile: [{ stationMm: 0, elevationMm: 1 * M }, { stationMm: 40 * M, elevationMm: 1 * M }] };
const LANE = { use: "lane", widthMm: 3500, fallPct: 2, depthMm: 200, materialId: "civil.asphalt_paving" };
const SIDE_LANE = { ...LANE, widthMm: 3000 };
const CURB = { use: "curb", widthMm: 150, stepMm: 150, depthMm: 450, materialId: "civil.concrete_sidewalk" };
const WALK = { use: "sidewalk", widthMm: 1850, fallPct: -2, depthMm: 100, materialId: "civil.concrete_sidewalk" };
const both = (roadId: string, name: string, alignmentId: string, strips: readonly object[]) => ({ type: "civil.layout_road", roadId, name, alignmentId, left: strips, right: strips });
const ROADS = [LEVEL, MAIN, SIDE, both("m", "Main Street", "main", [LANE, CURB, WALK]), both("s", "Side Lane", "side", [SIDE_LANE, CURB, WALK])];
const TEE = { type: "civil.layout_junction", junctionId: "j", name: "Main at Side", throughRoadId: "m", sideRoadId: "s", leftRadiusMm: 6 * M, rightRadiusMm: 6 * M };

function model(id: string, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const step of steps) m = commit(m, step);
  return m;
}
function refusal(m: ModelState, step: object): string {
  try {
    commit(m, step);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}
function report(m: ModelState): RoadJunctionReport {
  const out = withModelStatePacks(m, () => roadJunctionReport(m, "j"));
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const network = (m: ModelState) => withModelStatePacks(m, () => roadNetwork(m));
function strips(m: ModelState, roadId: string) {
  const out = withModelStatePacks(m, () => roadReport(m, { roadId }));
  if ("refused" in out) throw new Error(out.refused);
  return new Map(out.strips.map((s) => [String(s.elementId), s]));
}
const bodyOf = (m: ModelState, id: string) => withModelStatePacks(m, () => {
  const el = m.elements[asElementId(id)];
  const shape = el && kindRowOf(el.kind)?.solid?.(el, { elements: m.elements, floorMm: 0 } as never);
  return shape?.form === "mesh" ? shape : null;
});
const PARTS = ["m-l1", "m-l2", "m-l3", "m-r1", "m-r2", "m-r3", "s-l1", "s-l2", "s-l3", "s-r1", "s-r2", "s-r3", "j", "j-l1", "j-l2", "j-r1", "j-r2"];

describe("a side road ending on a through road", () => {
  const roads = model("tee-roads", ...ROADS);
  const tee = commit(roads, TEE);

  it("works out where the lanes stop and the corners turn", () => {
    const r = report(tee);
    // The lane edges are 3.5 m from Main's centreline and 3 m from Side's. A 6 m radius on a square corner reaches 6 m along each.
    expect(r).toMatchObject({ at: { x: 50 * M, y: 0 }, sideEnd: "end", angleDeg: 90 });
    expect(r.throughStationMm).toBeCloseTo(50 * M, 6);
    expect(r.mouthStationMm).toBeCloseTo((40 - 3.5 - 6) * M, 6);
    expect(r.corners.map((c) => [c.corner, Math.round(c.throughStationMm), Math.round(c.sideStationMm)])).toEqual([["left", 41 * M, 30_500], ["right", 59 * M, 30_500]]);
    // Main's lane edge at station 50 m is 10 + 1 - 0.07 m; Side's centreline at its mouth is 11 m, 6 m further back: 0.07 / 6 = 1.1667% up.
    expect(r.mouthGradePct).toBeCloseTo(7 / 6, 6);
    expect(r.problems).toEqual([]);
  });

  it("measures the mouth and the corners", () => {
    const part = new Map(report(tee).parts.map((p) => [String(p.elementId), p]));
    // 6 m wide by 6 m deep, plus at each corner the square less a quarter circle: 2 x (36 - 9 pi).
    const mouth = 36 + 2 * (36 - 9 * Math.PI);
    expect(part.get("j")?.areaM2).toBeCloseTo(mouth, 6);
    expect(part.get("j")).toMatchObject({ depthMm: 200, materialId: "civil.asphalt_paving" });
    expect(part.get("j")?.volumeM3).toBeCloseTo(mouth * 0.2, 6);
    // A quarter ring from 6 m to 5.85 m, and one from 5.85 m to 4 m.
    expect(part.get("j-l1")?.areaM2).toBeCloseTo((Math.PI / 4) * (6 ** 2 - 5.85 ** 2), 6);
    expect(part.get("j-r2")?.areaM2).toBeCloseTo((Math.PI / 4) * (5.85 ** 2 - 4 ** 2), 6);
  });

  it("leaves out of each road what the junction takes", () => {
    const before = strips(roads, "m"), main = strips(tee, "m"), side = strips(tee, "s");
    // Main's lanes and far side run on. Its near curb opens from 41 m to 59 m.
    for (const id of ["m-l1", "m-l2", "m-l3", "m-r1"]) expect(main.get(id)?.areaM2).toBe(before.get(id)?.areaM2);
    expect(main.get("m-r2")?.lengthM).toBeCloseTo(100 - 18, 6);
    expect(main.get("m-r3")?.areaM2).toBeCloseTo(1.85 * 82, 6);
    for (const s of side.values()) expect(s.lengthM).toBeCloseTo(30.5, 6);
    expect([...main.values()].flatMap((s) => s.name)).toHaveLength(6);
  });

  it("covers the ground once: no gap and no overlap", () => {
    // The whole paved shape: Main 100 x 11, Side from 5.5 m to 40 m by 10 m, and two fillets of 4 m radius at the back of the sidewalk.
    const whole = 100 * 11 + 34.5 * 10 + 2 * (16 - 4 * Math.PI);
    const area = (id: string) => withModelStatePacks(tee, () => { const el = tee.elements[asElementId(id)]; return (el && measureRuleFor(tee.elements, el)?.measure(el, tee.elements)["qto.area"]) ?? NaN; });
    expect(PARTS.reduce((sum, id) => sum + area(id), 0)).toBeCloseTo(whole, 5);
    // Points spread over the junction, off every edge: each is in exactly one drawn body, or in none outside the paving.
    const flat = PARTS.map((id) => bodyOf(tee, id)).map((b) => {
      const out: [Vec2, Vec2, Vec2][] = [];
      for (let i = 0; b && i < b.indices.length; i += 3) {
        const [p, q, r] = [0, 1, 2].map((k) => { const v = (b.indices[i + k] ?? 0) * 3; return { x: b.positionsMm[v] ?? 0, y: b.positionsMm[v + 1] ?? 0 }; }) as [Vec2, Vec2, Vec2];
        // Faces that look up.
        if ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x) > 1) out.push([p, q, r]);
      }
      return out;
    });
    const within = (p: Vec2, [a, b, c]: [Vec2, Vec2, Vec2]) => [[a, b], [b, c], [c, a]].every(([s, t]) => s && t && (t.x - s.x) * (p.y - s.y) - (t.y - s.y) * (p.x - s.x) >= 0);
    for (let x = 38_137; x < 62_000; x += 611) {
      for (let y = -14_123; y < 5_400; y += 607) {
        const found = flat.filter((tris) => tris.some((t) => within({ x, y }, t))).length;
        const dx = Math.abs(x - 50 * M), inside = y > -5500 || dx < 5000 || (dx < 9000 && y > -9500 && Math.hypot(dx - 9000, y + 9500) > 4000 + 10);
        const nearArc = Math.abs(Math.hypot(dx - 9000, y + 9500) - 4000) < 20;
        if (!nearArc) expect([x, y, found]).toEqual([x, y, inside ? 1 : 0]);
      }
    }
  });

  it("draws closed bodies the size of their quantities that meet at one height", () => {
    for (const p of report(tee).parts) {
      const body = bodyOf(tee, p.elementId);
      const volume = body ? closedTriangleMeshVolumeM3(body.positionsMm, body.indices) ?? 0 : 0;
      // The arcs are drawn by chords no more than 5 degrees long, which is worth 0.13% at most.
      expect(Math.abs(volume / (p.volumeM3 ?? 0) - 1)).toBeLessThan(0.0013);
    }
    const corners = (id: string) => { const b = bodyOf(tee, id); return new Set(Array.from({ length: (b?.positionsMm.length ?? 0) / 3 }, (_, i) => [0, 1, 2].map((k) => (b?.positionsMm[i * 3 + k] ?? 0).toFixed(1)).join())); };
    const shared = (a: string, b: string) => [...corners(a)].filter((c) => corners(b).has(c)).length;
    // Two corners of the top, and of the bottom, where a corner strip meets each road's strip.
    for (const [corner, road] of [["j-l1", "m-r2"], ["j-l1", "s-l2"], ["j-r2", "m-r3"], ["j-r2", "s-r3"]] as const) expect(shared(corner, road)).toBe(4);
    expect(shared("j", "s-l1")).toBe(4);
  });

  it("works the same from either end of the side road, on either side of the through road, and on a skew", () => {
    const reversed = model("tee-reversed", ...ROADS.map((s) => (s === SIDE ? { ...SIDE, points: [...SIDE.points].reverse() } : s)), TEE);
    expect(report(reversed)).toMatchObject({ sideEnd: "start" });
    expect(report(reversed).mouthStationMm).toBeCloseTo(9500, 6);
    expect(report(reversed).parts.map((p) => p.areaM2?.toFixed(6))).toEqual(report(tee).parts.map((p) => p.areaM2?.toFixed(6)));
    const north = model("tee-north", ...ROADS.map((s) => (s === SIDE ? { ...SIDE, points: [{ x: 50 * M, y: 40 * M }, { x: 50 * M, y: 0 }] } : s)), TEE);
    expect(strips(north, "m").get("m-l2")?.lengthM).toBeCloseTo(82, 6);
    expect(strips(north, "m").get("m-r2")?.lengthM).toBeCloseTo(100, 6);
    // 60 degrees between the roads: one corner turns 60 degrees and the other 120.
    const a = (60 * Math.PI) / 180;
    const skew = model("tee-skew", ...ROADS.map((s) => (s === SIDE ? { ...SIDE, points: [{ x: 50 * M - 40 * M * Math.cos(a), y: -40 * M * Math.sin(a) }, { x: 50 * M, y: 0 }] } : s)), TEE);
    const r = report(skew);
    expect(r.angleDeg).toBeCloseTo(60, 6);
    const curb = (id: string) => r.parts.find((p) => p.elementId === id)?.areaM2 ?? 0;
    // Curb area = 0.15 m x its middle radius x the turn. Looking from Side to Main, the left corner is the sharp one.
    expect(curb("j-l1")).toBeCloseTo(0.15 * 5.925 * ((120 * Math.PI) / 180), 6);
    expect(curb("j-r1")).toBeCloseTo(0.15 * 5.925 * ((60 * Math.PI) / 180), 6);
    // Each corner's lane edge covers R² (cot(half angle) - (pi - angle) / 2) outside its arc. The rest of the mouth is found by adding up the whole.
    const lanes = 100 * 7 + 6 * (40 - 3.5 / Math.sin(a)) + 36 * (1 / Math.tan(a / 2) - (Math.PI - a) / 2) + 36 * (1 / Math.tan((Math.PI - a) / 2) - a / 2);
    const paved = [...strips(skew, "m").values(), ...strips(skew, "s").values()].filter((s) => s.use === "lane").reduce((sum, s) => sum + (s.areaM2 ?? 0), 0) + (r.parts[0]?.areaM2 ?? 0);
    // Side's end is cut square, 40 m along its centreline, so nothing is lost at its far end.
    expect(paved).toBeCloseTo(lanes, 5);
  });

  it("follows its roads, and says when they no longer fit", () => {
    const moved = commit(tee, { type: "move_elements", ids: ["side"], delta: { x: 10 * M, y: 0 } });
    expect(report(moved).throughStationMm).toBeCloseTo(60 * M, 6);
    expect(report(moved).parts[0]?.areaM2).toBeCloseTo(report(tee).parts[0]?.areaM2 ?? 0, 6);
    expect(runPackLint(moved, CIVIL_SET).filter((f) => f.rule === JUNCTION_BROKEN_RULE)).toEqual([]);
    const apart = commit(tee, { type: "move_elements", ids: ["side"], delta: { x: 0, y: -10 * M } });
    expect(report(apart).problems[0]).toContain("Side Lane stops 6 500 mm short of the lanes of Main Street");
    expect(bodyOf(apart, "j")).toBeNull();
    // With nothing to join, both roads are whole again.
    expect(strips(apart, "m").get("m-r2")?.lengthM).toBeCloseTo(100, 6);
    expect(runPackLint(apart, CIVIL_SET).filter((f) => f.rule === JUNCTION_BROKEN_RULE).map((f) => f.elementIds)).toEqual([["j"]]);
    const wider = commit(commit(tee, { ...both("m", "Main Street", "main", [LANE, CURB, { ...WALK, widthMm: 2000 }]), replace: true }), { ...both("s", "Side Lane", "side", [SIDE_LANE, CURB, { ...WALK, widthMm: 2000 }]), replace: true });
    expect(report(wider).problems[0]).toContain("Lay it out again");
    expect(runPackLint(wider, CIVIL_SET).filter((f) => f.rule === JUNCTION_BROKEN_RULE)).toHaveLength(1);
    expect(report(commit(wider, { ...TEE, replace: true })).problems).toEqual([]);
    const gone = commit(tee, { type: "delete_elements", ids: ["j"], policy: "disconnect" });
    expect(strips(gone, "m").get("m-r2")?.lengthM).toBeCloseTo(100, 6);
  });

  it("refuses what it can't draw, in words", () => {
    const other = (id: string, side: object, ...rest: object[]) => model(id, ...ROADS.map((s) => (s === SIDE ? { ...SIDE, ...side } : s)), ...rest);
    expect(refusal(roads, { ...TEE, leftRadiusMm: 2000 })).toContain("no room for the 2 000 mm of curb and sidewalk");
    expect(refusal(roads, { ...TEE, leftRadiusMm: 45 * M })).toContain("off the straight end of Side Lane");
    expect(refusal(other("tee-near-end", { points: [{ x: 6 * M, y: -40 * M }, { x: 6 * M, y: 0 }] }), TEE)).toContain("off the straight stretch of Main Street");
    expect(refusal(roads, { ...TEE, sideEnd: "start" })).toContain("past the centreline of Main Street");
    expect(refusal(other("tee-past", { points: [{ x: 50 * M, y: -40 * M }, { x: 50 * M, y: 5 * M }] }), { ...TEE, sideEnd: "end" })).toContain("5 000 mm past the centreline of Main Street");
    expect(refusal(other("tee-flat", { points: [{ x: 10 * M, y: -5 * M }, { x: 50 * M, y: 0 }] }), TEE)).toContain("Under 15 degrees");
    expect(refusal(other("tee-bend", { points: [{ x: 0, y: -40 * M }, { x: 50 * M, y: -40 * M, radiusMm: 40 * M }, { x: 50 * M, y: 0 }] }), TEE)).toMatch(/ends on a curve/);
    const plain = commit(roads, { ...both("s", "Side Lane", "side", [SIDE_LANE]), replace: true });
    expect(refusal(plain, TEE)).toContain("don't match at the left corner (Main Street has curb 150 mm wide against nothing on Side Lane)");
    expect(refusal(tee, TEE)).toContain("replace: true");
    expect(refusal(roads, { ...TEE, sideRoadId: "m" })).toContain("can't end on itself");
    expect(refusal(tee, { ...TEE, junctionId: "k" })).toContain("already takes");
  });

  it("makes a crossroads from two side roads that face each other", () => {
    const facing = commit(commit(tee, { ...SIDE, id: "north", name: "North Lane", points: [{ x: 50 * M, y: 0 }, { x: 50 * M, y: 40 * M }] }), both("n", "North Lane", "north", [SIDE_LANE, CURB, WALK]));
    expect(network(facing).unjoined.map((u) => u.roadIds)).toEqual([["m", "n"]]);
    const cross = commit(facing, { ...TEE, junctionId: "k", name: "Main at North", sideRoadId: "n" });
    expect(network(cross).unjoined).toEqual([]);
    expect(strips(cross, "m").get("m-l2")?.lengthM).toBeCloseTo(82, 6);
  });

  it("reads the roads as nodes and the stretches between them", () => {
    const net = network(tee);
    expect(net.nodes.map((n) => [n.nodeId, n.kind])).toEqual([["j", "junction"], ["m/start", "end"], ["m/end", "end"], ["s/start", "end"]]);
    expect(net.edges.map((e) => [e.edgeId, Math.round(e.lengthM * 1000) / 1000])).toEqual([["m/m/start>j", 50], ["m/j>m/end", 50], ["s/s/start>j", 40]]);
    expect(net.unjoined).toEqual([]);
    expect(network(roads).unjoined).toMatchObject([{ roadIds: ["m", "s"], message: "Main Street and Side Lane touch or cross in plan with no junction." }]);
  });

  it("keeps its shape in a guest copy without project names", () => {
    const guest = playCopy(tee).model;
    for (const id of PARTS) expect(bodyOf(guest, id)?.positionsMm).toEqual(bodyOf(tee, id)?.positionsMm);
    const sent = JSON.stringify(PARTS.map((id) => guest.elements[asElementId(id)]));
    for (const own of ["Main", "Side", '"m"', '"s"']) expect(sent).not.toContain(own);
  });

  it.each([["j", "sideEnd"], ["j-l1", "corner"], ["j-l1", "use"], ["j-l1", "junctionId"]])("keeps text planted in %s's %s out of a guest copy", (id, field) => {
    const el = tee.elements[asElementId(id)];
    if (!el) throw new Error("no element");
    const guest = playCopy({ ...tee, elements: { ...tee.elements, [el.id]: Object.assign({}, el, { [field]: "ZQMARK private" }) } } as ModelState).model;
    expect(guest.elements[el.id]).toBeUndefined();
    expect(JSON.stringify(guest)).not.toContain("ZQMARK");
  });

  it("prints a live table and watches for roads laid later", () => {
    const text = JSON.stringify(withModelStatePacks(tee, () => renderCalcBlock(tee, { template: ROAD_JUNCTION_SHEET_ID }, asElementId("j"))));
    for (const say of ["Mouth paving", "STA 0+050.000 m", "1.2% up into the side road", "90.0°"]) expect(text).toContain(say);
    const strip = tee.elements[asElementId("m-r1")], watches = ROAD_JUNCTION_SHEET.additionalReads?.(tee, { subjectId: asElementId("j") } as never);
    expect(strip && typeof watches === "function" && watches(strip)).toBe(true);
  });

  it("draws in plan, and opens the curb there", () => {
    const drawn = (id: string) => withModelStatePacks(tee, () => { const el = tee.elements[asElementId(id)]; return el ? kindRowOf(el.kind)?.planGraphics?.(el, { elements: tee.elements, lookingUp: false } as never) : null; });
    for (const id of ["j", "j-l1", "j-r2", "m-r1"]) expect(drawn(id)).toHaveLength(1);
    expect(drawn("m-r2")).toHaveLength(2);
    const view = (m: ModelState) => commit(m, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 30 * M, y: -20 * M }, max: { x: 70 * M, y: 10 * M } }, props: { level: "Site", scale: 200, discipline: "civil" } });
    const lines = (m: ModelState) => withModelStatePacks(m, () => buildViewScene(m, "plan").scene.primitives.length);
    expect(lines(view(tee))).toBeGreaterThan(lines(view(roads)));
  });

  it("draws a centreline in a plan cropped away from its start", () => {
    // Main Street starts at x = 0 and runs through this window. Only the crop differs between the two views of an empty road.
    const line = model("tee-line", LEVEL, MAIN);
    const drawn = (y: number) => { const v = commit(line, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: 45 * M, y: y - 5 * M }, max: { x: 55 * M, y: y + 5 * M } }, props: { level: "Site", scale: 100, discipline: "civil" } }); return withModelStatePacks(v, () => buildViewScene(v, "plan").scene.primitives.length); };
    expect(drawn(0)).toBeGreaterThan(drawn(500 * M));
  });

  it("refuses a report from part of the model", () => {
    const scope = { complete: false, holdsAll: (kind: string) => kind !== "component" } as never;
    expect(withModelStatePacks(tee, () => CIVIL_JUNCTION_REPORT_READ.run(tee, { junctionId: "j" }, scope))).toMatchObject({ refused: expect.stringContaining("every component") });
    expect(withModelStatePacks(tee, () => CIVIL_ROAD_NETWORK_READ.run(tee, {}, scope))).toMatchObject({ refused: expect.stringContaining("every component") });
    expect(withModelStatePacks(tee, () => CIVIL_JUNCTION_REPORT_READ.run(tee, { junctionId: "nope" }, WHOLE_MODEL_READ_SCOPE))).toMatchObject({ refused: expect.stringContaining("no junction nope") });
  });

  it("leaves a deleted junction out of reports and flags its orphaned corners", () => {
    const j = tee.elements.j;
    if (!j) throw Error("Missing junction fixture");
    const deleted = { ...tee, elements: { ...tee.elements, j: { ...j, deleted: true as const } } };
    expect(withModelStatePacks(deleted, () => roadJunctionReport(deleted, "j"))).toMatchObject({ refused: expect.stringContaining("no junction") });
    expect(network(deleted).nodes.some(n => n.nodeId === "j")).toBe(false);
    expect(withModelStatePacks(deleted, () => runPackLint(deleted, CIVIL_SET)).filter(f => f.rule === JUNCTION_BROKEN_RULE)).toHaveLength(4);
  });

  it("does not reopen strips at the end of a road inside a junction mouth", () => {
    const r = withModelStatePacks(tee, () => roadReport(tee, { roadId: "s", stationsMm: [30.5 * M, 37 * M, 40 * M] }));
    if ("refused" in r) throw Error(r.refused);
    expect(r.sections.map(row => row.points.length)).toEqual([12, 0, 0]);
  });

  it("refuses two mouths sharing the same kerbless through lane", () => {
    const bare = model("tee-no-edge", LEVEL, MAIN, SIDE, both("m", "Main", "main", [LANE]), both("s", "Side", "side", [SIDE_LANE]), TEE,
      { ...SIDE, id: "other", name: "Next", points: [{ x: 60 * M, y: -40 * M }, { x: 60 * M, y: 0 }] },
      both("other", "Next", "other", [SIDE_LANE]));
    // The two lane centres are 10 m apart, but each mouth opens 9 m either way.
    expect(refusal(bare, { ...TEE, junctionId: "next", sideRoadId: "other" })).toContain("already takes");
  });

  it.each([false, true])("withdraws both overlapping mouths after an alignment edit and restores them after repair (curbs: %s)", (curbs) => {
    const edge = curbs ? [CURB, WALK] : [];
    const next = { ...TEE, junctionId: "next", name: "Next opening", sideRoadId: "other" };
    const legal = model("tee-shift-" + String(curbs), LEVEL, MAIN, SIDE,
      both("m", "Main", "main", [LANE, ...edge]), both("s", "Side", "side", [SIDE_LANE, ...edge]), TEE,
      { ...SIDE, id: "other", name: "Next", points: [{ x: 70 * M, y: -40 * M }, { x: 70 * M, y: 0 }] },
      both("other", "Next", "other", [SIDE_LANE, ...edge]), next);
    const shift = (m: ModelState, metres: number) => commit(m, { type: "move_elements", ids: ["other"], delta: { x: metres * M, y: 0 } });
    const lint = (m: ModelState) => runPackLint(m, CIVIL_SET).filter(f => f.rule === JUNCTION_BROKEN_RULE);
    expect(lint(legal)).toEqual([]);
    const sheet = withModelStatePacks(legal, () => roadJunctionSheetSpec(legal, { subjectId: asElementId("j") }));
    if ("refused" in sheet) throw Error(sheet.refused);
    expect(sheet.reads).toEqual(expect.arrayContaining(["next", "other", "other-l1"]));
    // The two 18 m openings [41,59] and [61,79] become [41,59] and [51,69].
    const clash = shift(legal, -10);
    expect(lint(clash).flatMap(f => f.elementIds).sort()).toEqual(["j", "next"]);
    expect(network(clash).notRead.map(row => row.id).sort()).toEqual(["j", "next"]);
    expect(network(clash).nodes.filter(row => row.kind === "junction")).toEqual([]);
    for (const id of ["j", "next"]) {
      const r = withModelStatePacks(clash, () => roadJunctionReport(clash, id));
      if ("refused" in r) throw Error(r.refused);
      expect(r.problems[0]).toContain("overlap");
      expect(r.mouthStationMm).toBeNull();
      expect(r.parts).toHaveLength(curbs ? 5 : 1);
      for (const part of r.parts) {
        expect(part).toMatchObject({ areaM2: null, volumeM3: null });
        expect(bodyOf(clash, part.elementId)).toBeNull();
      }
    }
    // No trim remains for a junction which is not drawn.
    expect(strips(clash, "s").get("s-l1")?.areaM2).toBeCloseTo(120, 6);
    if (curbs) expect(strips(clash, "m").get("m-r2")?.lengthM).toBeCloseTo(100, 6);
    expect(refusal(clash, { ...next, replace: true })).toContain("already takes");
    // Openings may meet at station 59 m without overlapping.
    const repaired = shift(clash, 8);
    expect(lint(repaired)).toEqual([]);
    expect(report(repaired).parts[0]?.areaM2).toBeCloseTo(36 + 2 * (36 - 9 * Math.PI), 6);
    expect(strips(repaired, "s").get("s-l1")?.areaM2).toBeCloseTo(91.5, 6);
    expect(report(legal).problems).toEqual([]);
  });

  it("stays quick with many junctions", () => {
    const many: object[] = [LEVEL, { ...MAIN, points: [{ x: 0, y: 0 }, { x: 3000 * M, y: 0 }], profile: undefined }, both("m", "Main Street", "main", [LANE, CURB, WALK])];
    for (let i = 0; i < 60; i++) many.push({ ...SIDE, id: `side${i}`, points: [{ x: (25 + i * 50) * M, y: -40 * M }, { x: (25 + i * 50) * M, y: 0 }], profile: undefined }, both(`s${i}`, `Side ${i}`, `side${i}`, [SIDE_LANE, CURB, WALK]), { ...TEE, junctionId: `j${i}`, name: `Junction ${i}`, sideRoadId: `s${i}` });
    const m = model("tee-many", ...many);
    const started = performance.now();
    const total = withModelStatePacks(m, () => Object.values(m.elements).reduce((sum, el) => sum + (junctionPartAreaOf(m.elements, el) ?? 0), 0));
    expect(network(m).edges).toHaveLength(121);
    expect(strips(m, "m").get("m-r2")?.lengthM).toBeCloseTo(3000 - 60 * 18, 4);
    expect(total).toBeGreaterThan(0);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("solves without storing anything", () => {
    expect(solveJunction(roads.elements, { throughRoadId: "m", sideRoadId: "s", sideEnd: "end", leftRadiusMm: 6000, rightRadiusMm: 6000 }, "metric")).toMatchObject({ throughSide: "right" });
    expect(roadStrips(roads.elements)).toHaveLength(12);
  });
});

describe("cut and fill along a road that ends at a junction", () => {
  const corner = (x: number, y: number) => ({ xMm: x * M, yMm: y * M, elevationMm: 0 });
  const EG = { type: "civil.build_grading_surface", id: "eg", name: "Existing ground", role: "existing", linearUnit: "m", levelId: "lvl", featureLineIds: [], spotPoints: [corner(-400, -400), corner(400, -400), corner(400, 400), corner(-400, 400)] };
  const before = model("tee-ground", ...ROADS, EG);
  const after = commit(before, TEE);
  const along = (m: ModelState) => {
    const out = withModelStatePacks(m, () => roadGroundReport(m, { roadId: "s", groundId: "eg" }));
    if ("refused" in out) throw new Error(out.refused);
    return out;
  };

  it("stops where the side road's lanes do, so the through road's ground isn't counted twice", () => {
    expect(along(before).stations.at(-1)?.stationMm).toBeCloseTo(40 * M, 0);
    // 40 m of side road, less Main Street's 3.5 m lane and the 6 m curb return.
    const joined = along(after);
    expect(joined.stations.at(-1)?.stationMm).toBeCloseTo(30.5 * M, 0);
    expect(joined.fillM3).toBeLessThan(along(before).fillM3 ?? 0);
    expect(joined.notChecked.join(" ")).toContain("mouth and corners");
  });

  it("won't count a full length from a script slice that omits junctions", () => {
    const scope = { ...WHOLE_MODEL_READ_SCOPE, complete: false, holdsAll: (kind: string) => kind !== "civil.road_junction" };
    const ask = { roadId: "s", groundId: "eg" };
    withModelStatePacks(after, () => {
      expect(CIVIL_ROAD_REPORT_READ.run(after, { roadId: "s" }, scope)).toMatchObject({ refused: expect.stringContaining("civil.road_junction") });
      expect(CIVIL_ROAD_GROUND_READ.run(after, ask, scope)).toMatchObject({ refused: expect.stringContaining("civil.road_junction") });
      expect(CIVIL_ROAD_GROUND_READ.run(after, ask, WHOLE_MODEL_READ_SCOPE)).toMatchObject({ roadId: "s" });
    });
  });

  it("updates full-scope lane area and grading together after replacing the junction", () => {
    const widened = commit(after, { ...TEE, leftRadiusMm: 8 * M, rightRadiusMm: 8 * M, replace: true });
    // 40 m minus a 3.5 m through lane and each 6 m or 8 m return.
    for (const [state, lengthM, areaM2] of [[before, 40, 120], [after, 30.5, 91.5], [widened, 28.5, 85.5]] as const) {
      withModelStatePacks(state, () => {
        const road = CIVIL_ROAD_REPORT_READ.run(state, { roadId: "s" }, WHOLE_MODEL_READ_SCOPE);
        const grade = CIVIL_ROAD_GROUND_READ.run(state, { roadId: "s", groundId: "eg" }, WHOLE_MODEL_READ_SCOPE);
        if ("refused" in road) throw Error(road.refused);
        if ("refused" in grade) throw Error(grade.refused);
        const lanes = road.strips.filter(strip => strip.use === "lane");
        expect(lanes).toHaveLength(2);
        for (const lane of lanes) {
          expect(lane.lengthM).toBeCloseTo(lengthM, 7);
          expect(lane.areaM2).toBeCloseTo(areaM2, 7);
        }
        expect(grade.stations.at(-1)?.stationMm).toBeCloseTo(lengthM * M, 5);
      });
    }
  });

  it("tracks both roads for grading and refreshes the cut and fill block when a junction arrives", () => {
    const request = { subjectId: asElementId("side"), options: { ground: "eg" } };
    withModelStatePacks(after, () => {
      const grade = gradeRoad(after, { roadId: "s", groundId: "eg" });
      const sheet = roadGroundSheetSpec(after, request);
      for (const result of [grade, sheet]) {
        if ("refused" in result) throw Error(result.refused);
        expect(result.reads).toEqual(expect.arrayContaining(["main", "m-r1", "j", "side", "s-l1", "eg"]));
      }
      const j = after.elements.j;
      if (!j) throw Error("Missing junction fixture");
      expect(ROAD_GROUND_SHEET.additionalReads?.(before, request)?.(j)).toBe(true);
    });
  });

  it("marks a surface graded before the junction as out of date", () => {
    const graded = commit(before, { type: "civil.grade_road", surfaceId: "fg", name: "Side Lane subgrade", roadId: "s", groundId: "eg", slopes: { cutRun: 2, fillRun: 3, maxDistanceMm: 100 * M } });
    expect(along(graded).surfaces).toMatchObject([{ surfaceId: "fg", fits: true }]);
    expect(along(commit(graded, TEE)).surfaces).toMatchObject([{ surfaceId: "fg", fits: false }]);
  });
});
