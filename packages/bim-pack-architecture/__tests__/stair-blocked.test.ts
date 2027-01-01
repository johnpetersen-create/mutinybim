// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, executeCommand, partTypeDefinitionSchema, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, readLintConfig, ruleParamDefaults } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, BUILDING_CODE_CHECKS, BUILDING_CODE_UNVERIFIED_RULE, STAIR_BLOCKED_RULE, STAIR_HEADROOM_RULE, reviewBuildingCode, type CodeParams } from "../src";

const packs = PackSet.create([ARCHITECTURE_PACK]);
type Xy = readonly [number, number];
type Turn = (p: Xy) => { x: number; y: number };
const square: Turn = ([x, y]) => ({ x, y });

function build(commands: readonly Command[]): ModelState {
  const initial: ModelState = { modelId: "blocked", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withPackSet(packs, () => withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, initial)));
}

const levels: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "L1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "L2", elevationMm: 3600 },
  { type: "create_level", levelId: "L3", name: "L3", elevationMm: 7200 },
];
/** 20 risers of 180 mm along x, 1100 mm wide, its nosing line from 180 mm at x = 0 to 3600 mm at x = 5600. */
const stair = (at: Turn = square, values: Record<string, string | number> = {}, end = 5600): Command => ({
  type: "create_element", kind: "architecture.stair", elementId: "st", levelId: "L1",
  placement: { kind: "line", start: at([0, 0]), end: at([end, 0]) }, size: { widthMm: 1100 },
  values: { "architecture.top_level": "L2", "architecture.risers": 20, ...values },
});
const wall = (a: Xy, b: Xy, heightMm = 3600, { id = "w", level = "L1", at = square, base = 0 }: { id?: string; level?: string; at?: Turn; base?: number } = {}): Command => ({
  type: "create_element", kind: "wall", elementId: id, levelId: level, size: { heightMm, thicknessMm: 200 },
  placement: { kind: "line", start: at(a), end: at(b) }, ...(base ? { baseOffsetMm: base } : {}),
});
const column = (p: Xy, id = "c"): Command => ({
  type: "create_element", kind: "column", elementId: id, levelId: "L1", topLevelId: "L2", classId: "struct.column_steel",
  placement: { kind: "point", position: square(p) }, size: { widthMm: 203, depthMm: 203 }, values: { "struct.section": "W8X31" },
});
const hole = (openingType: "door" | "window" | "opening", s: number, widthMm: number, heightMm: number, sill = 0): Command => ({
  type: "create_hosted", elementId: "cut", kind: "opening", openingType, hostId: "w", side: 1, s, size: { widthMm, heightMm }, values: { "opening.sill_mm": sill },
} as Command);

const review = (model: ModelState, overrides: CodeParams = {}, rules: readonly string[] = [STAIR_BLOCKED_RULE]) => withPackSet(packs, () => reviewBuildingCode(model, {
  params: (id) => ({ ...ruleParamDefaults(BUILDING_CODE_CHECKS.find((c) => c.id === id)!), ...overrides }), rules,
}));
const lint = (model: ModelState, ...onlyRules: string[]) => withPackSet(packs, () => {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules });
});
const inTheWay = (...extra: Command[]) => review(build([...levels, stair(), ...extra])).map((i) => [i.status, i.subject, ...i.elementIds.slice(1)]);
const CLEAR = [["pass", "flight 1"]];
const across = wall([2000, -1000], [2000, 1000]);

describe("a wall or column standing in a stair", () => {
  it("names a wall across the flight, which headroom leaves out", () => {
    const model = build([...levels, stair(), across]);
    expect(review(model, {}, [STAIR_HEADROOM_RULE])).toMatchObject([{ status: "pass", elementIds: ["st"] }]);
    expect(review(model)).toMatchObject([{
      status: "fail", section: "no code section", subject: "flight 1", elementIds: ["st", "w"], measured: 43.31, unit: "in",
      message: "Stair flight 1 is blocked by wall w, across its whole 43.25 in. width.",
    }]);
    expect(lint(model, STAIR_BLOCKED_RULE)).toMatchObject([{ rule: STAIR_BLOCKED_RULE, severity: "error", elementIds: ["st", "w"] }]);
  });

  it("measures what a half-width wall and a W8X31 column take", () => {
    const half = review(build([...levels, stair(), wall([2000, 0], [2000, 1000])]));
    expect(half).toMatchObject([{ status: "fail", elementIds: ["st", "w"], measured: 21.65, message: expect.stringMatching(/takes 21\.6\d* in\. of its 43\.25 in\. width/) }]);
    const model = build([...levels, stair(), column([2000, 0])]);
    expect(review(model)).toMatchObject([{ status: "fail", elementIds: ["st", "c"], measured: 7.99 }]);
    expect(lint(model, STAIR_BLOCKED_RULE)).toMatchObject([{ elementIds: ["c", "st"] }]);
  });

  it("gives one row for each thing in the way", () => {
    expect(inTheWay(across, column([4000, 0]))).toEqual([["fail", "flight 1", "c"], ["fail", "flight 1", "w"]]);
  });

  it("stays quiet about a wall beside the flight, touching it, lapping it by a finish, or ending at its edge", () => {
    for (const gap of [0, 10, -20]) expect(inTheWay(wall([0, 650 + gap], [5600, 650 + gap]))).toEqual(CLEAR);
    expect(inTheWay(wall([2000, 550], [2000, 2000]))).toEqual(CLEAR);
    // 50 mm in is past the 1 in allowance, until a project allows 3 in.
    const lapped = build([...levels, stair(), wall([0, 600], [5600, 600])]);
    expect(review(lapped)).toMatchObject([{ status: "fail", elementIds: ["st", "w"] }]);
    expect(review(lapped, { edge_allowance_in: 3 })).toMatchObject([{ status: "pass" }]);
  });

  it("stays quiet about a wall under the stair, and flags one that comes up through the steps", () => {
    // The nosing line is at 2562 to 2684 mm over this wall's thickness, the soffit about 400 mm lower.
    expect(inTheWay(wall([4000, -1000], [4000, 1000], 1500))).toEqual(CLEAR);
    expect(inTheWay(wall([4000, -1000], [4000, 1000], 2900))).toEqual([["fail", "flight 1", "w"]]);
  });

  it("lets the flight through a door or a plain opening, never a window or a hole too small for it", () => {
    // The wall runs from y = -1000; the flight passes from 450 to 1550 along it. Its nosing line reaches 1462 mm there, so 80 in over it is 3494 mm.
    expect(inTheWay(across, hole("opening", 1000, 1100, 3500))).toEqual(CLEAR);
    expect(inTheWay(across, hole("door", 1000, 1200, 3500))).toEqual(CLEAR);
    expect(inTheWay(across, hole("window", 1000, 1200, 2400, 1000))).toEqual([["fail", "flight 1", "w"]]);
    const narrow = review(build([...levels, stair(), across, hole("opening", 1000, 800, 3500)]));
    expect(narrow).toMatchObject([{ status: "fail", measured: 11.81 }]);
    // Its head is 1600 mm above the floor, 138 mm over the nosing line.
    expect(inTheWay(across, hole("opening", 1000, 1200, 1600))).toEqual([["fail", "flight 1", "w"]]);
  });

  it("reads a raised wall's opening at its own height, and says how far up a hanging wall starts", () => {
    const raised = wall([2000, -1000], [2000, 1000], 3000, { base: 600 });
    expect(inTheWay(raised, hole("opening", 1000, 1200, 2900))).toEqual(CLEAR);
    const hanging = review(build([...levels, stair(), wall([2000, -1000], [2000, 1000], 1000, { base: 2600 })]));
    expect(hanging).toMatchObject([{ status: "fail", message: expect.stringMatching(/, from 3'-9" up\.$/) }]);
  });

  it("lets a wall hold up the floor edge at the head of the flight, up to the floor's own level", () => {
    const head = (x: number, heightMm: number) => wall([x, -1000], [x, 1000], heightMm);
    // Its top is level with L2, over the last tread only (x = 5305 to 5600).
    for (const x of [5700, 5650, 5600, 5450]) expect(inTheWay(head(x, 3600))).toEqual(CLEAR);
    // One that goes on above L2, or that takes in the tread before the last, is in the way.
    for (const x of [5650, 5600]) expect(inTheWay(head(x, 4500))).toEqual([["fail", "flight 1", "w"]]);
    expect(inTheWay(head(5350, 3600))).toEqual([["fail", "flight 1", "w"]]);
    // A doorway up there, its sill on L2, leaves the flight clear.
    expect(inTheWay(head(5600, 6000), hole("door", 1000, 1200, 2300, 3600))).toEqual(CLEAR);
    // The same under the edge of a landing, 1800 mm up.
    const u = { "architecture.stair_form": "u_shape", "architecture.flight1_risers": 10, "architecture.stair_turn": "left" };
    const landing = (heightMm: number) => review(build([...levels, stair(square, u, 2520), wall([2520, -600], [2520, 600], heightMm)])).filter((i) => i.status === "fail").map((i) => i.subject);
    expect(landing(1800)).toEqual([]);
    expect(landing(3600)).toEqual(["flight 1", "landing 1"]);
  });

  it("measures the width taken without rounding a wall out to the edge", () => {
    // 1080 of 1100 mm, then 740 mm: each stops 20 mm short of an edge, inside the 1 in allowance.
    for (const [from, to, takes] of [[-1000, 530, 1080], [-530, 210, 740]] as const) {
      const [item] = review(build([...levels, stair(), wall([2000, from], [2000, to])]));
      expect(item).toMatchObject({ status: "fail", message: expect.stringContaining("which takes") });
      expect(item!.measured).toBeCloseTo(takes / 25.4, 1);
    }
  });

  it("reads only the storey the stair climbs", () => {
    expect(inTheWay(wall([2000, -1000], [2000, 1000], 3600, { level: "L3" }))).toEqual(CLEAR);
    // A wall on the floor above, over the head of the flight, stands on L2 past the last nosing.
    expect(inTheWay(wall([5700, -1000], [5700, 1000], 3600, { level: "L2" }))).toEqual(CLEAR);
  });

  it("reads only what stands while the stair does", () => {
    const phases = (id: string, phaseCreated: string, phaseDemolished?: string): Command => ({ type: "set_element_phases", ids: [id], phaseCreated, ...(phaseDemolished ? { phaseDemolished } : {}) } as Command);
    // Taken out in the phase that builds the stair.
    expect(inTheWay(across, phases("w", "phase-existing", "phase-new"))).toEqual(CLEAR);
    // Put up after the stair is gone.
    expect(inTheWay(across, phases("st", "phase-existing", "phase-new"))).toEqual(CLEAR);
    expect(inTheWay(across, phases("w", "phase-existing"))).toEqual([["fail", "flight 1", "w"]]);
    // An opening cut later than both leaves the wall in the way until then.
    expect(inTheWay(across, hole("opening", 1000, 1200, 3500), phases("w", "phase-existing"), phases("st", "phase-existing"))).toEqual([["fail", "flight 1", "w"]]);
  });

  it("reads a stair at an angle the same way", () => {
    const c = Math.cos(0.6), s = Math.sin(0.6);
    const at: Turn = ([x, y]) => ({ x: x * c - y * s + 9000, y: x * s + y * c - 4000 });
    const turned = (...extra: Command[]) => review(build([...levels, stair(at), ...extra])).map((i) => [i.status, ...i.elementIds.slice(1)]);
    expect(turned(wall([2000, -1000], [2000, 1000], 3600, { at }))).toEqual([["fail", "w"]]);
    expect(turned(wall([0, 650], [5600, 650], 3600, { at }))).toEqual([["pass"]]);
    expect(turned(wall([2000, 550], [2000, 2000], 3600, { at }))).toEqual([["pass"]]);
  });

  it("reads both flights and the landing of a U stair", () => {
    const u = { "architecture.stair_form": "u_shape", "architecture.flight1_risers": 10, "architecture.stair_turn": "left" };
    const items = (...extra: Command[]) => review(build([...levels, stair(square, u, 2520), ...extra]))
      .filter((i) => i.status !== "pass").map((i) => [i.subject, ...i.elementIds.slice(1)]);
    // The flights meet a landing past x = 2520, with a 150 mm well between them.
    expect(review(build([...levels, stair(square, u, 2520)])).map((i) => i.subject)).toEqual(["flight 1", "flight 2", "landing 1"]);
    expect(items(column([3100, 600]))).toEqual([["landing 1", "c"]]);
    expect(items(wall([1200, 700], [1200, 2000]))).toEqual([["flight 2", "w"]]);
    // Round the outside of the landing, and in the well.
    expect(items(wall([-100, -650], [3800, -650]))).toEqual([]);
  });

  it("says not checked, never clear, when a wall's or a column's shape can't be read", () => {
    const model = build([...levels, stair(), across]);
    const damaged = { ...model, elements: { ...model.elements, w: { ...model.elements.w!, thickness: NaN } as BimElement } };
    expect(review(damaged).filter((i) => i.rule === STAIR_BLOCKED_RULE)).toMatchObject([{ status: "unverified", elementIds: ["st", "w"], message: "Stair flight 1 not checked against wall w: its shape can't be read." }]);
    // Lint says so too, whichever of the wall's stored numbers is damaged.
    for (const values of [{ thickness: NaN }, { start: { x: NaN, y: 0 } }]) {
      const broken = { ...model, elements: { ...model.elements, w: { ...model.elements.w!, ...values } as BimElement } };
      expect(review(broken).filter((i) => i.rule === STAIR_BLOCKED_RULE)).toMatchObject([{ status: "unverified", elementIds: ["st", "w"] }]);
      expect(lint(broken, STAIR_BLOCKED_RULE)).toEqual([]);
      expect(lint(broken, BUILDING_CODE_UNVERIFIED_RULE)).toContainEqual(expect.objectContaining({ elementIds: ["st", "w"], subject: `${STAIR_BLOCKED_RULE} flight 1 unverified` }));
    }

    // An imported column kept as a mesh file that isn't loaded: only a box round it is known.
    const type = (entity: string): BimElement => ({
      id: asElementId("piece"), kind: "part_type", version: 0, authoredRev: {},
      definition: partTypeDefinitionSchema.parse({
        familyName: "Piece", typeName: "Piece", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
        geometry: [{ kind: "box", center: [0, 0, 1800], size: [300, 300, 3600] }], symbol: [], tagFields: ["mark"],
        source: { kind: "ifc", entity, typeName: "Piece", boundingBoxGeometry: true },
        ...(entity === "IfcColumn" ? { model: {
          schema: 2, id: "column", planDisplay: "model", referencePlanes: [], symbols: [], types: [], sketches: [], profiles: [],
          features: [{ kind: "imported", id: "body", name: "Body", operation: "join",
            body: { fileId: "file", format: "gltf", contentHash: "sha256:" + "a".repeat(64), mmPerUnit: 1, upAxis: "y" },
            at: { x: 0, y: 0, z: 0 } }],
        } } : {}),
      }),
    });
    const piece: BimElement = { id: asElementId("c"), kind: "part", version: 0, authoredRev: {}, typeId: asElementId("piece"), levelId: asElementId("L1"), position: { x: 2000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "", values: {} };
    const imported = (entity: string) => {
      const plain = build([...levels, stair()]);
      return { ...plain, elements: { ...plain.elements, piece: type(entity), c: piece } };
    };
    expect(review(imported("IfcColumn")).filter((i) => i.rule === STAIR_BLOCKED_RULE)).toMatchObject([{ status: "unverified", elementIds: ["st", "c"] }]);
    expect(lint(imported("IfcColumn"), BUILDING_CODE_UNVERIFIED_RULE)).toContainEqual(expect.objectContaining({ elementIds: ["c", "st"], subject: `${STAIR_BLOCKED_RULE} flight 1 unverified` }));
    // Two of them are one item that names both.
    const two = imported("IfcColumn");
    const pair = { ...two, elements: { ...two.elements, d: { ...piece, id: asElementId("d") } } };
    expect(review(pair).filter((i) => i.rule === STAIR_BLOCKED_RULE)).toMatchObject([{ status: "unverified", elementIds: ["st", "c", "d"], message: "Stair flight 1 not checked against 2 walls and columns whose shapes can't be read, c among them." }]);
    // A plain box is its real shape.
    expect(review(imported("IfcWall"))).toMatchObject([{ status: "fail", elementIds: ["st", "c"], message: expect.stringContaining("blocked by wall c") }]);
  });

  it("follows the wall when it moves off the stair", () => {
    const model = build([...levels, stair(), across]);
    withPackSet(packs, () => {
      const moved = executeCommand(model, { type: "move_elements", ids: [asElementId("w")], delta: { x: 0, y: 3000 } });
      if (!moved.ok) throw new Error(moved.error.message);
      expect(review(moved.model)).toMatchObject([{ status: "pass" }]);
    });
  });
});
