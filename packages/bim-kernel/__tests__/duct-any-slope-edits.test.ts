/**
 * @jest-environment node
 *
 * Editing beside a duct at any slope. No edit gives a duct a slope nobody drew: a corner join is refused when a duct
 * would tilt to reach it, and a 45° sideways offset, whose piece between the bends takes a slope of its own, asks that
 * every connected app takes it. What else can be done to such a duct keeps its slope.
 */
import { FIRST_PARTY_ADDONS } from "../../bim-first-party/src";
import { DEFAULT_SETTINGS, ROUTING_ANY_SLOPE_FEATURE, planCommit, segmentRings, segmentWidthAxis, validateModel, withUpgradePolicy, type Changeset, type Command, type ModelState, type PartTypeDefinition, type RunSegment, type RunSize } from "../src";
import { PackSet, withPackSet } from "../src/packs";

const PACKS = PackSet.create(FIRST_PARTY_ADDONS);
const RAD = Math.PI / 180;
const RECT: RunSize = { shape: "rect", width: 500, height: 400 };
const ROUND: RunSize = { shape: "round", diameter: 400 };
const OVAL: RunSize = { shape: "oval", width: 500, height: 300 };
const SMALL: RunSize = { shape: "round", diameter: 150 };
const EVERY = () => true;
const OLDER = (feature: string | null) => feature !== ROUTING_ANY_SLOPE_FEATURE;
type P = readonly [x: number, y: number, z: number];

let n = 0;
class Model {
  head: ModelState = { modelId: "edits", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  readonly log: Changeset[] = [];
  constructor() {
    this.ok({ type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 6000 });
  }
  /** The words it was refused with, or null when it was made. A refused edit changes nothing. */
  try(command: Command, reads: (feature: string | null) => boolean = EVERY): string | null {
    const request = { idempotencyKey: `edit-${++n}`, baseRevision: this.head.revision, actor: { id: "eng", name: "Eng", kind: "human" as const }, command };
    const d = withPackSet(PACKS, () => withUpgradePolicy(reads, () => planCommit(this.head, [], request, () => "2026-12-30T00:00:00.000Z", this.log)));
    if (!d.ok) return d.error.message;
    this.head = d.model;
    this.log.push(d.changeset);
    expect(validateModel(this.head)).toEqual([]);
    return null;
  }
  ok(command: Command) {
    expect(this.try(command)).toBeNull();
  }
  duct(idPrefix: string, size: RunSize, points: readonly P[]) {
    this.ok({
      type: "route_run", idPrefix, levelId: "L", domain: "duct", size, elevationMm: points[0]![2], riseStyle: "vertices",
      system: { id: "sa", kind: "supply_air", name: "Supply" }, points: points.map(([x, y, elevationMm]) => ({ x, y, elevationMm })),
    });
  }
  run(id: string): RunSegment {
    const el = this.head.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`no run ${id}`);
    return el;
  }
  /** Each run's slope, degrees off level. */
  slopes(): Record<string, number> {
    return Object.fromEntries(Object.values(this.head.elements).flatMap((el) => el.kind === "run_segment"
      ? [[el.id, Math.round((Math.atan2(Math.abs(el.end.z - el.start.z), Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y)) / RAD) * 100) / 100]]
      : []));
  }
}
/** `mm` along a line climbing east at `slope` from `from`. */
const up = (slope: number, mm: number, from: P = [0, 0, 3000]): P => [from[0] + mm * Math.cos(slope * RAD), from[1], from[2] + mm * Math.sin(slope * RAD)];

describe("a 45° sideways offset of a sloping duct", () => {
  const offset = (style: "45" | "90"): Command => ({ type: "offset_run", idPrefix: "o", segmentId: "d-s1", atMm: 900, offset: { x: 0, y: 500, z: 0 }, style });
  it("is refused while a connected app can't take the slope between its bends, and made once every app can", () => {
    const m = new Model();
    m.duct("d", RECT, [[0, 0, 3000], up(30, 4000)]);
    expect(m.try(offset("45"), OLDER)).toMatch(/^The piece between the two bends would slope at 20\.7°, and the model server or a connected app can't take a run at that slope yet\. Update it, or offset .+ with 90° bends$/);
    expect(m.try(offset("45"))).toBeNull();
    expect(Object.values(m.slopes()).sort()).toEqual([20.7, 30, 30]);
  });
  it("is made for every app where the piece is at a slope they all take, and with 90° bends", () => {
    for (const [slope, style, between] of [[45, "45", 30], [0, "45", 0], [30, "90", 0]] as const) {
      const m = new Model();
      m.duct("d", RECT, [[0, 0, 3000], up(slope, 4000)]);
      expect(m.try(offset(style), OLDER)).toBeNull();
      expect(Object.values(m.slopes()).sort((a, b) => a - b)).toEqual([between, slope, slope]);
    }
  });
});

describe("a corner join", () => {
  const auto: Command = { type: "auto_connect_runs", idPrefix: "j", a: { elementId: "d-s1", port: "end" }, b: { elementId: "w-s1", port: "start" } };
  const trim: Command = { type: "trim_extend_runs", mode: "corner", primaryId: "d-s1", targetIds: ["w-s1"], idPrefix: "j" };

  it.each([20, 30, 45])("never tilts a duct at %d° to reach a level one, and says why", (slope) => {
    const m = new Model();
    const end = up(slope, 4000);
    m.duct("d", RECT, [[0, 0, 3000], end]);
    m.duct("w", RECT, [[end[0] + 1800, 1500, end[2]], [end[0] + 1800, 4000, end[2]]]);
    const before = m.head;
    expect(m.try(auto)).toMatch(/^No square route joins those two ends .+: Meeting there would tilt the .+: the corner is off the line it slopes along\. Continue it along its slope first, or end the other one on that line$/);
    expect(m.head).toBe(before);
  });

  it("joins a sloping duct to a level one that meets it on its own line, and neither tilts", () => {
    const m = new Model();
    const end = up(20, 4000);
    m.duct("d", ROUND, [[0, 0, 3000], end]);
    m.duct("w", ROUND, [[end[0], 1500, end[2]], [end[0], 4000, end[2]]]);
    m.ok(auto);
    expect(m.slopes()).toEqual({ "d-s1": 20, "w-s1": 0 });
    expect(m.run("d-s1").links.end?.elementId).toBe(m.run("w-s1").links.start?.elementId);
  });

  // 0.008 mm is rounding: the level check takes each duct with half of it.
  it.each([[0, true], [0.001, true], [0.008, true], [0.4, false], [0.9, false]])("of two level ducts %d mm apart in height: made %s", (apart, made) => {
    for (const command of [auto, trim]) {
      const m = new Model();
      m.duct("d", RECT, [[0, 0, 3000], [4000, 0, 3000]]);
      m.duct("w", RECT, [[5800, 1500, 3000 + apart], [5800, 4000, 3000 + apart]]);
      const said = m.try(command);
      if (made) expect(said).toBeNull();
      else expect(said).toMatch(/Meeting there would tilt the .+, which is level: the two ends aren't at one height\. Set both to one height first$/);
      expect(m.run("d-s1").links.end !== undefined).toBe(made);
      for (const id of ["d-s1", "w-s1"]) expect(Math.abs(m.run(id).end.z - m.run(id).start.z)).toBeLessThan(0.01);
    }
  });
});

describe("a push that runs almost along a duct", () => {
  // Under the join tolerance (0.5 mm), such a push isn't split into its two parts, and it is within a hair of parallel.
  it.each<[string, readonly P[], string, "start" | "end" | undefined, { x: number; y: number; z: number }]>([
    ["a level duct's end, 0.49 mm up", [[0, 0, 3000], [5000, 0, 3000]], "d-s1", "end", { x: 3000, y: 0, z: 0.49 }],
    ["a level duct's start, 0.49 mm up", [[0, 0, 3000], [5000, 0, 3000]], "d-s1", "start", { x: -3000, y: 0, z: 0.49 }],
    ["an upright duct's end, 0.4 mm aside", [[0, 0, 1000], [0, 0, 3000]], "d-s1", "end", { x: 0.4, y: 0, z: 500 }],
    ["a duct's end at 20°, 0.3 mm up", [[0, 0, 3000], up(20, 4000)], "d-s1", "end", { x: 939.693, y: 0, z: 342.32 }],
    ["the next leg, 0.4 mm up", [[0, 0, 3000], [5000, 0, 3000], [5000, 4000, 3000]], "d-s2", undefined, { x: 500, y: 0, z: 0.4 }],
  ])("never tilts it: %s", (_, points, elementId, grip, delta) => {
    const m = new Model();
    m.duct("d", RECT, points);
    const ends = () => ["d-s1", "d-s2"].flatMap((id) => (m.head.elements[id] ? [m.run(id)] : [])).map((r) => {
      const v = { x: r.end.x - r.start.x, y: r.end.y - r.start.y, z: r.end.z - r.start.z };
      const l = Math.hypot(v.x, v.y, v.z);
      return [v.x / l, v.y / l, v.z / l];
    });
    const before = ends();
    const said = m.try({ type: "drag_run", elementId, ...(grip ? { grip } : {}), delta });
    if (said !== null) expect(said).toMatch(/would tilt it\. Move it exactly along itself, or square to itself$/);
    expect(ends()).toEqual(before.map((v) => v.map((x) => expect.closeTo(x, 6))));
  });
});

describe("joining a sloping duct any other way", () => {
  it("joins two that lie in one line", () => {
    const m = new Model();
    m.duct("d", OVAL, [[0, 0, 3000], up(20, 3000)]);
    m.duct("e", OVAL, [up(20, 3000), up(20, 6000)]);
    m.ok({ type: "connect_runs", a: { elementId: "d-s1", port: "end" }, b: { elementId: "e-s1", port: "start" } });
    expect(m.slopes()).toEqual({ "d-s1": 20, "e-s1": 20 });
  });

  it.each(["stretch_to_side", "connect_into"] as const)("%s takes neither its end onto a level duct, nor a level end onto it", (type) => {
    const onto = (end: string, trunk: string): Command => type === "stretch_to_side"
      ? { type, idPrefix: "j", from: { elementId: end, port: "end" }, onto: trunk }
      : { type, idPrefix: "j", from: [{ elementId: end, port: "end" }], into: trunk };
    const m = new Model();
    m.duct("t", RECT, [[6000, -3000, 5000], [6000, 3000, 5000]]);
    m.duct("d", SMALL, [up(20, -4000, [6000, 0, 5000]), up(20, -1000, [6000, 0, 5000])]);
    const mid = up(20, -2500, [6000, 0, 5000]);
    m.duct("b", SMALL, [[mid[0], 4000, mid[2]], [mid[0], 1000, mid[2]]]);
    const before = m.head;
    expect(m.try(onto("d-s1", "t-s1"))).toMatch(/has to leave the end of .+ straight out of it$/);
    expect(m.try(onto("b-s1", "d-s1"))).toMatch(/runs up and down; drag the end onto a level or sloped run$|climbs at an angle; join a level, sloped or upright run$/);
    expect(m.head).toBe(before);
  });
});

describe("a joined duct with a piece at 20°", () => {
  const BOX: PartTypeDefinition = {
    familyName: "Box", typeName: "Test", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    geometry: [{ kind: "box", center: [0, 0, 150], size: [600, 600, 300] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    connectors: [{ id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", position: [0, 0, 300], direction: [0, 0, 1], shape: "round", diameter: 200 }],
  };
  const NECK: RunSize = { shape: "round", diameter: 200 };
  /** Up from a box, 3 m at 20°, then level. */
  function onBox(): Model {
    const m = new Model();
    m.ok({ type: "place_part", partId: "box", typeId: "test:box@1", partType: BOX, levelId: "L", position: { x: 0, y: 0 }, offsetMm: 2000, mark: "B-1" });
    const top = up(20, 3000, [0, 0, 3800]);
    m.duct("d", NECK, [[0, 0, 2300], [0, 0, 3800], top, [top[0] + 2000, 0, top[2]]]);
    m.ok({ type: "connect_runs", a: { elementId: "d-s1", port: "start" }, b: { elementId: "box", port: "neck" } });
    return m;
  }
  const SLOPES = { "d-s1": 90, "d-s2": 20, "d-s3": 0 };

  it.each<[string, Command]>([
    ["moving the part along it", { type: "move_elements", ids: ["box"], delta: { x: 200, y: 0 } }],
    ["moving the part across it", { type: "move_elements", ids: ["box"], delta: { x: 0, y: 150 } }],
    ["moving the part askew", { type: "move_elements", ids: ["box"], delta: { x: 90, y: 60 } }],
    ["moving the part to another level", { type: "set_part_level", ids: ["box"], levelId: "L2", keep: "elevation" }],
  ])("keeps its slopes when %s, and undo gives back what was there", (_, command) => {
    const m = onBox();
    const before = m.head.elements;
    m.ok(command);
    expect(m.head.elements).not.toEqual(before);
    expect(m.slopes()).toEqual(SLOPES);
    m.ok({ type: "undo", revision: m.log.at(-1)!.revision });
    for (const id of ["d-s1", "d-s2", "d-s3"]) expect(m.run(id)).toMatchObject({ start: (before[id] as RunSegment).start, end: (before[id] as RunSegment).end });
  });

  it("keeps its slopes when the sloping piece is dragged sideways", () => {
    const m = onBox();
    m.ok({ type: "disconnect_run", elementId: "d-s1", port: "start" });
    m.ok({ type: "drag_run", elementId: "d-s2", delta: { x: 0, y: 150, z: 0 } });
    expect(m.run("d-s2").start.y).toBe(150);
    expect(m.slopes()).toEqual(SLOPES);
  });

  it("is copied to another level at the same slopes, whole or the sloping piece alone", () => {
    for (const ids of [["d-s1", "d-s2", "d-s3", ...Object.keys(onBox().head.elements).filter((id) => id.startsWith("d-f"))], ["d-s2"]]) {
      const m = onBox();
      m.ok({ type: "copy_to_levels", ids, targets: [{ levelId: "L2", idMap: Object.fromEntries(ids.map((id) => [id, `${id}-up`])) }] });
      expect(m.slopes()["d-s2-up"]).toBe(20);
      expect(m.slopes()).toMatchObject(SLOPES);
    }
  });
});

describe("ending a duct on the takeoff it was cut back to", () => {
  /** A trunk with a branch off its middle, set `off` from the trunk's centreline, as a file may bring it in. */
  function offBranch(trunk: "level" | "upright", size: RunSize, off: number): Model {
    const m = new Model();
    const system = { id: "sa", kind: "supply_air", name: "Supply" } as const;
    m.duct("a", RECT, trunk === "level" ? [[0, 0, 3000], [6000, 0, 3000]] : [[0, 0, 0], [0, 0, 6000]]);
    const at = trunk === "level" ? [{ x: 3000, y: 0 }, { x: 3000, y: 2500 }] : [{ x: 0, y: 0 }, { x: 2500, y: 0 }];
    m.ok({ type: "route_run", idPrefix: "b", levelId: "L", domain: "duct", size, elevationMm: 3000, system, from: { kind: "run_branch", segmentId: "a-s1" }, points: at });
    const b = m.run("b-s1");
    m.head = { ...m.head, elements: { ...m.head.elements, "b-s1": { ...b, start: { ...b.start, z: b.start.z + off }, end: { ...b.end, z: b.end.z + off } } } };
    expect(validateModel(m.head)).toEqual([]);
    return m;
  }
  const cut = (m: Model, closeWith?: "elbow" | "cap"): Command => ({
    type: "trim_extend_runs", mode: "axis", primaryId: "a-s1", end: "end", idPrefix: "t", ...(closeWith ? { closeWith } : {}),
    toFittingId: Object.values(m.head.elements).find((el) => el.kind === "run_fitting" && el.host)!.id,
  });
  const CASES = (["level", "upright"] as const).flatMap((trunk) => [RECT, { shape: "rect", width: 400, height: 300 } as RunSize].flatMap((size) => [0.02, 0.3, -0.3].map((off) => [trunk, size, off] as const)));

  it.each(CASES)("makes no elbow where a level branch of a %s trunk (%j) would have to tilt %d mm to meet it", (trunk, size, off) => {
    const m = offBranch(trunk, size, off);
    const before = m.head;
    // Beside an upright trunk the branch meets it at its own height, so nothing tilts.
    if (trunk === "level") {
      expect(m.try(cut(m, "elbow"))).toMatch(/can't become an elbow: its branch leaves a little off the run's centreline, and meeting it there would tilt the branch\. Trim with closeWith: "cap"/);
      expect(m.head).toBe(before);
    } else m.try(cut(m, "elbow"));
    expect(m.slopes()["b-s1"]).toBe(0);
    expect(Math.abs(m.run("b-s1").end.z - m.run("b-s1").start.z)).toBeLessThan(0.01);
  });

  it("caps the trunk past the branch instead when asked nothing else, and still makes the elbow on a branch that meets it", () => {
    const m = offBranch("level", RECT, 0.3);
    m.ok(cut(m));
    expect(m.run("b-s1").end.z).toBe(m.run("b-s1").start.z);
    expect(Object.values(m.head.elements).filter((el) => el.kind === "run_fitting").map((el) => el.kind === "run_fitting" && el.fittingType).sort()).toContain("cap");
    const straight = offBranch("level", RECT, 0);
    straight.ok(cut(straight, "elbow"));
    expect(Object.values(straight.head.elements).some((el) => el.kind === "run_fitting" && el.fittingType === "elbow")).toBe(true);
  });
});

describe("a riser a few thousandths of a millimetre out of plumb", () => {
  const command = (grip: boolean): Command => ({ type: "drag_run", elementId: grip ? "r-s1" : "r-s2", ...(grip ? { grip: "end" as const } : {}), delta: { x: 0, y: 0, z: 1500 } });
  it.each([[0.005, 600, false], [0.005, 600, true], [0.009, 400, false], [0.009, 400, true]])("%d mm out over %d mm goes straight up with what it joins, its held end where it was", (x, height, grip) => {
    const m = new Model();
    m.duct("r", SMALL, [[x, 0, 0], [0, 0, height], [3000, 0, height]]);
    m.ok(command(grip));
    expect(m.run("r-s1")).toMatchObject({ start: { x, y: 0, z: 0 }, end: { x: 0, y: 0, z: height + 1500 } });
    expect(m.run("r-s2").start.z).toBe(m.run("r-s2").end.z);
  });

  it("isn't tilted: pushed a little aside at the top as well, both its ends move", () => {
    const m = new Model();
    m.duct("r", SMALL, [[0.005, 0, 0], [0, 0, 600]]);
    m.ok({ type: "drag_run", elementId: "r-s1", grip: "end", delta: { x: 0.5, y: 0, z: 1500 } });
    const { start, end } = m.run("r-s1");
    expect(Math.abs(end.x - start.x)).toBeLessThan(0.01);
  });
});

it("keeps the held end of a short steep duct still when its other end is dragged far along its true slope", () => {
  const m = new Model();
  m.duct("d", SMALL, [[0, 0, 0], up(75, 400, [0, 0, 0])]);
  const by = up(75, 10_000, [0, 0, 0]);
  m.ok({ type: "drag_run", elementId: "d-s1", grip: "end", delta: { x: by[0], y: 0, z: by[2] } });
  expect(m.run("d-s1").start).toEqual({ x: 0, y: 0, z: 0 });
  expect(m.slopes()).toEqual({ "d-s1": 75 });
});

describe("a branch dragged off its trunk with a jog", () => {
  const drag = (x: number, z: number): Command => ({ type: "drag_run", elementId: "b-s1", delta: { x, y: 0, z }, reroute: true });
  function branch(): Model {
    const m = new Model();
    m.duct("a", ROUND, [[0, 0, 3000], [6000, 0, 3000]]);
    m.ok({ type: "route_run", idPrefix: "b", levelId: "L", domain: "duct", size: SMALL, elevationMm: 3000, system: { id: "sa", kind: "supply_air", name: "Supply" }, from: { kind: "run_branch", segmentId: "a-s1" }, points: [{ x: 3000, y: 0 }, { x: 3000, y: 3000 }] });
    return m;
  }
  it.each([[1000, 3], [1000, 200], [0.3, 600]])("is refused when it goes %d mm along and %d mm up, which would slope the added piece as nobody drew it", (x, z) => {
    const m = branch();
    const before = m.head;
    expect(m.try(drag(x, z))).toMatch(/is joined to something that stays, and the piece added between them would slope the way it's dragged\. Drag it level, or straight up or down$/);
    expect(m.head).toBe(before);
  });
  it.each([[0, 600, 90], [600, 600, 45]])("goes %d mm along and %d mm up on a piece at %d°, as before", (x, z, slope) => {
    const m = branch();
    m.ok(drag(x, z));
    expect(Object.values(m.slopes()).sort((a, b) => a - b)).toEqual([0, 0, 0, slope]);
  });
});

describe("joining a duct to one at another slope", () => {
  const ends = (slope: number, plan = 0): Model => {
    const m = new Model();
    m.duct("d", SMALL, [[0, 0, 3000], [3000, 0, 3000]]);
    m.duct("e", SMALL, [[3000, 0, 3000], [3000 + 3000 * Math.cos(slope * RAD) * Math.cos(plan * RAD), 3000 * Math.cos(slope * RAD) * Math.sin(plan * RAD), 3000 + 3000 * Math.sin(slope * RAD)]]);
    return m;
  };
  const connect: Command = { type: "connect_runs", a: { elementId: "d-s1", port: "end" }, b: { elementId: "e-s1", port: "start" } };
  it.each([0.5, 1.2, 2.5])("asks for an elbow at a %d° bend up, as a route makes one there", (slope) => {
    expect(ends(slope).try(connect)).toBe(`Those ends meet at a ${slope}° bend, which takes an elbow. Draw the two as one route, and it puts the elbow in`);
    const m = new Model();
    m.duct("d", SMALL, [[0, 0, 3000], [3000, 0, 3000], up(slope, 3000, [3000, 0, 3000])]);
    expect(Object.values(m.head.elements).filter((el) => el.kind === "run_fitting")).toEqual([expect.objectContaining({ fittingType: "elbow", angleDeg: slope })]);
  });
  it("still joins two level ducts straight at a small bend in plan", () => {
    const m = ends(0, 2);
    m.ok(connect);
    expect(m.run("d-s1").links.end).toEqual({ elementId: "e-s1", port: "start" });
  });
  it("puts an elbow where a level route goes on from the end of a duct at 1.2°", () => {
    for (const turnAtStart of [false, true]) {
      const m = new Model();
      m.duct("d", SMALL, [up(1.2, -3000), [0, 0, 3000]]);
      const why = m.try({ type: "route_run", idPrefix: "e", levelId: "L", domain: "duct", size: SMALL, elevationMm: 3000, system: { id: "sa", kind: "supply_air", name: "Supply" }, from: { kind: "run_end", elementId: "d-s1", port: "end" }, points: [{ x: 3000, y: 0 }], ...(turnAtStart ? { turnAtStart } : {}) });
      if (turnAtStart) {
        expect(why).toBeNull();
        expect(Object.values(m.head.elements)).toContainEqual(expect.objectContaining({ fittingType: "elbow", angleDeg: 1.2 }));
      } else expect(why).toMatch(/^The run has to leave .+ straight out of it/);
    }
  });
  // A flexible duct's direction is the straight line between its ends, and it bends to meet what it joins.
  describe.each([10, 20, 40])("with a flexible duct that drops %d mm over a metre", (drop) => {
    const NECK: PartTypeDefinition = {
      familyName: "Box", typeName: "Neck", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
      geometry: [{ kind: "box", center: [0, 0, 150], size: [300, 300, 300] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }],
      connectors: [{ id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", shape: "round", diameter: 150, position: [-150, 0, 150], direction: [-1, 0, 0] }],
    };
    const flex = (): Model => {
      const m = new Model();
      m.duct("d", SMALL, [[0, 0, 3000], [4000, 0, 3000]]);
      m.ok({ type: "place_part", partId: "g", typeId: "t:neck@1", partType: NECK, levelId: "L", position: { x: 5150, y: 0 }, offsetMm: 3000 - 150 - drop, mark: "G" });
      m.ok({ type: "route_flex", segmentId: "fx", from: { elementId: "d-s1", port: "end" }, to: { partId: "g", connectorId: "neck" } });
      return m;
    };
    it("joins it again after a disconnect", () => {
      const m = flex();
      m.ok({ type: "disconnect_run", elementId: "fx", port: "start" });
      m.ok({ type: "connect_runs", a: { elementId: "d-s1", port: "end" }, b: { elementId: "fx", port: "start" } });
      expect(m.run("d-s1").links.end).toEqual({ elementId: "fx", port: "start" });
    });
    it("goes on level from its loose end", () => {
      const m = flex();
      m.ok({ type: "disconnect_run", elementId: "fx", port: "end" });
      const end = m.run("fx").end;
      m.ok({ type: "route_run", idPrefix: "e", levelId: "L", domain: "duct", size: SMALL, elevationMm: end.z, system: { id: "sa", kind: "supply_air", name: "Supply" }, from: { kind: "run_end", elementId: "fx", port: "end" }, points: [{ x: end.x + 2000, y: end.y }] });
      expect(m.run("fx").links.end).toEqual({ elementId: "e-s1", port: "start" });
      expect(m.slopes()["e-s1"]).toBe(0);
    });
  });
});

describe("two upright ducts whose open ends face each other", () => {
  /** How far each run is from level and from upright, whichever is less, mm. */
  const lean = (m: Model) => Math.max(...Object.values(m.head.elements).flatMap((el) => el.kind === "run_segment"
    ? [Math.min(Math.abs(el.end.z - el.start.z), Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y))]
    : []));
  describe.each([["rectangular", RECT], ["round", ROUND]] as const)("%s", (_, size) => {
    it.each([0, 0.005, 0.02, 0.3, 0.9, 1.1, 3, 40, 1500])("are joined with no leaning duct, or refused, %d mm out of line", (aside) => {
      for (const step of [
        { type: "auto_connect_runs", idPrefix: "j", a: { elementId: "low-s1", port: "end" }, b: { elementId: "high-s1", port: "start" } },
        { type: "connect_into", idPrefix: "j", from: [{ elementId: "low-s1", port: "end" }], into: "high-s1" },
      ] satisfies Command[]) {
        const m = new Model();
        m.duct("low", size, [[0, 0, 500], [0, 0, 1500]]);
        m.duct("high", size, [[aside, 0, 4500], [aside, 0, 5500]]);
        const before = [m.run("low-s1"), m.run("high-s1")].map(({ start, end }) => ({ start, end }));
        const said = m.try(step);
        expect(lean(m)).toBeLessThan(0.01);
        if (said !== null) expect([m.run("low-s1"), m.run("high-s1")]).toMatchObject(before);
        if (aside === 0 || aside === 1500) expect(said).toBeNull();
      }
    });
  });
});

describe("moving an upright duct that has a branch", () => {
  // Main moves an open branch of one piece whole with the riser; a longer one stretches the piece that runs with the move.
  it.each([["level and open", 0], ["level, then at 20°", 20], ["level, then at 1.2°", 1.2]] as const)("keeps the slope of each piece of a branch that is %s", (_, rise) => {
    for (const delta of [{ x: 200, y: 0 }, { x: -200, y: 0 }, { x: 0, y: 150 }, { x: 90, y: 60 }]) {
      for (const command of [{ type: "move_elements", ids: ["r-s1"], delta }, { type: "drag_run", elementId: "r-s1", delta: { ...delta, z: 0 } }] satisfies Command[]) {
        const m = new Model();
        m.duct("r", ROUND, [[0, 0, 500], [0, 0, 5500]]);
        m.ok({ type: "route_run", idPrefix: "b", levelId: "L", domain: "duct", size: SMALL, elevationMm: 3000, system: { id: "sa", kind: "supply_air", name: "Supply" }, from: { kind: "run_branch", segmentId: "r-s1" }, points: [{ x: 0, y: 0 }, { x: 800, y: 0 }] });
        if (rise) {
          m.duct("s", SMALL, [[800, 0, 3000], [1500, 0, 3000], [3500, 0, 3000 + 2000 * Math.tan(rise * RAD)]]);
          m.ok({ type: "connect_runs", a: { elementId: "b-s1", port: "end" }, b: { elementId: "s-s1", port: "start" } });
        }
        const before = m.slopes();
        const said = m.try(command);
        expect(m.slopes()).toEqual(before);
        expect(said).toBeNull();
      }
    }
  });
});

describe("leaning rectangular duct orientation invariants across branches and splits", () => {
  const SIZE_500_300: RunSize = { shape: "rect", width: 500, height: 300 };

  it("keeps an upright duct with a 150 mm side branch untouched and editable when joined to a 1° leaning north duct", () => {
    const m = new Model();
    const dy = 3000 * Math.sin(1 * RAD);
    const dz = 3000 * Math.cos(1 * RAD);
    m.duct("d", SIZE_500_300, [[0, 0, 0], [0, 0, 3000], [0, dy, 3000 + dz]]);
    // Add a 150 mm round side branch leaving the upright duct's east (+x) face (half-height 150 mm because widthAxis is (0, 1, 0)).
    m.ok({
      type: "route_run",
      idPrefix: "b",
      levelId: "L",
      domain: "duct",
      size: SMALL,
      elevationMm: 1500,
      system: { id: "sa", kind: "supply_air", name: "Supply" },
      from: { kind: "run_branch", segmentId: "d-s1" },
      points: [{ x: 0, y: 0 }, { x: 1800, y: 0 }],
    });
    // Verify neither segment stored widthAxis (simulating an already-saved model) and both align on (0, 1, 0).
    expect(m.run("d-s1").widthAxis).toBeUndefined();
    expect(m.run("d-s2").widthAxis).toBeUndefined();
    expect(segmentWidthAxis(m.head.elements, m.run("d-s1"))).toEqual({ x: 0, y: 1, z: 0 });
    expect(segmentWidthAxis(m.head.elements, m.run("d-s2"))).toEqual({ x: 0, y: 1, z: 0 });
    const [upRings, leanRings] = withPackSet(PACKS, () => [
      segmentRings(m.head.elements, m.run("d-s1")),
      segmentRings(m.head.elements, m.run("d-s2")),
    ]);
    expect(upRings.end.a).toEqual({ x: 0, y: 250, z: 0 });
    expect(leanRings.start.a).toEqual({ x: 0, y: 250, z: 0 });
    // Branch starts at x = 150 mm (the narrow face), and subsequent edits on the branch succeed cleanly.
    expect(m.run("b-s1").start.x).toBeCloseTo(150, 3);
    m.ok({ type: "drag_run", elementId: "b-s1", grip: "end", delta: { x: 500, y: 0, z: 0 } });
    expect(m.run("b-s1").end.x).toBeCloseTo(2300, 3);
    m.ok({ type: "resize_run", segmentId: "b-s1", profile: { shape: "round", diameter: 200 } });
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each([1, 2.4])("does not turn a lone %s° leaning duct when split", (leanDeg) => {
    const m = new Model();
    const dy = 4000 * Math.sin(leanDeg * RAD);
    const dz = 4000 * Math.cos(leanDeg * RAD);
    m.duct("d", SIZE_500_300, [[0, 0, 0], [0, dy, dz]]);
    const before = segmentWidthAxis(m.head.elements, m.run("d-s1"));
    expect(Math.abs(before.x)).toBeCloseTo(1, 9);
    m.ok({ type: "split_run", idPrefix: "sp", segmentId: "d-s1", atMm: 2000 });
    expect(segmentWidthAxis(m.head.elements, m.run("d-s1"))).toEqual(before);
    expect(segmentWidthAxis(m.head.elements, m.run("sp-s1"))).toEqual(before);
  });

  it("does not turn a joined leaning duct when split", () => {
    const m = new Model();
    const dy = 4000 * Math.sin(1 * RAD);
    const dz = 4000 * Math.cos(1 * RAD);
    m.duct("d", SIZE_500_300, [[0, 0, 0], [0, 0, 3000], [0, dy, 3000 + dz]]);
    expect(segmentWidthAxis(m.head.elements, m.run("d-s2"))).toEqual({ x: 0, y: 1, z: 0 });
    m.ok({ type: "split_run", idPrefix: "sp", segmentId: "d-s2", atMm: 2000 });
    expect(segmentWidthAxis(m.head.elements, m.run("d-s2"))).toEqual({ x: 0, y: 1, z: 0 });
    expect(segmentWidthAxis(m.head.elements, m.run("sp-s1"))).toEqual({ x: 0, y: 1, z: 0 });
  });
});
