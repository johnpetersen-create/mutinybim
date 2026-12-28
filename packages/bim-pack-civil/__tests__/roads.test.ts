/**
 * @jest-environment node
 *
 * Roads along a stationed centreline. The expected figures are worked by hand in each test, not taken from the code.
 */
import { playCopy, asElementId, buildViewScene, closedTriangleMeshVolumeM3, DEFAULT_SETTINGS, kindRowOf, measureRuleFor, renderCalcBlock, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks, runPackLint, WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { CIVIL_ROAD_REPORT_READ, filletedPath, ROAD_QUANTITIES_SHEET, ROAD_QUANTITIES_SHEET_ID, roadReport, roadStrips, type RoadReport } from "../src";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

function refusal(m: ModelState, step: object): string {
  try {
    commit(m, step);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}

const M = 1000;
const LEVEL = { type: "create_level", levelId: "lvl", name: "Site", elevationMm: 10 * M };
/** 100 m east, then 100 m north, with a 30 m curve: 70 m + 30 x pi/2 m + 70 m. */
const CORNER = { type: "civil.create_alignment", id: "cl", name: "Mill Lane", levelId: "lvl", points: [{ x: 0, y: 0 }, { x: 100 * M, y: 0, radiusMm: 30 * M }, { x: 100 * M, y: 100 * M }], profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: 200 * M, elevationMm: 4 * M }] };
const LANE = { use: "lane", widthMm: 3500, fallPct: 2, depthMm: 200, materialId: "civil.asphalt_paving" };
const CURB = { use: "curb", widthMm: 150, stepMm: 150, depthMm: 450, materialId: "civil.concrete_sidewalk" };
const WALK = { use: "sidewalk", widthMm: 1500, fallPct: -2, depthMm: 100, materialId: "civil.concrete_sidewalk" };
const ROAD = { type: "civil.layout_road", roadId: "mill", name: "Mill Lane", alignmentId: "cl", left: [LANE, CURB, WALK], right: [LANE] };

function model(id: string, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } };
  for (const step of steps) m = commit(m, step);
  return m;
}
function report(m: ModelState, stationsMm?: number[]): RoadReport {
  const out = withModelStatePacks(m, () => roadReport(m, { roadId: "mill", ...(stationsMm ? { stationsMm } : {}) }));
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const bodyOf = (m: ModelState, id: string) => withModelStatePacks(m, () => {
  const el = m.elements[asElementId(id)];
  const shape = el && kindRowOf(el.kind)?.solid?.(el, { elements: m.elements, floorMm: 0 } as never);
  return shape?.form === "mesh" ? shape : null;
});
const kinds = (r: RoadReport) => r.problems.map((p) => p.problem);

describe("roads along a centreline", () => {
  const curved = model("road-curved", LEVEL, CORNER, ROAD);

  it("keeps each strip mesh in a guest copy without project names", () => {
    const guest = playCopy(curved).model;
    const strips = roadStrips(guest.elements);
    expect(strips).toHaveLength(4);
    for (const strip of strips) {
      expect(strip.name).toBe("Strip");
      expect(strip.roadName).toBe("Road");
      expect(bodyOf(guest, strip.id)).not.toBeNull();
      expect(bodyOf(guest, strip.id)).toEqual(bodyOf(curved, strip.id));
    }
  });

  it.each(["alignmentId", "use", "side", "widthMm"])("rejects guest text planted in %s", (field) => {
    const key = asElementId(roadStrips(curved.elements)[0]!.id);
    const original = curved.elements[key]!;
    const planted = { ...original, [field]: "ZQMARK private" };
    const guest = playCopy({ ...curved, elements: { ...curved.elements, [key]: planted } }).model;
    expect(guest.elements[key]).toBeUndefined();
    expect(roadStrips(guest.elements)).toHaveLength(3);
    expect(JSON.stringify(guest)).not.toContain("ZQMARK");
  });

  it("measures lengths and areas through a curve", () => {
    const r = report(curved);
    expect(r.lengthM).toBeCloseTo(140 + 15 * Math.PI, 6);
    const by = (side: string, use: string) => r.strips.find((s) => s.side === side && s.use === use);
    // The left lane runs inside the curve: its middle is 1.75 m nearer the centre, so its arc has a 28.25 m radius.
    expect(by("left", "lane")?.lengthM).toBeCloseTo(140 + (28.25 * Math.PI) / 2, 6);
    expect(by("left", "lane")?.areaM2).toBeCloseTo(3.5 * (140 + (28.25 * Math.PI) / 2), 6);
    expect(by("right", "lane")?.areaM2).toBeCloseTo(3.5 * (140 + (31.75 * Math.PI) / 2), 6);
    expect(by("left", "curb")?.lengthM).toBeCloseTo(140 + ((30 - 3.575) * Math.PI) / 2, 6);
    expect(by("right", "lane")?.volumeM3).toBeCloseTo(0.2 * 3.5 * (140 + (31.75 * Math.PI) / 2), 6);
    expect(r.problems).toEqual([]);
  });

  it("gives the height of each edge at a station", () => {
    const at = report(curved, [50 * M]).sections[0];
    // 10 m level + 2% of 50 m = 11 m on the centreline. 2% of 3.5 m is 70 mm down; the curb steps 150 mm up from there.
    expect(at?.points.map((p) => [p.offsetMm, Math.round(p.elevationMm * 1000) / 1000])).toEqual([[5150, 11110], [3650, 11080], [3650, 11080], [3500, 11080], [3500, 10930], [0, 11000], [0, 11000], [-3500, 10930]]);
    expect(at?.points[0]).toMatchObject({ x: 50 * M, y: 5150 });
  });

  it("draws a closed body the size of its quantity, with neighbours sharing an edge", () => {
    for (const s of roadStrips(curved.elements)) {
      const body = bodyOf(curved, s.id);
      const volume = body ? closedTriangleMeshVolumeM3(body.positionsMm, body.indices) : undefined;
      const stated = report(curved).strips.find((q) => q.elementId === s.id)?.volumeM3 ?? 0;
      expect(Math.abs((volume ?? 0) / stated - 1)).toBeLessThan(0.001);
      expect(volume).toBeGreaterThan(0);
    }
    const lane = bodyOf(curved, "mill-l1"), curb = bodyOf(curved, "mill-l2");
    const corners = (b: typeof lane) => new Set(Array.from({ length: (b?.positionsMm.length ?? 0) / 3 }, (_, i) => `${b?.positionsMm[i * 3]?.toFixed(3)},${b?.positionsMm[i * 3 + 1]?.toFixed(3)}`));
    const shared = [...corners(lane)].filter((c) => corners(curb).has(c));
    expect(shared.length).toBe(corners(lane).size / 2);
  });

  it("measures the same amounts for schedules and takeoff", () => {
    const el = curved.elements[asElementId("mill-r1")];
    if (!el) throw new Error("no strip");
    const measured = withModelStatePacks(curved, () => measureRuleFor(curved.elements, el)?.measure(el, curved.elements));
    expect(measured?.["qto.area"]).toBeCloseTo(3.5 * (140 + (31.75 * Math.PI) / 2), 6);
  });

  it("follows the centreline when it moves, and says why when it can't", () => {
    const longer = { type: "delete_elements", ids: ["cl"], policy: "disconnect" };
    expect(() => commit(curved, longer)).not.toThrow();
    const gone = commit(curved, longer);
    expect(kinds(report(gone))).toContain("not_drawn");
    expect(() => report(gone, [0])).toThrow(/undrawn/);
    expect(bodyOf(gone, "mill-l1")).toBeNull();
    const again = commit(gone, { ...CORNER, points: [{ x: 0, y: 0 }, { x: 50 * M, y: 0 }] });
    expect(report(again).strips[0]?.lengthM).toBeCloseTo(50, 6);
    expect(report(again).problems).toEqual([]);
  });

  it("reports a missing centreline as a model check", () => {
    const run = (m: ModelState) => runPackLint(m, CIVIL_SET).filter(f => f.rule === "civil.road_not_drawn");
    expect(run(curved)).toEqual([]);
    const found = run(commit(curved, { type: "delete_elements", ids: ["cl"], policy: "disconnect" }));
    expect(found).toHaveLength(4);
    expect(found[0]?.message).toContain("isn't in the model");
  });

  it("refuses a road that would fold, turn with no curve, or run past its centreline", () => {
    const base = model("road-refused", LEVEL, CORNER);
    expect(refusal(base, { ...ROAD, left: [{ use: "verge", widthMm: 31 * M }] })).toContain("too tight");
    expect(() => commit(base, { ...ROAD, left: [{ use: "verge", widthMm: 29.9 * M }] })).not.toThrow();
    expect(refusal(base, { ...ROAD, toStationMm: 500 * M })).toContain("past the end");
    expect(refusal(base, { ...ROAD, left: [{ use: "lane", widthMm: 3500, materialId: "nope" }] })).toContain("no material nope");
    const sharp = model("road-sharp", LEVEL, { ...CORNER, points: [{ x: 0, y: 0 }, { x: 100 * M, y: 0 }, { x: 100 * M, y: 100 * M }] });
    expect(refusal(sharp, ROAD)).toContain("turns 90.0 degrees");
  });

  it("takes a small bend with no curve, and counts its corner once", () => {
    // A 4 degree bend: the strip is cut back on the inside by offset x tan(2 deg) on each side of the joint.
    const a = (4 * Math.PI) / 180;
    const m = model("road-bend", LEVEL, { ...CORNER, points: [{ x: 0, y: 0 }, { x: 50 * M, y: 0 }, { x: 50 * M + 50 * M * Math.cos(a), y: 50 * M * Math.sin(a) }] }, ROAD);
    expect(report(m).strips.find((s) => s.use === "lane" && s.side === "left")?.areaM2).toBeCloseTo(3.5 * (100 - 2 * 1.75 * Math.tan(a / 2)), 4);
  });

  it("refuses a road that runs over itself", () => {
    const loop = [{ x: 0, y: 0 }, { x: 100 * M, y: 0, radiusMm: 10 * M }, { x: 100 * M, y: 60 * M, radiusMm: 10 * M }, { x: 50 * M, y: 60 * M, radiusMm: 10 * M }, { x: 50 * M, y: -40 * M }];
    const m = model("road-loop", LEVEL, { ...CORNER, points: loop, profile: undefined });
    expect(refusal(m, ROAD)).toContain("runs over itself");
    expect(() => commit(m, { ...ROAD, toStationMm: 200 * M })).not.toThrow();
  });

  it("detects overlapping ends even when the two runs have parallel sides", () => {
    const corner = (x: number, y: number) => ({ x: x * M, y: y * M, radiusMm: 10 * M });
    const route = (x: number, y: number) => ({
      ...CORNER, profile: undefined,
      points: [{ x: 0, y: 0 }, corner(60, 0), corner(60, 60), corner(-60, 60), corner(-60, y), { x: x * M, y: y * M }],
    });
    const lanes = { ...ROAD, left: [LANE], right: [LANE] };
    // The first and last runs point east. The final metre covers 6 m² of the first run.
    const overlap = model("road-ends", LEVEL, route(1, 1));
    expect(refusal(overlap, lanes)).toContain("runs over itself");
    expect(refusal(model("road-coincident", LEVEL, route(1, 0)), lanes)).toContain("runs over itself");
    expect(() => model("road-touching", LEVEL, route(0, 1), lanes)).not.toThrow();
    // A rotated shared edge may clip to a microscopic sliver after station interpolation.
    // The 6 m of shared width still makes a 1 mm longitudinal overlap a real 6,000 mm².
    const rotate = (distanceMm: number) => {
      const line = route(distanceMm / M, 1);
      const angle = Math.PI / 9;
      const c = Math.cos(angle), s = Math.sin(angle);
      return { ...line, points: line.points.map(({ x, y, ...rest }) => ({
        ...rest, x: x * c - y * s, y: x * s + y * c,
      })) };
    };
    expect(() => model("road-rotated-touch", LEVEL, rotate(0), lanes)).not.toThrow();
    expect(refusal(model("road-rotated-overlap", LEVEL, rotate(1)), lanes)).toContain("runs over itself");
    const clear = model("road-clear", LEVEL, route(-1, 1), lanes);
    expect(kinds(report(clear))).not.toContain("runs_over_itself");
    // A saved road can become invalid when its alignment changes.
    const alignment = overlap.elements[asElementId("cl")];
    if (!alignment) throw new Error("Missing return alignment.");
    const edited = { ...clear, elements: { ...clear.elements, [alignment.id]: alignment } };
    expect(kinds(report(edited))).toContain("runs_over_itself");
  });

  it("changes a road's strips in place, keeping ids, and only when asked", () => {
    expect(refusal(curved, ROAD)).toContain("replace: true");
    const next = commit(curved, { ...ROAD, replace: true, left: [{ ...LANE, widthMm: 3000 }], right: [LANE, CURB] });
    expect(roadStrips(next.elements).map((s) => [s.id, s.widthMm])).toEqual([["mill-l1", 3000], ["mill-r1", 3500], ["mill-r2", 150]]);
  });

  it("lists what isn't stated instead of filling it in", () => {
    const m = model("road-bare", LEVEL, { ...CORNER, profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: 100 * M, elevationMm: 2 * M }] }, { ...ROAD, left: [{ use: "lane", widthMm: 3500 }] });
    const r = report(m);
    expect(kinds(r)).toEqual(["profile_short", "no_material", "no_depth"]);
    expect(r.strips[0]).toMatchObject({ materialName: null, volumeM3: null });
  });

  it("finds a gap between strips that were changed one at a time", () => {
    const el = curved.elements[asElementId("mill-l2")];
    if (!el) throw new Error("no strip");
    const m = { ...curved, elements: { ...curved.elements, [el.id]: Object.assign({}, el, { innerMm: 3600 }) } } as ModelState;
    expect(kinds(report(m))).toEqual(["gap", "overlap"]);
  });

  it("keeps quantities but refuses a section across strips with different limits", () => {
    const el = curved.elements[asElementId("mill-r1")];
    if (!el) throw new Error("no strip");
    const m = { ...curved, elements: { ...curved.elements, [el.id]: Object.assign({}, el, { toStationMm: 25 * M }) } } as ModelState;
    expect(kinds(report(m))).toContain("uneven_ends");
    expect(() => report(m, [50 * M])).toThrow(/stations/);
    expect(() => report(curved, [NaN])).toThrow(/finite/);
  });

  it("prints a live table that watches for strips laid later", () => {
    const text = withModelStatePacks(curved, () => renderCalcBlock(curved, { template: ROAD_QUANTITIES_SHEET_ID, options: { station: 50 * M } }, asElementId("cl")));
    expect(JSON.stringify(text)).toContain("Section at STA 0+050.000 m");
    const watches = ROAD_QUANTITIES_SHEET.additionalReads?.(curved, { subjectId: asElementId("cl") } as never);
    const strip = curved.elements[asElementId("mill-r1")];
    expect(strip && typeof watches === "function" && watches(strip)).toBe(true);
    const refused = withModelStatePacks(curved, () => ROAD_QUANTITIES_SHEET.build(curved, { subjectId: asElementId("cl"), options: { road: "other" } } as never));
    expect(refused).toEqual({ refused: "Name the road: mill." });
  });

  it("takes a new material the usual way, and keeps ids when the centreline moves", () => {
    const painted = commit(curved, { type: "set_element_values", elementIds: ["mill-l1"], values: { "material.id": "civil.concrete_sidewalk" } });
    expect(report(painted).strips.find((s) => s.elementId === "mill-l1")?.materialId).toBe("civil.concrete_sidewalk");
    expect(bodyOf(painted, "mill-l1")?.materialId).toBe("civil.concrete_sidewalk");
    const moved = commit(curved, { type: "move_elements", ids: ["cl"], delta: { x: 5 * M, y: 0 } });
    expect(report(moved, [50 * M]).sections[0]?.points[0]?.x).toBe(55 * M);
    expect(report(moved).strips.map((s) => s.areaM2?.toFixed(6))).toEqual(report(curved).strips.map((s) => s.areaM2?.toFixed(6)));
  });

  it("is cut in a section, and leaves it when the centreline moves away", () => {
    const drawn = (m: ModelState) => withModelStatePacks(m, () => buildViewScene(m, "sec").scene.primitives.length);
    const section = commit(curved, { type: "create_view", viewId: "sec", name: "Section", viewType: "section", crop: { min: { x: 0, y: 9 * M }, max: { x: 20 * M, y: 13 * M } }, props: { scale: 100, section: { start: { x: 50 * M, y: 10 * M }, end: { x: 50 * M, y: -10 * M }, direction: 1, depthMm: 500 } } });
    const empty = commit(section, { type: "delete_elements", ids: ["cl"], policy: "disconnect" });
    expect(drawn(section)).toBeGreaterThan(drawn(empty) + 3);
    // The strips' own records don't change here, only the centreline's.
    const moved = commit(section, { type: "move_elements", ids: ["cl"], delta: { x: 0, y: 200 * M } });
    expect(drawn(moved)).toBe(drawn(empty));
  });

  it("refuses a report from part of the model", () => {
    const scope = { complete: false, holdsAll: (kind: string) => kind !== "component" } as never;
    expect(withModelStatePacks(curved, () => CIVIL_ROAD_REPORT_READ.run(curved, { roadId: "mill" }, scope))).toMatchObject({ refused: expect.stringContaining("every component") });
    expect(withModelStatePacks(curved, () => CIVIL_ROAD_REPORT_READ.run(curved, { roadId: "mill" }, WHOLE_MODEL_READ_SCOPE))).toMatchObject({ name: "Mill Lane" });
  });
});

describe("a centreline from corner points", () => {
  it("puts tangent curves at the corners and refuses ones that don't fit", () => {
    const path = filletedPath([{ x: 0, y: 0 }, { x: 100, y: 0, radiusMm: 30 }, { x: 100, y: 100 }]);
    if ("refused" in path) throw new Error(path.refused);
    expect(path.segments.map((s) => [s.kind, Math.round(s.to.x), Math.round(s.to.y)])).toEqual([["line", 70, 0], ["arc", 100, 30], ["line", 100, 100]]);
    expect(filletedPath([{ x: 0, y: 0 }, { x: 100, y: 0, radiusMm: 130 }, { x: 100, y: 100 }])).toEqual({ refused: "The curve at point 2 doesn't fit between its neighbours. Use a smaller radius." });
    expect(filletedPath([{ x: 0, y: 0, radiusMm: 5 }, { x: 100, y: 0 }])).toMatchObject({ refused: expect.stringContaining("first and last") });
  });
});
