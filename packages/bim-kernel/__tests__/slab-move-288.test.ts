// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Moving an existing slab (#288): the slab, its holes and its turned-down
 * edges shift as one, by the same id and with the same quantities; what
 * stands on it follows; a move that would strand something is refused.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, builtinPartType, commandSchema, planCommit, executeCommand, hostState, readSlabEdgeThickenings, validateModel, withUpgradePolicy,
  type Command, type ModelState, type PartInstance, type Revision, type RunFitting, type Slab, type Wall,
} from "../src";
import { measuredPlanRings } from "../src/placement/plan-rings";

installFirstPartyAddOns();
const FT = 304.8;
const rect = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

const run = (m: ModelState, c: unknown) => withUpgradePolicy(() => true, () => executeCommand(m, c as Command));
const ok = (m: ModelState, c: unknown): ModelState => {
  const r = run(m, c);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const refusal = (m: ModelState, c: unknown): string => {
  const r = run(m, c);
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
};
const slabOf = (m: ModelState, id = "s") => m.elements[id] as Slab;
const partOf = (m: ModelState, id: string) => m.elements[id] as PartInstance;
const move = (x: number, y: number, dzMm?: number, ids = ["s"]) => ({ type: "move_elements", ids, delta: { x, y }, ...(dzMm !== undefined ? { dzMm } : {}) });

const empty: ModelState = { modelId: "slab-move", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** A 12 x 8 m slab on Level 2 with one hole and a turned-down south edge. */
function base(): ModelState {
  let m = ok(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = ok(m, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
  m = ok(m, { type: "create_element", elementId: "s", kind: "slab", levelId: "L2", placement: { kind: "area", outline: rect(0, 0, 12000, 8000), holes: [rect(8000, 2000, 10000, 4000)] }, size: { thicknessMm: 200 }, values: { mark: "S-1" } });
  return ok(m, { type: "set_slab_edge_thickening", slabId: "s", thickeningId: "t1", thickening: { edge: 0, widthMm: 300, depthMm: 400 } });
}

const FAN = builtinPartType("builtin:rtu-5-ton@1")!;
function withUnit(m: ModelState): ModelState {
  const placed = ok(m, { type: "place_part", partId: "rtu", typeId: FAN.id, partType: FAN.definition, levelId: "L2", position: { x: 3000, y: 4000 }, mark: "RTU-1", host: { kind: "slab", elementId: "s" } });
  expect(hostState(placed, partOf(placed, "rtu")).status).toBe("seated");
  return placed;
}
const wallUnder = (m: ModelState, extra: object = {}) =>
  ok(m, { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 1000, y: 1000 }, end: { x: 5000, y: 1000 } }, size: { thicknessMm: 150 }, topSurface: { to: "structure" }, ...extra });

describe("moving a slab across", () => {
  it("shifts the outline, holes and turned-down edges alike, by the same id", () => {
    const m = base();
    const before = slabOf(m);
    const r = run(m, move(1500, -700));
    if (!r.ok) throw new Error(r.error.message);
    const after = slabOf(r.model);
    expect(r.changedIds).toEqual(["s"]);
    expect(r.removedIds).toEqual([]);
    expect(after.outline).toEqual(rect(1500, -700, 13500, 7300));
    if (after.placement?.kind !== "area" || before.placement?.kind !== "area") throw new Error("no area");
    // The kernel keeps a hole clockwise, so compare it with where it was.
    expect(after.placement.holes).toEqual(before.placement.holes!.map((h) => h.map((p) => ({ x: p.x + 1500, y: p.y - 700 }))));
    expect(after.placement).toMatchObject({ levelId: "L2", offsetMm: before.placement.offsetMm });
    expect({ thickness: after.thickness, values: after.values }).toEqual({ thickness: before.thickness, values: before.values });
    const edges = readSlabEdgeThickenings(after);
    expect(edges.dormant).toEqual([]);
    expect(edges.volumeM3).toBeCloseTo(readSlabEdgeThickenings(before).volumeM3, 9);
    expect(validateModel(r.model)).toEqual([]);
  });

  it("keeps area and volume, and comes back exactly", () => {
    const m = base();
    const there = ok(m, move(1234.567, 89.1));
    // 12 x 8 m less the 2 x 2 m hole, 200 mm thick.
    for (const model of [m, there]) {
      const net = measuredPlanRings(slabOf(model))!.netAreaMm2;
      expect(net / 1e6).toBeCloseTo(92, 6);
      expect((net * slabOf(model).thickness) / 1e9).toBeCloseTo(18.4, 6);
    }
    const back = slabOf(ok(there, move(-1234.567, -89.1)));
    expect(back.outline).toEqual(slabOf(m).outline);
    expect(back.placement).toEqual(slabOf(m).placement);
  });

  it("takes the equipment standing on it, once, even when that is selected too", () => {
    const m = withUnit(base());
    for (const ids of [["s"], ["s", "rtu"], ["rtu", "s"]]) {
      const after = ok(m, move(1000, 500, undefined, ids));
      expect(partOf(after, "rtu").position).toEqual({ x: 4000, y: 4500 });
      expect(partOf(after, "rtu").host).toEqual({ kind: "slab", elementId: "s" });
      expect(hostState(after, partOf(after, "rtu")).status).toBe("seated");
    }
  });
});

describe("moving a slab up and down", () => {
  it("changes only its height and carries what stands on it", () => {
    const m = withUnit(base());
    const after = ok(m, move(0, 0, 150));
    expect(slabOf(after).outline).toEqual(slabOf(m).outline);
    expect(slabOf(after).placement).toEqual({ ...slabOf(m).placement, offsetMm: 150 });
    expect(partOf(after, "rtu").offsetMm).toBe(partOf(m, "rtu").offsetMm + 150);
    expect(hostState(after, partOf(after, "rtu")).status).toBe("seated");
    expect(slabOf(ok(after, move(0, 0, -150))).placement).toEqual(slabOf(m).placement);
  });

  it("moves across and up in one edit", () => {
    const after = ok(withUnit(base()), move(600, 0, 90));
    expect(slabOf(after).placement).toMatchObject({ offsetMm: 90 });
    expect(slabOf(after).outline[0]).toEqual({ x: 600, y: 0 });
    expect(partOf(after, "rtu").position.x).toBe(3600);
    expect(hostState(after, partOf(after, "rtu")).status).toBe("seated");
  });

  it("measures a wall that runs up to the slab again", () => {
    const m = wallUnder(base());
    expect((m.elements.w as Wall).height).toBe(3800);
    expect((ok(m, move(0, 0, 200)).elements.w as Wall).height).toBe(4000);
    expect((ok(m, move(0, 0, -300)).elements.w as Wall).height).toBe(3500);
  });
});

describe("moves that are refused, with nothing changed", () => {
  it("one that would leave a wall without the slab it runs up to", () => {
    const m = wallUnder(base());
    // Still over the wall: allowed.
    expect((ok(m, move(500, 0)).elements.w as Wall).height).toBe(3800);
    const why = refusal(m, move(20000, 0));
    expect(why).toMatch(/S-1 would leave wall w without the surface it is tied to/);
    expect(why).toMatch(/Move the wall too/);
    // Moving the two together is the way to do it.
    const both = ok(m, move(20000, 0, undefined, ["s", "w"]));
    expect((both.elements.w as Wall).height).toBe(3800);
  });

  it("one that would bring the slab down onto the wall's own base", () => {
    expect(refusal(wallUnder(base()), move(0, 0, -3900))).toMatch(/wall w/);
  });

  it("a locked slab, and a rise that would resize a locked wall", () => {
    const m = wallUnder(base());
    const lock = (id: string) => ok(m, { type: "lock_elements", elementIds: [id], state: "coordinated", reason: "Agreed with the GC" });
    expect(refusal(lock("s"), move(100, 0))).toMatch(/locked/i);
    expect(refusal(lock("w"), move(0, 0, 100))).toMatch(/locked/i);
    // The locked wall isn't resized by a move across, so that goes through.
    expect(slabOf(ok(lock("w"), move(100, 0))).outline[0]).toEqual({ x: 100, y: 0 });
  });

  it("a wall asked to rise: it has no height of its own to change", () => {
    expect(refusal(wallUnder(base()), move(0, 0, 100, ["s", "w"]))).toMatch(/has no height of its own/);
  });
});

describe("runs and old slabs", () => {
  it("carries a connected duct with the equipment", () => {
    let m = withUnit(base());
    m = ok(m, { type: "route_run", idPrefix: "d", levelId: "L2", domain: "duct", size: { shape: "rect", width: 508, height: 508 }, system: { id: "sa", kind: "supply_air", name: "SA" }, from: { kind: "part", partId: "rtu", connectorId: FAN.definition.connectors.find((c) => c.systemKind === "supply_air")!.id }, elevationMm: -1500, points: [{ x: 3000 + 20 * FT, y: 4000 }] });
    // The elbow under the unit's supply, and the duct dropping from it.
    const elbowId = partOf(m, "rtu").links!.supply!.elementId;
    const elbowAt = (model: ModelState) => (model.elements[elbowId] as RunFitting).position;
    const across = ok(m, move(300, 0));
    expect(partOf(across, "rtu").links).toEqual(partOf(m, "rtu").links);
    expect(elbowAt(across).x - elbowAt(m).x).toBeCloseTo(300, 3);
    const after = ok(m, move(0, 0, 200));
    expect(elbowAt(after).z - elbowAt(m).z).toBeCloseTo(200, 3);
    expect(validateModel(across)).toEqual([]);
    expect(validateModel(after)).toEqual([]);
  });

  it("moves a slab saved without a placement, on its level", () => {
    const m = base();
    const { placement: _p, edgeThickenings: _e, ...flat } = slabOf(m);
    const old = { ...m, elements: { ...m.elements, s: { ...flat, partition: { ...flat.partition, level: "Level 2" } } } } as ModelState;
    const across = slabOf(ok(old, move(100, 200)));
    expect(across.placement).toBeUndefined();
    expect(across.outline).toEqual(rect(100, 200, 12100, 8200));
    expect(slabOf(ok(old, move(0, 0, 50))).placement).toMatchObject({ kind: "area", levelId: "L2", offsetMm: 50 });
  });
});

it.each(["plan", "height"])("prevents a stale second %s move from shifting the slab twice", (axis) => {
  const start = base();
  const across = move(100, 0);
  const up = move(0, 0, 100);
  const commit = (id: string, command: ReturnType<typeof move>) => ({
    actor: { id, name: id, kind: "human" as const }, baseRevision: start.revision,
    idempotencyKey: id, command: commandSchema.parse(command),
  });
  withUpgradePolicy(() => true, () => {
    const command = axis === "plan" ? across : up;
    const first = planCommit(start, [], commit("first", command));
    if (!first.ok) throw new Error(first.error.message);
    const stale = planCommit(first.model, [first.changeset], commit("second", command));
    expect(stale.ok ? "moved again" : stale.conflict?.reason).toBe("competing_authored_value");
    const other = planCommit(first.model, [first.changeset], commit("third", axis === "plan" ? up : across));
    if (!other.ok) throw new Error(other.error.message);
    expect(slabOf(other.model).outline[0]?.x).toBe(100);
    expect(slabOf(other.model).placement).toMatchObject({ offsetMm: 100 });
  });
});
