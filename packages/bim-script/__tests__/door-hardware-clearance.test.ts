/**
 * @jest-environment node
 *
 * The door clearance check and a door's own frame, levers and panic bar drawn as a separate part. The model says whose
 * they are: the part type is declared an opening accessory and the part is mounted on the wall at the door. Then they
 * are not an obstruction, while everything that really stands in the doorway still is, whether or not it is declared.
 * Limits: 4 in. proud of the wall (IBC 1003.3.3); nothing below 34 in. in the clear width (2021 IBC 1010.1.1.1);
 * landings as wide as the door (IBC 1010.1.5, IRC R311.3).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, OPENING_ACCESSORY_PARAM, withUpgradePolicy, type BimElement, type Command, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { DOOR_CLEARANCE_RULE, DOOR_CLEARANCE_RULES, DOOR_LANDING_SIDE_RULE, EXTERIOR_DOOR_LANDING_RULE } from "@permitzip/bim-pack-architecture";

type Box = readonly [center: readonly [number, number, number], size: readonly [number, number, number]];

const IN = 25.4;
const WALL = 150;
const HALF = WALL / 2;
/** The reported door: 914 x 2134 mm in a 150 mm wall, its middle 2 m along. */
const DOOR = { width: 914, height: 2134, along: 2000 };

// Boxes are about the middle of the doorway: x along the wall, y off its centerline, z above the floor.
/** 50 mm jambs and a head just outside the opening, 220 mm deep: 35 mm proud of each face. */
const FRAME: readonly Box[] = [[[-482, 0, 1067], [50, 220, 2134]], [[482, 0, 1067], [50, 220, 2134]], [[0, 0, 2159], [1014, 220, 50]]];
/** The reported levers, 70 mm off the centerline. They stop short of the wall's faces. */
const LEVERS: readonly Box[] = [[[380, 35, 990], [120, 70, 25]], [[380, -35, 990], [120, 70, 25]]];
/** Levers and a panic bar that stand 70 mm proud of the faces, so into the drawn swing. */
const PROUD: readonly Box[] = [[[380, HALF + 35, 990], [120, 70, 25]], [[380, -HALF - 35, 990], [120, 70, 25]], [[0, HALF + 35, 1040], [760, 70, 60]]];
const HARDWARE = [...FRAME, ...LEVERS, ...PROUD];

function partType(name: string, boxes: readonly Box[], declared: boolean, y: number): PartTypeDefinition {
  return {
    familyName: name, typeName: name, category: "generic", typeParams: declared ? [OPENING_ACCESSORY_PARAM] : [],
    typeValues: declared ? { [OPENING_ACCESSORY_PARAM.name]: true } : {}, instanceParams: [], connectors: [], tagFields: [],
    geometry: boxes.map(([c, size]) => ({ kind: "box" as const, center: [c[0], c[1] + y, c[2]] as [number, number, number], size: [...size] as [number, number, number] })),
    symbol: [{ kind: "rect", center: [0, 0], size: [10, 10], pen: "medium" }], source: { kind: "script" },
  };
}

function run(m: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const res = executeCommand(model, command);
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  }, m));
}

/** A wall turned `deg` from east with the door in it. */
function doorway({ deg = 0, exterior = false, side = 1 as 1 | -1 } = {}) {
  const u = { x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) };
  const at = (x: number, y: number) => ({ x: Math.round((5000 + u.x * (DOOR.along + x) - u.y * y) * 1000) / 1000, y: Math.round((7000 + u.y * (DOOR.along + x) + u.x * y) * 1000) / 1000 });
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  const empty: ModelState = { modelId: "door-hardware-test", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  const model = run(empty, [
    { type: "create_element", elementId: "wall", kind: "wall", levelId: "L1", placement: { kind: "line", start: at(-DOOR.along, 0), end: at(6000 - DOOR.along, 0) }, size: { heightMm: 2700, thicknessMm: WALL } },
    { type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "wall", s: DOOR.along, side, mark: "D1", size: { widthMm: DOOR.width, heightMm: DOOR.height },
      values: { "architecture.door_operation": "SINGLE_SWING_LEFT", ...(exterior ? { "architecture.is_external": true } : {}) } },
  ]);
  /** A part standing free at the middle of the doorway. */
  const loose = (id: string, boxes: readonly Box[], declared = false): Command =>
    ({ type: "place_part", partId: id, typeId: `t:${id}`, partType: partType(id, boxes, declared, 0), levelId: "L1", position: at(0, 0), rotationDeg: deg });
  /** The same part mounted on the wall's left face at a station: at the door unless told otherwise. */
  const mounted = (id: string, boxes: readonly Box[], { declared = true, stationMm = DOOR.along } = {}): Command =>
    ({ type: "place_part", partId: id, typeId: `t:${id}`, partType: partType(id, boxes, declared, -HALF), levelId: "L1", position: at(0, HALF), host: { kind: "wall_face", elementId: "wall", stationMm, side: 1 } });
  return { model, at, loose, mounted };
}

const config = { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" as const };
function check(model: ModelState, settings = config): Finding[] {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: settings, onlyRules: DOOR_CLEARANCE_RULES });
}
const on = (found: readonly Finding[], id: string) => found.filter((f) => f.elementIds.includes(id));

beforeAll(() => installFirstPartyAddOns());

describe("a door's own hardware drawn as a part", () => {
  it.each([
    { deg: 0, side: 1 as const, exterior: false }, { deg: 0, side: -1 as const, exterior: true },
    { deg: 90, side: 1 as const, exterior: true }, { deg: 33, side: -1 as const, exterior: false },
  ])("is not reported once it is declared and mounted at the door (%o)", (spec) => {
    const d = doorway(spec);
    const m = run(d.model, [d.mounted("frame-and-levers", [...FRAME, ...LEVERS]), d.mounted("all", HARDWARE)]);
    expect(check(m)).toEqual([]);
  });

  it("may include the closed leaf, which is let through only between the wall's faces", () => {
    const d = doorway({ exterior: true });
    const withLeaf = (y: number) => [...FRAME, ...LEVERS, [[0, y, 1070], [900, 44, 2120]] as Box];
    expect(check(run(d.model, [d.mounted("p", withLeaf(HALF - 22))]))).toEqual([]);
    expect(on(check(run(d.model, [d.mounted("p", withLeaf(HALF - 12))])), "p")).toHaveLength(1);
  });

  it("may include a sweep on the leaf, up to 1/2 in. thick and proud, on the side away from the swing", () => {
    const sweep = (side: 1 | -1, thick: number): Box => [[0, side * (HALF + thick / 2), 36], [900, thick, 44]];
    for (const [thick, count] of [[6, 0], [12.7, 0], [14, 1], [20, 1]] as const) {
      const d = doorway({ exterior: true });
      expect([thick, on(check(run(d.model, [d.mounted("p", [...FRAME, sweep(-1, thick)])])), "p").length]).toEqual([thick, count]);
      // The same strip loose in front of the door is never let through as the door's.
      expect([thick, on(check(run(d.model, [d.loose("p", [sweep(-1, thick)])])), "p").length]).toEqual([thick, 1]);
    }
  });

  it("is reported until the model says it is the door's, and the fix says how", () => {
    const d = doorway();
    const cases: Record<string, Command> = {
      "neither": d.loose("p", HARDWARE),
      "declared, not mounted": d.loose("p", HARDWARE, true),
      "mounted, not declared": d.mounted("p", HARDWARE, { declared: false }),
    };
    for (const [name, place] of Object.entries(cases)) {
      const found = check(run(d.model, [place]));
      expect([name, found.map((f) => [f.rule, [...f.elementIds].sort()])]).toEqual([name, [[DOOR_CLEARANCE_RULE, ["door", "p"]]]]);
      expect(found[0]!.fix?.hint).toMatch(/turn on opening_accessory.*mount it on the wall face at this door/);
    }
  });

  it("is reported when it is mounted elsewhere on the wall, or has been moved off its mounting", () => {
    const d = doorway();
    // Mounted 1 m past the door, its solids drawn back into the doorway.
    const back = HARDWARE.map(([c, s]): Box => [[c[0] - 1000, c[1], c[2]], s]);
    expect(on(check(run(d.model, [d.mounted("p", back, { stationMm: DOOR.along + 1000 })])), "p")).toHaveLength(1);
    const m = run(d.model, [d.mounted("p", HARDWARE)]);
    const p = m.elements.p as Extract<BimElement, { kind: "part" }>;
    const off = { ...m, elements: { ...m.elements, p: { ...p, position: { x: p.position.x, y: p.position.y + 40 } } } };
    expect(on(check(off), "p")).toHaveLength(1);
  });

  it("is checked again when only the declaration on its type changes", () => {
    const d = doorway();
    const undeclared = run(d.model, [d.mounted("p", HARDWARE, { declared: false })]);
    const engine = new LintEngine();
    engine.build(undeclared);
    expect(on(engine.check({ config, onlyRules: DOOR_CLEARANCE_RULES }), "p")).toHaveLength(1);
    const res = withUpgradePolicy(() => true, () => executeCommand(undeclared, { type: "save_part_types", label: "Declare it", types: [{ typeId: "t:p", definition: partType("p", HARDWARE, true, -HALF) }] }));
    if (!res.ok) throw new Error(res.error.message);
    engine.advance(res.model, res.changedIds);
    expect(on(engine.check({ config, onlyRules: DOOR_CLEARANCE_RULES }), "p")).toEqual([]);
  });

  it("doesn't count a frame head that only rests on the door's head as in the swing", () => {
    const d = doorway();
    const found = check(run(d.model, [d.loose("frame", FRAME)]));
    expect(found).toHaveLength(1);
    // Its jambs start where the door's width ends, so they aren't in the landing either.
    expect(found[0]).toMatchObject({ rule: DOOR_LANDING_SIDE_RULE, severity: "info", message: expect.stringContaining("stands at the edge of the door's width, beside its landing") });
  });
});

describe("a part inside the wall's thickness at a door", () => {
  // An anchor plate and rods left where a jamb was before the door moved: inside the wall, 180 mm into the doorway.
  const anchor: readonly Box[] = [[[-277, 0, 5], [76, 120, 10]], [[-277, 35, 25], [16, 16, 50]], [[-277, -35, 25], [16, 16, 50]]];
  const leaf: Box = [[0, 0, 1070], [900, 44, 2120]];

  it.each([700, 1100])("flags a loose bar at %i mm, including above the hardware limit", (height) => {
    const d = doorway({ exterior: true });
    const bar: Box = [[0, 0, height], [800, 20, 100]];
    expect(check(run(d.model, [d.loose("bar", [bar])]))).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE })]);
    if (height === 1100) expect(check(run(d.model, [d.mounted("bar", [bar])]))).toEqual([]);
  });

  it.each([1, -1] as const)("checks a thin plate straddling the wall face away from the swing (%i)", (side) => {
    const d = doorway({ exterior: true, side });
    const plate: Box = [[0, -side * HALF, 400], [800, 8, 100]];
    expect(check(run(d.model, [d.loose("plate", [plate])]))).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE })]);
  });

  it.each([1, -1])("keeps a quarter-inch side strip and ignores a touch at its outer edge (%i)", (side) => {
    const d = doorway({ exterior: true });
    const settings = { ...config, rule_overrides: { [DOOR_LANDING_SIDE_RULE]: { params: { width_allowance_in: 0.25 } } } };
    const plate = (gap: number): Box => [[side * (DOOR.width / 2 + gap + 10), -HALF - 300, 400], [20, 50, 100]];
    const found = check(run(d.model, [d.loose("in", [plate(0)]), d.loose("out", [plate(0.25 * IN)])]), settings);
    expect(on(found, "in")).toEqual([expect.objectContaining({ rule: DOOR_LANDING_SIDE_RULE, severity: "info" })]);
    expect(on(found, "out")).toEqual([]);
  });

  it("is an error at an exterior door when it stands in the doorway", () => {
    for (const side of [1, -1] as const) {
      const d = doorway({ exterior: true, side });
      const found = on(check(run(d.model, [d.loose("p", anchor)])), "p");
      expect(found).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error", message: expect.stringContaining("is in its doorway below the head") })]);
    }
  });

  it("is not reported at the jamb, beside the doorway or under the floor", () => {
    const moved = (dx: number, dz = 0) => anchor.map(([c, s]): Box => [[c[0] + dx, c[1], c[2] + dz], s]);
    const d = doorway({ exterior: true });
    for (const boxes of [moved(-190), moved(-300), moved(0, -60)]) expect(check(run(d.model, [d.loose("p", boxes)]))).toEqual([]);
  });

  it("may be the door's own frame, or a leaf placed on the wall at the door", () => {
    const slim = FRAME.map(([c, s]): Box => [c, [s[0], WALL - 10, s[2]]]);
    const d = doorway({ exterior: true });
    expect(check(run(d.model, [d.loose("p", slim)]))).toEqual([]);
    expect(check(run(d.model, [d.mounted("p", [...slim, leaf], { declared: false })]))).toEqual([]);
    const found = check(run(d.model, [d.loose("p", [...slim, leaf])]));
    expect(found).toHaveLength(1);
    expect(found[0]!.fix?.hint).toMatch(/turn on opening_accessory/);
  });
});

describe("real obstructions at a door that has its hardware", () => {
  const pipe = (id: string, at: { x: number; y: number }): Command => ({
    type: "route_run", domain: "pipe", system: { id: "san", kind: "sanitary", name: "Sanitary" }, idPrefix: id, levelId: "L1",
    size: { shape: "pipe", nominalMm: 50.8, material: "pvc" }, elevationMm: 0, points: [at, { ...at, elevationMm: 2600 }],
  });
  const beam = (y: number, topMm: number) => (d: ReturnType<typeof doorway>): Command => ({
    type: "create_element", elementId: "x", levelId: "L1", kind: "beam", classId: "struct.beam",
    placement: { kind: "line", start: d.at(-900, y), end: d.at(900, y) }, baseOffsetMm: topMm, size: { widthMm: 100, depthMm: 100 },
  });
  const sink: Box = [[0, HALF + 450, 450], [600, 600, 900]];
  const bollard: Box = [[0, -HALF - 500, 500], [150, 150, 1000]];
  // 100 mm tall and 30 mm proud of each face, across the threshold.
  const low: Box = [[100, 0, 50], [200, WALL + 60, 100]];

  it.each<[string, (d: ReturnType<typeof doorway>) => Command]>([
    ["a stack tight to the closed leaf, on the swing side", (d) => pipe("x", d.at(200, HALF + 31))],
    ["a stack tight to the closed leaf, on the other side", (d) => pipe("x", d.at(200, -HALF - 31))],
    ["a pull-bar-shaped part tight to the leaf, floor to head", (d) => d.loose("x", [[[200, HALF + 31, 1067], [60, 60, 2134]]])],
    ["a low object in the opening", (d) => d.loose("x", [low])],
    ["a sink in the swing", (d) => d.loose("x", [sink])],
    ["a bollard in the landing", (d) => d.loose("x", [bollard])],
    ["a beam below the head", beam(400, 2100)],
    // Saying a part is the door's doesn't make it so.
    ["a low object in the opening, declared hardware", (d) => d.mounted("x", [low])],
    ["a sink in the swing, declared hardware", (d) => d.mounted("x", [sink])],
    ["a bollard in the landing, declared hardware", (d) => d.mounted("x", [bollard])],
    ["a floor-to-head post tight to the leaf, declared hardware", (d) => d.mounted("x", [[[200, HALF + 31, 1067], [60, 60, 2134]]])],
    ["one stray solid in an otherwise good hardware part", (d) => d.mounted("x", [...HARDWARE, bollard])],
  ])("still reports %s", (_name, obstruction) => {
    for (const exterior of [false, true]) {
      const d = doorway({ exterior });
      const m = run(d.model, [d.mounted("hardware", HARDWARE), obstruction(d)]);
      const found = check(m);
      expect(on(found, "hardware")).toEqual([]);
      expect(found.length).toBeGreaterThan(0);
      for (const f of found) {
        expect(f.elementIds).toContain("door");
        expect(f).toMatchObject(exterior ? { rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error" } : { rule: DOOR_CLEARANCE_RULE, severity: "warning" });
        expect(f.fix?.hint).not.toContain("opening_accessory");
      }
    }
  });

  it("still reports a beam 10 mm below the head of a door over 80 in., in the swing only", () => {
    const d = doorway({ exterior: true });
    const found = check(run(d.model, [d.mounted("hardware", HARDWARE), beam(400, DOOR.height + 90)(d)]));
    expect(found).toEqual([expect.objectContaining({ rule: DOOR_CLEARANCE_RULE, elementIds: expect.arrayContaining(["door", "x"]), message: expect.stringContaining("is in its leaf swing below the head") })]);
  });

  it.each([1, -1])("checks the 34 in. limit on either landing, including the side away from the swing (side %i)", (side) => {
    const d = doorway({ exterior: true });
    const bar = (bottomIn: number): Box => [[0, side * (HALF + 35), bottomIn * IN + 30], [760, 70, 60]];
    const found = (bottomIn: number) => on(check(run(d.model, [d.mounted("x", [...FRAME, bar(bottomIn)])])), "x");
    expect(found(33)).toEqual([expect.objectContaining({ rule: EXTERIOR_DOOR_LANDING_RULE, severity: "error" })]);
    expect(found(34)).toEqual([]);
  });

  // Worked limits: 4 in. = 101.6 mm proud of the face; 34 in. = 863.6 mm above the floor.
  it.each<[string, Box, number]>([
    ["a panic bar 4 in. proud", [[0, HALF + 2 * IN, 1000], [760, 4 * IN, 60]], 0],
    ["a panic bar 4 1/4 in. proud", [[0, HALF + 2.125 * IN, 1000], [760, 4.25 * IN, 60]], 1],
    ["a bar with its bottom at 34 in.", [[0, HALF + 35, 34 * IN + 30], [760, 70, 60]], 0],
    ["a bar with its bottom at 33 in.", [[0, HALF + 35, 33 * IN + 30], [760, 70, 60]], 1],
    ["a casing 100 mm wide, from the frame's inner edge out", [[-DOOR.width / 2, HALF + 10, 1067], [100, 20, 2134]], 0],
    ["a casing that takes 20 mm of the clear width", [[-DOOR.width / 2 + 20, HALF + 10, 1067], [100, 20, 2134]], 1],
  ])("holds declared hardware to the code's limits: %s", (_name, box, count) => {
    const d = doorway();
    expect(on(check(run(d.model, [d.mounted("x", [box])])), "x")).toHaveLength(count);
  });
});
