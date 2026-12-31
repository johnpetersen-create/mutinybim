/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// Two people change one element from the same revision. The second save may not quietly replace the first (as #2195 did for values).
import { commandSchema, planCommit, validateModel, withUpgradePolicy, type Changeset, type ModelState } from "../src";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRailing, railingPath } from "@permitzip/bim-pack-architecture";
import { twoLevels } from "./a13a-fixtures";

installFirstPartyAddOns();

type Raw = { readonly type: string } & Readonly<Record<string, unknown>>;
const drawn = (x: number, y: number) => ({ kind: "line", start: { x, y: 0 }, end: { x, y } });
const line = (x: number, y: number) => ({ ...drawn(x, y), levelId: "L1", startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" });

const ring = (dx: number) => [{ x: dx, y: 20000 }, { x: dx + 5000, y: 20000 }, { x: dx + 5000, y: 24000 }, { x: dx, y: 24000 }];
const area = (dx: number, more: object = {}) => ({ kind: "area", levelId: "L2", outline: ring(dx), offsetMm: 0, vertical: "bottom", ...more });
const run = (x: number, length: number) => ({ kind: "line", levelId: "L1", start: { x, y: 12000 }, end: { x: x + length, y: 12000 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" });
const hole = [{ x: 1000, y: 21000 }, { x: 2000, y: 21000 }, { x: 2000, y: 22000 }, { x: 1000, y: 22000 }];

function office() {
  const m = twoLevels("edit-race");
  for (const [id, thicknessMm] of [["type-a", undefined], ["type-b", undefined], ["thick", 300]] as const) {
    m.ok({ type: "create_element_type", typeId: id, name: id, forKinds: ["wall"], ...(thicknessMm ? { size: { thicknessMm } } : {}) });
  }
  m.ok({ type: "create_element", elementId: "g", kind: "grid", levelId: "L1", placement: drawn(0, 9000) });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: drawn(0, 6000) });
  m.ok({ type: "create_element", elementId: "b", kind: "beam", levelId: "L1", size: { widthMm: 100, depthMm: 300 }, placement: drawn(3000, 6000) });
  // A beam that takes its type: a section chosen on the type, or a type that names one, resizes the beam.
  for (const id of ["plain-beam", "steel-beam"]) m.ok({ type: "create_element_type", typeId: id, name: id, forKinds: ["beam"], ...(id === "steel-beam" ? { values: { "struct.section": "W18X35" } } : {}) });
  m.ok({ type: "create_element", elementId: "tb", kind: "beam", levelId: "L1", typeId: "plain-beam", size: { widthMm: 100, depthMm: 300 }, placement: drawn(4000, 6000) });
  m.ok({ type: "create_element", elementId: "c", kind: "column", levelId: "L1", size: { widthMm: 300, depthMm: 300, heightMm: 3000 }, placement: { kind: "point", position: { x: 9000, y: 0 } } });
  // Kinds an add-on defines keep their place in fields of their own, not in a core placement.
  m.ok({ type: "create_element", elementId: "roof", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: ring(0) } });
  m.ok({ type: "create_element", elementId: "stair", kind: "architecture.stair", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 12000 }, end: { x: 4000, y: 12000 } } });
  m.ok({ type: "create_element", elementId: "rail", kind: "architecture.railing", levelId: "L1", placement: drawn(12000, 5000) });
  return m;
}

/** Everyone's saves, one after another, as the model server takes them. */
class Server {
  readonly log: Changeset[];
  constructor(public head: ModelState, log: readonly Changeset[]) { this.log = [...log]; }
  save(name: string, command: Raw, from: number = this.head.revision) {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, this.log.filter((cs) => cs.revision > from), {
      idempotencyKey: `${name}-${this.log.length}-${from}`, baseRevision: from, actor: { id: name, name, kind: "human" }, command: commandSchema.parse(command) }, () => "2026-12-30T12:00:00.000Z", this.log));
    if (d.ok) { this.head = d.model; this.log.push(d.changeset); }
    return d;
  }
}
const open = () => { const m = office(); return new Server(m.head, m.log); };
const content = (s: Server, id: string) => { const { version: _v, authoredRev: _a, ...rest } = s.head.elements[id] ?? {} as never; return rest; };

const thickness = (thicknessMm: number) => ({ type: "set_element_thickness", elementIds: ["w"], thicknessMm });
const typed = (typeId: string | null) => ({ type: "set_element_type", elementIds: ["w"], typeId });
const classed = (classId: string | null) => ({ type: "set_element_class", elementIds: ["w"], classId });
const depth = (more: object, id = "b") => ({ type: "set_beam_depth", elementIds: [id], ...more });
const beamTyped = (typeId: string) => ({ type: "set_element_type", elementIds: ["tb"], typeId });
const placed = (elementId: string, placement: object | null, more: object = {}) => ({ type: "set_element_placement", elementId, placement, ...more });
const column = (x: number) => placed("c", { kind: "point", levelId: "L1", position: { x, y: 0 }, offsetMm: 0, rotationDeg: 0 });

const valued = (id: string, values: object) => ({ type: "set_element_values", elementIds: [id], values });
const railPath = (value: string | null) => valued("rail", { "architecture.railing_path": value });

const RACES: [string, string, Raw, Raw][] = [
  ["a grid line's place", "g", placed("g", line(2000, 9000)), placed("g", line(5000, 9000))],
  ["a wall's place", "w", placed("w", line(2000, 6000)), placed("w", line(5000, 6000))],
  ["a column's place", "c", column(2000), column(5000)],
  ["a wall's height", "w", placed("w", line(0, 6000), { heightMm: 2700 }), placed("w", line(0, 6000), { heightMm: 3300 })],
  ["a wall's thickness", "w", thickness(150), thickness(300)],
  ["a wall's type", "w", typed("type-a"), typed("type-b")],
  ["a type chosen and then cleared", "w", typed("type-a"), typed(null)],
  ["a wall's class", "w", classed("arch.wall"), classed("gen.building_element")],
  ["a beam's depth", "b", depth({ depthMm: 400 }), depth({ depthMm: 500 })],
  ["a thickness, and a type that brings its own", "w", thickness(150), typed("thick")],
  ["a roof's place", "roof", placed("roof", area(1000)), placed("roof", area(2000))],
  ["a hole in a roof, and a new place for it", "roof", placed("roof", area(0, { holes: [hole] })), placed("roof", area(2000))],
  ["a stair's place", "stair", placed("stair", run(1000, 4000)), placed("stair", run(2000, 4000))],
  ["a stair turned about its foot, and a new place for it", "stair", placed("stair", { ...run(0, 0), end: { x: 0, y: 18000 } }), placed("stair", run(-400, 4400))],
  ["a railing's place", "rail", placed("rail", line(13000, 5000)), placed("rail", line(14000, 5000))],
  ["a railing's place, and a path typed for it", "rail", placed("rail", line(13000, 5000)), railPath("12000,0;5000,0")],
  ["a path typed for a railing, and a new place for it", "rail", railPath("12000,0;15000,0;15000,4000"), placed("rail", line(13000, 5000))],
  ["a beam's depth, and a section that brings its own", "b", depth({ depthMm: 400 }), valued("b", { "struct.section": "W18X35" })],
  ["a beam's depth, and a type whose section brings its own", "tb", depth({ depthMm: 400 }, "tb"), beamTyped("steel-beam")],
  ["a beam's depth, and a section chosen on its type", "tb", depth({ depthMm: 400 }, "tb"), valued("plain-beam", { "struct.section": "W18X35" })],
  ["a wall's end, and a new place for the wall", "w", { type: "move_line_end", elementId: "w", end: "end", to: { x: 0, y: 7000 } }, placed("w", line(0, 5000))],
];

describe.each(RACES)("%s, changed two ways", (_what, id, first, second) => {
  it("keeps the first and tells the second who", () => {
    const s = open(), from = s.head.revision;
    expect(s.save("Ann", first, from).ok).toBe(true);
    const kept = content(s, id), late = s.save("Ben", second, from);
    if (late.ok) throw new Error("the second save replaced the first");
    expect([late.error.code, late.conflict?.withActor.name]).toEqual(["conflict", "Ann"]);
    expect(late.error.message).toMatch(/^Ann changed/);
    expect(content(s, id)).toEqual(kept);
  });

  it("goes through once the second person has seen the first", () => {
    const s = open();
    expect([s.save("Ann", first).ok, s.save("Ben", second).ok]).toEqual([true, true]);
  });

  it("is undone and redone", () => {
    const s = open(), was = content(s, id);
    const done = s.save("Ann", first), now = content(s, id);
    if (!done.ok) throw new Error(done.error.message);
    const undone = s.save("Ann", { type: "undo", revision: done.changeset.revision });
    expect([undone.ok, content(s, id)]).toEqual([true, was]);
    expect(s.save("Ann", { type: "undo", revision: s.head.revision }).ok).toBe(true);
    expect([content(s, id), validateModel(s.head)]).toEqual([now, []]);
  });
});

// A wall end already where you want it is refused as nothing to move, race or not.
it.each(RACES.filter(([, , first]) => first.type !== "move_line_end"))("%s: the same choice twice still saves", (_what, _id, first) => {
  const s = open(), from = s.head.revision;
  expect([s.save("Ann", first, from).ok, s.save("Ben", first, from).ok]).toEqual([true, true]);
});

it("different fields of one element still both save", () => {
  const s = open(), from = s.head.revision;
  const moved = placed("w", line(2000, 6000));
  expect([thickness(150), typed("type-a"), classed("arch.wall"), moved, { type: "set_element_values", elementIds: ["w"], values: { note: "seen" } }].map((c, i) => s.save(`p${i}`, c, from).ok)).toEqual([true, true, true, true, true]);
  expect(content(s, "w")).toMatchObject({ thickness: 150, typeId: "type-a", classId: "arch.wall", start: { x: 2000, y: 0 }, values: { note: "seen" } });
  expect([s.save("Ann", depth({ depthMm: 400 }), from).ok, s.save("Ben", depth({ measured: "square" }), from).ok]).toEqual([true, true]);
  expect(content(s, "b")).toMatchObject({ depthMm: 400, depthMeasured: "square" });
});

it("a moved roof and its other values both save, and one person's quick second move does", () => {
  const s = open(), from = s.head.revision;
  const note = { type: "set_element_values", elementIds: ["roof"], values: { note: "seen" } };
  expect([s.save("Ann", placed("roof", area(1000)), from).ok, s.save("Ben", note, from).ok, s.save("Ann", placed("roof", area(3000)), from).ok]).toEqual([true, true, true]);
  expect(content(s, "roof")).toMatchObject({ outline: ring(3000), values: { note: "seen" } });
});

it("a moved railing stays where it was put when a path typed before the move arrives", () => {
  const at = (s: Server) => { const rail = asRailing(s.head.elements.rail as never); if (!rail) throw new Error("no railing"); return railingPath(rail); };
  const s = open(), from = s.head.revision;
  // Other values, and clearing a path the railing doesn't have, change nothing about its place.
  expect([s.save("Ann", placed("rail", line(13000, 5000)), from).ok, s.save("Ben", valued("rail", { note: "seen" }), from).ok, s.save("Ben", railPath(null), from).ok]).toEqual([true, true, true]);
  expect(s.save("Ben", railPath("12000,0;5000,0"), from).ok).toBe(false);
  expect(at(s)[0]).toEqual({ x: 13000, y: 0 });
  expect(s.save("Ben", railPath("12000,0;5000,0")).ok).toBe(true);
  expect(at(s)[0]).toEqual({ x: 12000, y: 0 });
});

it("a section chosen on a type still reaches the beams nobody else has sized", () => {
  const s = open(), from = s.head.revision;
  const section = valued("plain-beam", { "struct.section": "W18X35" });
  // A change to another beam, and another value of this one, are not in the way.
  expect([s.save("Ann", depth({ depthMm: 400 }), from).ok, s.save("Ann", valued("tb", { note: "seen" }), from).ok, s.save("Ben", section, from).ok]).toEqual([true, true, true]);
  expect(content(s, "b")).toMatchObject({ depthMm: 400 });
  expect(content(s, "tb")).not.toMatchObject({ depthMm: 300 });
});

it("a depth sent by someone who hadn't seen a section chosen on the beam's type changes nothing", () => {
  const s = open(), from = s.head.revision;
  expect(s.save("Ann", valued("plain-beam", { "struct.section": "W18X35" }), from).ok).toBe(true);
  const kept = content(s, "tb");
  expect(s.save("Ben", depth({ depthMm: 400 }, "tb"), from).ok).toBe(false);
  expect(content(s, "tb")).toEqual(kept);
});
