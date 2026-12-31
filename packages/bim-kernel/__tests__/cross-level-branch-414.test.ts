/**
 * @jest-environment node
 *
 * A branch on one level joined to a trunk on another, where they really meet (#414). Heights are stored above each run's
 * own level, and a branch used to be refused for that alone. Nothing moves and no run changes level: the branch
 * fitting is stored with its trunk, in the trunk's heights.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { frameShiftMm, planConnectInto, validateModel, type Command, type RunSegment } from "../src";
import { FT, K15Model, PVC, SAN } from "./k15-fixtures";

installFirstPartyAddOns();

const CHW = { id: "sys-chw", kind: "chilled_water_supply" as const, name: "Chilled Water Supply" };
const at = (xFt: number, yFt: number, zFt?: number) => ({ x: xFt * FT, y: yFt * FT, ...(zFt === undefined ? {} : { elevationMm: zFt * FT }) });
const EIGHTH = 0.125;
const LEVELS = { "lvl-1": 0, "lvl-b1": -12, "lvl-b2": -24 } as const;
type LevelId = keyof typeof LEVELS;

/** A trunk 40 ft long along y, its high end `worldFt` above the project's zero, filed on `level`. */
function trunkOn(level: LevelId, worldFt: number, system: typeof SAN | typeof CHW = SAN): K15Model {
  const m = new K15Model();
  m.ok({ type: "create_level", levelId: "lvl-b1", name: "B1", elevationMm: LEVELS["lvl-b1"] * FT });
  m.ok({ type: "create_level", levelId: "lvl-b2", name: "B2", elevationMm: LEVELS["lvl-b2"] * FT });
  m.ok({ type: "route_run", idPrefix: "trunk", levelId: level, domain: "pipe", size: PVC(4), system, elevationMm: (worldFt - LEVELS[level]) * FT, ...(system === SAN ? { slopeInPerFt: EIGHTH } : {}), points: [at(0, -20), at(0, 20)] });
  return m;
}
const world = (m: K15Model, s: RunSegment, end: "start" | "end") => s[end].z + frameShiftMm(m.head.elements, s.levelId, "lvl-1");
/** A branch filed on `level`, square into the middle of the trunk, `worldFt` above the project's zero where it meets it. */
const branch = (level: LevelId, worldFt: number, more: object = {}): Command => ({
  type: "route_run", idPrefix: "br", levelId: level, domain: "pipe", size: PVC(4), system: SAN, elevationMm: (worldFt - LEVELS[level]) * FT, slopeInPerFt: EIGHTH,
  from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [at(0, 0), at(12, -12)], ...more,
} as Command);
/** The trunk's own height at its middle: 20 ft of fall from its high end. */
const middle = (worldFt: number) => worldFt - (20 * EIGHTH) / 12;

describe.each([["lvl-b1", "lvl-b2"], ["lvl-b2", "lvl-b1"], ["lvl-1", "lvl-b2"]] as const)("a branch on %s into a trunk on %s", (own, other) => {
  const HIGH = -14;
  const joined = () => {
    const m = trunkOn(other, HIGH);
    const trunk = m.seg("trunk-s1");
    const saved = m.ok(branch(own, middle(HIGH)));
    return { m, trunk, saved };
  };

  it("joins where they meet, each still on its own level, the fitting with the trunk", () => {
    const { m, trunk } = joined();
    const br = m.seg("br-s1");
    expect(br.levelId).toBe(own);
    const { branches, ...rest } = m.seg("trunk-s1");
    expect(rest).toMatchObject({ levelId: other, start: trunk.start, end: trunk.end });
    const [tap] = m.takeoffsOn("trunk-s1");
    expect(branches).toEqual([tap?.id]);
    expect(tap?.levelId).toBe(other);
    expect(tap?.partition?.level).toBe(trunk.partition?.level);
    expect(tap?.position.z).toBeCloseTo((trunk.start.z + trunk.end.z) / 2, 1);
    // One true height at the joint, measured from either floor.
    expect(world(m, br, "start")).toBeCloseTo((tap?.ports[0]?.position.z ?? 0) + LEVELS[other] * FT, 2);
    // And it falls into the trunk.
    expect(br.end.z - br.start.z).toBeCloseTo((Math.hypot(br.end.x - br.start.x, br.end.y - br.start.y) / FT) * EIGHTH * 25.4, 1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("is one step to undo and redo", () => {
    const { m, trunk, saved } = joined();
    const after = JSON.stringify([m.seg("trunk-s1").branches, m.seg("br-s1").start]);
    const undone = m.ok({ type: "undo", revision: saved.revision });
    expect(m.seg("trunk-s1").branches).toEqual(trunk.branches);
    expect(m.segs("br")).toEqual([]);
    m.ok({ type: "undo", revision: undone.revision });
    expect(JSON.stringify([m.seg("trunk-s1").branches, m.seg("br-s1").start])).toBe(after);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("matches the same branch drawn on the trunk's level, in true heights", () => {
    const { m } = joined();
    const same = trunkOn(other, HIGH);
    same.ok(branch(other, middle(HIGH)));
    for (const end of ["start", "end"] as const) expect(world(m, m.seg("br-s1"), end)).toBeCloseTo(world(same, same.seg("br-s1"), end), 2);
    expect(m.takeoffsOn("trunk-s1")[0]).toMatchObject({ family: same.takeoffsOn("trunk-s1")[0]?.family, position: same.takeoffsOn("trunk-s1")[0]?.position });
  });

  // Each edit after the join gives what it gives when both are filed on one level.
  it.each([
    ["the trunk moves aside", { type: "drag_run", elementId: "trunk-s1", delta: { x: -300, y: 0, z: 0 } }],
    ["the branch gets steeper", { type: "set_slope", segmentId: "br-s1", inPerFt: 0.25 }],
    ["the trunk gets steeper", { type: "set_slope", segmentId: "trunk-s1", inPerFt: 0.25 }],
    ["the branch is resized", { type: "set_pipe_sizes", idPrefix: "sz", systemId: SAN.id, sizes: [{ segmentId: "br-s1", nominalIn: 3 }] }],
    ["the trunk is resized", { type: "set_pipe_sizes", idPrefix: "sz", systemId: SAN.id, sizes: [{ segmentId: "trunk-s1", nominalIn: 6 }] }],
    ["the trunk is split beside it", { type: "split_run", segmentId: "trunk-s1", atMm: 30 * FT, idPrefix: "cut" }],
    ["the trunk and its fitting are deleted", { type: "delete_elements", ids: ["trunk-s1", "br-f1"] }],
    ["the branch is deleted", { type: "delete_elements", ids: ["br-s1"] }],
  ])("edits as a same-level join does: %s", (_what, edit) => {
    const { m } = joined();
    const same = trunkOn(other, HIGH);
    same.ok(branch(other, middle(HIGH)));
    const outcome = (model: K15Model) => {
      const d = model.submit(edit as unknown as Command);
      return d.ok
        ? [...model.segs().map((x) => [x.id, x.start.x, x.start.y, world(model, x, "start"), x.end.x, x.end.y, world(model, x, "end"), Object.keys(x.links)]), ...model.fits().map((f) => [f.id, f.family, f.position.x, f.position.y, f.position.z + LEVELS[f.levelId as LevelId] * FT])].map((row) => row.map((v) => (typeof v === "number" ? Math.round(v * 10) / 10 + 0 : v)))
        : d.error.message;
    };
    expect(outcome(m)).toEqual(outcome(same));
    expect(validateModel(m.head)).toEqual(validateModel(same.head));
  });

  it("still refuses what doesn't meet, naming the trunk's true height from the branch's level", () => {
    const m = trunkOn(other, HIGH);
    expect(m.refused(branch(own, middle(HIGH) + 3))).toMatch(/A branch leaves .* sideways at its height/);
    // The same number above the wrong floor is 12 ft or more away.
    expect(m.refused(branch(own, middle(HIGH), { elevationMm: (middle(HIGH) - LEVELS[other]) * FT }))).toMatch(/sideways at its height/);
    expect(m.refused(branch(own, middle(HIGH), { system: CHW, slopeInPerFt: undefined }))).toMatch(/is on .*; branch it on that system/);
    expect(m.refused(branch(own, middle(HIGH), { size: PVC(6) }))).not.toBe("");
    expect(m.refused(branch(own, middle(HIGH), { points: [at(0, 19.9), at(12, 7.9)] }))).not.toBe("");
  });
});

it("ends on a trunk of another level as well as starting from one", () => {
  const m = trunkOn("lvl-b2", -14, CHW);
  m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-b1", domain: "pipe", size: PVC(2), system: CHW, elevationMm: -2 * FT, points: [at(12, 0), at(0, 0)], to: { kind: "run_branch", segmentId: "trunk-s1" } });
  expect(m.seg("br-s1").levelId).toBe("lvl-b1");
  expect(m.takeoffsOn("trunk-s1")[0]?.levelId).toBe("lvl-b2");
  expect(validateModel(m.head)).toEqual([]);
});

it("rises and drops with a level trunk of another floor, and the joint holds", () => {
  const m = trunkOn("lvl-b2", -14, CHW);
  m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-b1", domain: "pipe", size: PVC(2), system: CHW, points: [at(0, 0), at(12, 0)], from: { kind: "run_branch", segmentId: "trunk-s1" } });
  // With no height given the branch takes the trunk's, as measured from its own floor.
  expect(m.seg("br-s1").start.z).toBeCloseTo(-2 * FT, 1);
  m.ok({ type: "drag_run", elementId: "trunk-s1", delta: { x: 0, y: 0, z: -200 } });
  expect(world(m, m.seg("trunk-s1"), "start")).toBeCloseTo(-14 * FT - 200, 1);
  expect(world(m, m.seg("br-s1"), "start")).toBeCloseTo(-14 * FT - 200, 1);
  expect(validateModel(m.head)).toEqual([]);
});

it("takes an open end dragged onto a trunk of another floor, at the trunk's true height", () => {
  const m = trunkOn("lvl-b2", -14, CHW);
  m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-b1", domain: "pipe", size: PVC(2), system: CHW, elevationMm: -2 * FT, points: [at(20, 0), at(6, 0)] });
  m.ok({ type: "stretch_to_side", from: { elementId: "br-s1", port: "end" }, onto: "trunk-s1", idPrefix: "on" });
  // One straight piece: nothing rises or drops to a height that only looks different.
  expect(m.segs("on")).toHaveLength(1);
  expect(m.takeoffsOn("trunk-s1")[0]?.levelId).toBe("lvl-b2");
  expect(validateModel(m.head)).toEqual([]);
});

describe("connect into, by name, across levels", () => {
  /** A branch on B1 whose open end faces the B2 trunk from 6 ft away, `rise` ft above it. */
  const ends = (rise: number) => {
    const m = trunkOn("lvl-b2", -14, CHW);
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-b1", domain: "pipe", size: PVC(2), system: CHW, elevationMm: (-2 + rise) * FT, points: [at(20, 0), at(6, 0)] });
    return { m, from: { elementId: "br-s1", port: "end" } };
  };

  it.each([0, 2, -2])("joins an end %s ft above the trunk without moving either pipe", (rise) => {
    const { m, from } = ends(rise);
    const [trunk, br] = [m.seg("trunk-s1"), m.seg("br-s1")];
    m.ok({ type: "connect_into", from: [from], into: "trunk-s1", idPrefix: "join" } as unknown as Command);
    expect(m.seg("trunk-s1")).toMatchObject({ levelId: "lvl-b2", start: trunk.start, end: trunk.end });
    expect(m.seg("br-s1")).toMatchObject({ levelId: "lvl-b1", start: br.start, end: br.end });
    expect(m.takeoffsOn("trunk-s1")).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("keeps nearest to the end's own level", () => {
    const { m, from } = ends(0);
    expect(JSON.stringify(planConnectInto(m.head, { from: [from], into: "nearest", idPrefix: "join" } as never))).toMatch(/No run of the same system is within/);
  });
});
