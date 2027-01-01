/**
 * @jest-environment node
 *
 * A branch could not be put back on a stack at a new height: connect_into and trim both refused an end that already
 * points at the stack, so people trimmed the stack and redrew the branch (#379). The branch now keeps its pieces and
 * only its takeoff changes. What can't be done is refused before anything moves.
 */
import { openEndsOf, planBranchReconnect, validateModel, type Command, type ElementId, type RunFitting, type RunSegment } from "../src";
import { FT, K15Model, LAV, PVC, SAN } from "./k15-fixtures";

const STORM = { id: "sys-storm", kind: "storm" as const, name: "Storm" };
type Route = Extract<Command, { type: "route_run" }>;
const pipe = { type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, system: SAN };
const p = (x: number, y: number, z?: number) => ({ x: x * FT, y: y * FT, ...(z === undefined ? {} : { elevationMm: z * FT }) });
const stack = (idPrefix: string, x: number, y = 0, over: Partial<Route> = {}): Route => ({ ...pipe, idPrefix, size: PVC(4), elevationMm: 0, points: [p(x, y), p(x, y, 20)], ...over });

/** Stack A with two 2 in. branches, 8 ft long at 10 ft and 5 ft; stacks B (further along the first's line) and C (off to the side). */
function site(): K15Model {
  const m = new K15Model();
  m.ok(stack("a", 0)); m.ok(stack("b", 0, -3)); m.ok(stack("c", 10));
  m.ok({ ...pipe, idPrefix: "br", size: PVC(2), elevationMm: 10 * FT, points: [p(0, 0), p(0, 8)], from: { kind: "run_branch", segmentId: "a-s1" } });
  m.ok({ ...pipe, idPrefix: "low", size: PVC(2), elevationMm: 5 * FT, points: [p(0, 0), p(8, 0)], from: { kind: "run_branch", segmentId: "a-s1" } });
  return m;
}
const seg = (m: K15Model, id: string) => m.el(id) as RunSegment;
const fall = (s: RunSegment) => (Math.abs(s.end.z - s.start.z) / Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y)) * 12;
const plan = (m: K15Model, spec: Omit<Parameters<typeof planBranchReconnect>[1], "idPrefix">) => planBranchReconnect(m.head, { ...spec, idPrefix: "re" });
function apply(m: K15Model, spec: Omit<Parameters<typeof planBranchReconnect>[1], "idPrefix">) {
  const r = plan(m, spec);
  if ("refusal" in r) throw new Error(r.refusal);
  for (const command of r.commands) m.ok(command);
  expect(validateModel(m.head)).toEqual([]);
  return r;
}
const refusal = (m: K15Model, spec: Omit<Parameters<typeof planBranchReconnect>[1], "idPrefix">) => {
  const before = m.head;
  const r = plan(m, spec);
  expect(m.head).toBe(before);
  return "refusal" in r ? r.refusal : `planned ${r.commands.length}`;
};

describe("reconnecting a branch to a stack at a new height (#379)", () => {
  it.each([["raises", 14], ["lowers", 7]])("%s it on its own stack, keeping its takeoff and every piece", (_word, height) => {
    const m = site();
    const before = { br: seg(m, "br-s1"), low: seg(m, "low-s1"), stack: seg(m, "a-s1") };
    const r = apply(m, { branch: "br-s1", into: "a-s1", heightMm: height * FT });
    expect(r).toMatchObject({ takeoffId: "br-f1", removedIds: [], addedIds: [], opens: [] });
    expect((m.el("br-f1") as RunFitting).position.z).toBeCloseTo(height * FT, 2);
    expect(fall(seg(m, "br-s1"))).toBeCloseTo(fall(before.br), 6);
    expect(seg(m, "low-s1")).toEqual(before.low);
    expect(seg(m, "a-s1")).toMatchObject({ start: before.stack.start, end: before.stack.end, branches: before.stack.branches });
  });

  it("moves it to another stack at a new height, trimmed or extended along its line, with only the takeoff new", () => {
    const m = site();
    const before = seg(m, "br-s1"), low = seg(m, "low-s1");
    const r = apply(m, { branch: "br-s1", into: "b-s1", heightMm: 13 * FT });
    const after = seg(m, "br-s1");
    expect(r.removedIds).toEqual(["br-f1"]);
    expect(r.addedIds).toEqual([r.takeoffId]);
    expect(r.opens).toEqual([]);
    expect(after.start.x).toBeCloseTo(0, 3);
    expect(after.start.y).toBeCloseTo(-3 * FT, 3);
    expect(after.start.z).toBeCloseTo(13 * FT, 1);
    expect([after.end.x, after.end.y]).toEqual([before.end.x, before.end.y]);
    expect(fall(after)).toBeCloseTo(fall(before), 3);
    // Both ends of the new joint name each other, and the old stack has only its other branch.
    expect(after.links.start).toEqual({ elementId: r.takeoffId, port: "branch" });
    expect((m.el(r.takeoffId) as RunFitting).ports[0]?.link).toEqual({ elementId: "br-s1", port: "start" });
    expect(seg(m, "b-s1").branches).toEqual([r.takeoffId]);
    expect(seg(m, "a-s1").branches).toEqual(["low-f1"]);
    expect(seg(m, "low-s1")).toEqual(low);
  });

  it("joins an open end directly or reconnects at a different height after undo", () => {
    const m = site();
    m.ok({ type: "delete_elements", ids: ["br-f1"], policy: "disconnect", openEnds: "leave" });
    const open = seg(m, "br-s1"), low = seg(m, "low-s1");
    const joined = m.ok({ type: "connect_into", from: [{ elementId: "br-s1", port: "start" }], into: "a-s1", idPrefix: "join" });
    expect(validateModel(m.head)).toEqual([]);
    expect(seg(m, "a-s1").branches).toHaveLength(2);
    expect(seg(m, "br-s1").end).toEqual(open.end);
    expect(fall(seg(m, "br-s1"))).toBeCloseTo(fall(open), 3);
    expect(seg(m, "low-s1")).toEqual(low);
    m.ok({ type: "undo", revision: joined.revision });
    expect(seg(m, "br-s1")).toEqual({ ...open, version: open.version + 2 });
    expect(seg(m, "a-s1").branches).toEqual(["low-f1"]);
    const r = apply(m, { branch: "br-s1", into: "a-s1", heightMm: 12 * FT, end: "start" });
    expect(r.addedIds).toEqual([r.takeoffId]);
    expect(openEndsOf(m.head.elements, { ids: ["br-s1" as ElementId] }).map((e) => e.port)).toEqual(["end"]);
  });

  it("joins a level collector at the collector's height, and takes no other", () => {
    const m = site();
    m.ok({ ...pipe, idPrefix: "col", size: PVC(4), elevationMm: 6 * FT, points: [p(-10, -4), p(10, -4)] });
    expect(refusal(m, { branch: "br-s1", into: "col-s1", heightMm: 9 * FT })).toContain("only a stack takes a branch at any height");
    const r = apply(m, { branch: "br-s1", into: "col-s1" });
    expect(r.byMm).toBeLessThan(0);
    expect(seg(m, "col-s1").branches).toContain(r.takeoffId);
    expect(m.el("br-s1")).toBeDefined();
  });

  it("carries the branch's own branches and stretches an upright piece whose top stays", () => {
    const m = site();
    m.ok(stack("rise", 0, 8, { size: PVC(2), elevationMm: undefined, points: [p(0, 8, 18)], from: { kind: "run_end", elementId: "br-s1", port: "end" }, turnAtStart: true }));
    m.ok({ ...pipe, idPrefix: "sub", size: PVC(2), elevationMm: 10 * FT, points: [p(0, 4), p(4, 4)], from: { kind: "run_branch", segmentId: "br-s1" } });
    const sub = seg(m, "sub-s1"), links = seg(m, "br-s1").links;
    const r = apply(m, { branch: "br-s1", into: "a-s1", heightMm: 12 * FT });
    expect(r.movedIds).toEqual(expect.arrayContaining(["br-s1", "sub-s1"]));
    expect(seg(m, "sub-s1").links).toEqual(sub.links);
    expect(seg(m, "sub-s1").start.z - sub.start.z).toBeCloseTo(r.byMm, 2);
    expect(seg(m, "br-s1").links).toEqual(links);
  });

  it.each([1 / 8, 1 / 4, 0.3])("keeps a fall of %d in. per ft on a 3 in. branch of an odd length", (slope) => {
    const m = site();
    m.ok({ ...pipe, idPrefix: "odd", size: PVC(3), elevationMm: 15 * FT, slopeInPerFt: slope, points: [p(0, 0), p(0, 7.777)], from: { kind: "run_branch", segmentId: "a-s1" } });
    apply(m, { branch: "odd-s1", into: "b-s1", heightMm: 17 * FT });
    expect(fall(seg(m, "odd-s1"))).toBeCloseTo(slope, 4);
  });

  it("leaves the branch's own arm where it was along the branch when it joins another stack", () => {
    const m = site();
    m.ok({ ...pipe, idPrefix: "sub", size: PVC(2), elevationMm: 10 * FT, points: [p(0, 4), p(4, 4)], from: { kind: "run_branch", segmentId: "br-s1" } });
    const sub = seg(m, "sub-s1"), tee = m.el("sub-f1") as RunFitting;
    const r = apply(m, { branch: "br-s1", into: "b-s1", heightMm: 13 * FT });
    expect(seg(m, "sub-s1").start.y).toBeCloseTo(sub.start.y, 2);
    expect(seg(m, "sub-s1").start.z - sub.start.z).toBeCloseTo(r.byMm, 1);
    expect((m.el("sub-f1") as RunFitting).position.y).toBeCloseTo(tee.position.y, 2);
  });

  it("undoes and redoes in the order it was made", () => {
    const m = site();
    const before = m.head.elements;
    const r = plan(m, { branch: "br-s1", into: "b-s1", heightMm: 13 * FT });
    if ("refusal" in r) throw new Error(r.refusal);
    const saved = r.commands.map((command) => m.ok(command));
    const plain = (x: typeof before) => JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(x).map(([id, { version: _v, ...el }]) => [id, el])))) as unknown;
    const after = plain(m.head.elements);
    const undone = [...saved].reverse().map((cs) => m.ok({ type: "undo", revision: cs.revision }));
    expect(plain(m.head.elements)).toEqual(plain(before));
    for (const cs of undone.reverse()) m.ok({ type: "undo", revision: cs.revision });
    expect(plain(m.head.elements)).toEqual(after);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("refuses a height the other branch, the stack's end or nothing at all allows", () => {
    const m = site();
    expect(refusal(m, { branch: "br-s1", into: "a-s1", heightMm: 5.2 * FT })).toContain("overlap");
    expect(refusal(m, { branch: "br-s1", into: "a-s1", heightMm: 25 * FT })).toMatch(/runs into the fitting at the end|doesn't reach|end of/);
    expect(refusal(m, { branch: "br-s1", into: "a-s1", heightMm: (m.el("br-f1") as RunFitting).position.z })).toContain("already joins");
  });

  it("refuses another system, a stack it doesn't point at, and a piece that isn't next to the stack", () => {
    const m = site();
    m.ok(stack("rain", 0, -6, { system: STORM }));
    expect(refusal(m, { branch: "br-s1", into: "rain-s1", heightMm: 12 * FT })).toContain("different systems");
    expect(refusal(m, { branch: "br-s1", into: "c-s1", heightMm: 12 * FT })).toContain("to one side of");
    expect(refusal(m, { branch: "br-f1", into: "a-s1" })).toContain("isn't a straight run piece");
    expect(refusal(m, { branch: "gone", into: "a-s1" })).toContain("isn't a straight run piece");
    expect(refusal(m, { branch: "a-s1", into: "a-s1" })).toContain("can't join itself");
  });

  it("refuses to pull a fixture on the other end", () => {
    const m = new K15Model();
    m.place("lav", LAV, 0, 0, 0, "LAV-1");
    m.ok(stack("riser", 0, 4));
    m.ok({ ...pipe, idPrefix: "arm", size: PVC(1.25), points: [p(0, 4), p(0, 0)], from: { kind: "run_branch", segmentId: "riser-s1" }, to: { kind: "part", partId: "lav", connectorId: "waste" } });
    expect(refusal(m, { branch: "arm-s1", into: "riser-s1", heightMm: 6 * FT })).toContain('would move part "lav"');
    expect(m.part("lav").links?.waste).toBeDefined();
  });

  it("refuses a drain that would fall away from the stack", () => {
    const m = site();
    m.ok({ ...pipe, idPrefix: "away", size: PVC(2), elevationMm: 10 * FT, points: [p(10, 3), p(10, 9)], slopeInPerFt: 0.25 });
    expect(seg(m, "away-s1").end.z).toBeLessThan(seg(m, "away-s1").start.z);
    expect(refusal(m, { branch: "away-s1", into: "c-s1", heightMm: 12 * FT, end: "start" })).toContain("falls away from");
  });
});

it.each(["a-s1", "b-s1"])("keeps the opposite arm on its original double fitting when joining %s", (into) => {
  const m = site();
  m.ok({ ...pipe, idPrefix: "opposite", size: PVC(2), elevationMm: 10 * FT, points: [p(0, 0), p(0, -8)], from: { kind: "run_branch", segmentId: "a-s1" } });
  const other = seg(m, "opposite-s1");
  expect(other.links.start?.elementId).toBe("br-f1");
  const r = apply(m, { branch: "br-s1", into, heightMm: 14 * FT });
  expect(seg(m, "opposite-s1")).toEqual(other);
  expect(r.opens).toEqual([expect.objectContaining({ elementId: "br-f1", port: "branch" })]);
  expect(seg(m, into).branches).toContain(r.takeoffId);
  expect(r.takeoffId).not.toBe("br-f1");
});
