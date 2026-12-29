/**
 * @jest-environment node
 *
 * Extending a sloped pipe by a free end keeps its grade (#280). A level drag of the end used to keep
 * the end's old height, so a drain at its least grade went flatter and the slope check refused it.
 */
import { DEFAULT_SETTINGS, dragLimit, executeCommand, slopeInPerFt, withUpgradePolicy, type Command, type ModelState, type RunPoint, type RunSegment } from "../src";

const FT = 304.8;
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * 25.4, material: "pvc" as const });

function commit(model: ModelState, command: Command): ModelState {
  const r = executeCommand(model, command, { actorId: "slope-280" });
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}
const seg = (m: ModelState, id: string): RunSegment => {
  const el = m.elements[id];
  if (el?.kind !== "run_segment") throw new Error(id);
  return el;
};
const empty = commit({ modelId: "slope-280", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
/** A 4 in. drain 20 ft long, falling west to east at its least grade, 1/8 in. per ft. */
const drain = (points = [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }], capEnd = false): ModelState =>
  commit(empty, { type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -3 * FT, system: SAN, points, slopeInPerFt: 0.125, ...(capEnd ? { capEnd: true } : {}) });
const drag = (grip: "start" | "end", x: number, z = 0, y = 0): Command => ({ type: "drag_run", elementId: "d-s1", grip, delta: { x, y, z } });

describe("extending a sloped pipe by a free end", () => {
  const m = drain();
  const before = seg(m, "d-s1");
  // 1/8 in. per ft over 10 ft is 1.25 in.
  const FALL = 1.25 * 25.4;

  it.each<[string, "start" | "end", number, (s: RunSegment) => RunPoint, number]>([
    ["downstream: the end drops", "end", 10 * FT, (s) => s.end, -FALL],
    ["upstream: the start rises", "start", -10 * FT, (s) => s.start, FALL],
    ["shortened downstream: the end rises", "end", -10 * FT, (s) => s.end, FALL],
  ])("%s", (_, grip, x, at, dz) => {
    const after = seg(commit(m, drag(grip, x)), "d-s1");
    expect(slopeInPerFt(after)).toBeCloseTo(0.125, 3);
    expect(at(after).x - at(before).x).toBeCloseTo(x, 2);
    expect(at(after).z - at(before).z).toBeCloseTo(dz, 1);
    expect(grip === "end" ? after.start : after.end).toEqual(grip === "end" ? before.start : before.end);
  });

  it("many small pulls add up to the same grade", () => {
    let model = m;
    for (let i = 0; i < 20; i++) model = commit(model, drag("end", 0.5 * FT));
    expect(slopeInPerFt(seg(model, "d-s1"))).toBeCloseTo(0.125, 3);
  });

  it("a sideways pull moves the pipe across without lowering either end", () => {
    const moved = seg(commit(m, drag("end", 0, 0, 15 * FT)), "d-s1");
    expect(moved.start).toEqual({ ...before.start, y: 15 * FT });
    expect(moved.end).toEqual({ ...before.end, y: 15 * FT });
  });

  it("a long pull keeps a small sideways shift at both ends", () => {
    const moved = seg(commit(m, drag("end", 10 * FT, 0, 3)), "d-s1");
    expect(moved.start).toEqual({ ...before.start, y: 3 });
    expect(moved.end).toMatchObject({ x: 30 * FT, y: 3 });
    expect(moved.end.z).toBeCloseTo(before.end.z - FALL, 4);
  });

  it("a rounded fall on a start extension leaves hosted cleanouts in place", () => {
    const short = drain([{ x: 0, y: 0 }, { x: 2005, y: 0 }]);
    const hosted = commit(short, { type: "place_run_accessory", accessoryId: "co", segmentId: "d-s1", atMm: 1000, family: "dwv.cleanout_wye" });
    const original = hosted.elements.co;
    if (original?.kind !== "run_fitting") throw new Error("missing cleanout");
    const next = commit(hosted, drag("start", -6015));
    const moved = seg(next, "d-s1");
    expect(moved.end).toEqual(seg(hosted, "d-s1").end);
    expect(moved.start.z - moved.end.z).toBeCloseTo(83.542, 4);
    expect(next.elements.co).toMatchObject({ position: original.position });
    const restored = commit(next, drag("start", 6015));
    expect(restored.elements.co).toMatchObject({ position: original.position, host: original.host });
  });

  it("a rounded minimum fall is not magnified into a flatter drain", () => {
    const short = drain([{ x: 0, y: 0 }, { x: 2005, y: 0 }]);
    const longer = seg(commit(short, drag("end", 6015)), "d-s1");
    expect(longer.start).toEqual(seg(short, "d-s1").start);
    expect(longer.end.x).toBe(8020);
    expect(longer.start.z - longer.end.z).toBeCloseTo(83.542, 4);
  });

  it("returning to the original span restores the original height", () => {
    let model = m;
    for (let i = 0; i < 10; i++) model = commit(commit(model, drag("end", 100)), drag("end", -100));
    expect(seg(model, "d-s1").end).toEqual(before.end);
  });

  it("the drag limit allows the whole pull", () => {
    expect(dragLimit(m, drag("end", 10 * FT) as Parameters<typeof dragLimit>[1])).toMatchObject({ fraction: 1, binding: null });
  });

  it("replaying the accepted drag keeps an explicit rise below the coordinate grid", () => {
    const command = { type: "drag_run", elementId: "d-s1", grip: "end", delta: { x: -150, y: 0, z: 0.0001 } } as const;
    const intended = seg(commit(m, command), "d-s1");
    expect(intended.end.z).toBe(before.end.z);
    const limit = dragLimit(m, command);
    expect(limit.fraction).toBe(1);
    if (!limit.accepted) throw new Error("expected a replayable drag");
    const replay = seg(commit(m, { ...command, delta: limit.accepted }), "d-s1");
    expect(replay.end).toEqual(intended.end);
    expect(replay.start).toEqual(intended.start);
  });

  it("a cap on the end moves with it", () => {
    const capped = drain(undefined, true);
    const cap = Object.values(capped.elements).find((el) => el.kind === "run_fitting" && el.fittingType === "cap")!;
    const next = commit(capped, drag("end", 10 * FT));
    expect(slopeInPerFt(seg(next, "d-s1"))).toBeCloseTo(0.125, 3);
    expect(next.elements[cap.id]).toMatchObject({ position: seg(next, "d-s1").end });
  });

  it("keeps a specified level displacement when matching an inline connector", () => {
    const next = commit(m, {
      type: "drag_run", elementId: "d-s1", grip: "end", exactDelta: true, delta: { x: -150, y: 0, z: 0 },
    });
    // The far end absorbs the perpendicular movement to preserve the pipe grade.
    expect(slopeInPerFt(seg(next, "d-s1"))).toBeCloseTo(0.125, 3);
    expect(seg(next, "d-s1").end).toEqual({ ...before.end, x: before.end.x - 150 });
  });

  it("a height given with the pull is used as given", () => {
    expect(seg(commit(m, drag("end", 10 * FT, -4 * FALL)), "d-s1").end.z).toBeCloseTo(before.end.z - 4 * FALL, 2);
  });

  it("a level pipe stays level", () => {
    const water = commit(empty, { type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "copper" }, elevationMm: 2600, system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }] });
    expect(seg(commit(water, drag("end", 1000)), "d-s1").end.z).toBe(2600);
  });
});

describe("a connected end", () => {
  // Into an elbow, then 20 ft north.
  const m = drain([{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }]);

  it("is left to what it joins: the elbow and the pipe beyond move level, as before", () => {
    const next = commit(m, drag("end", 10 * FT));
    expect(seg(next, "d-s2").start.z).toBe(seg(m, "d-s2").start.z);
    expect(slopeInPerFt(seg(next, "d-s2"))).toBeCloseTo(0.125, 3);
  });
  it("its free end still extends at grade", () => {
    const next = commit(m, drag("start", -10 * FT));
    expect(slopeInPerFt(seg(next, "d-s1"))).toBeCloseTo(0.125, 3);
    expect(seg(next, "d-s2")).toEqual(seg(m, "d-s2"));
  });
});

describe("drag_run in a mixed-version session", () => {
  const m = drain();
  const shorten = { type: "drag_run", elementId: "d-s1", grip: "end", delta: { x: -FT, y: 0, z: 0 } } as const;
  const legacy = (feature: string) => feature !== "routing:drag_grade";
  it("keeps a legacy writer's zero rise exact, including in a preview", () => {
    const before = seg(m, "d-s1").end;
    const old = withUpgradePolicy(legacy, () => commit(m, shorten));
    expect(seg(old, "d-s1").end.z).toBe(before.z);
    const modern = withUpgradePolicy(legacy, () => commit(m, shorten), () => true);
    expect(seg(modern, "d-s1").end.z).toBeCloseTo(before.z + 3.175, 3);
  });

  it.each([true, false])("does not offer an unsupported exactDelta=%s through the drag limit", (exactDelta) => {
    const command = { ...shorten, exactDelta };
    const result = withUpgradePolicy(legacy, () => executeCommand(m, command));
    if (result.ok) throw new Error("expected an unsupported option");
    const limit = withUpgradePolicy(legacy, () => dragLimit(m, command));
    expect(limit).toEqual({ accepted: null, fraction: 0, binding: result.error, flipsAt: null });
    expect(withUpgradePolicy(legacy, () => dragLimit(m, command), () => true).fraction).toBe(1);
  });

  it("withholds the explicit key from an older server even inside a batch", () => {
    const cmd = { ...shorten, exactDelta: true };
    const result = withUpgradePolicy(legacy, () => executeCommand(m, { type: "batch_edits", commands: [cmd] }));
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/server.*exactDelta/) } });
    const exact = withUpgradePolicy(() => true, () => commit(m, cmd));
    expect(seg(exact, "d-s1").end.z).toBe(seg(m, "d-s1").end.z);
  });
});
