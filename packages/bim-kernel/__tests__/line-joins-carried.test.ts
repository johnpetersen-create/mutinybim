/**
 * An edit keeps every join it can't have changed. The answers carried from
 * revision to revision are compared with ones worked out from nothing after
 * each of many edits, and an edit is shown to solve the same few ends however
 * long the building is.
 */
import { ELEMENT_KIND_POINT, joinLinesNear, lineJoinsOf, organizationOf, phaseStandingOf, type ModelState, type PhaseStanding } from "../src";
import { LINE_JOIN_POINT } from "../src/joins/point";
import { contribute, definePack, PackSet, withPackSet } from "../src/packs";
import { carryRevision } from "../src/revision-carry";
import { Log, twoLevels } from "./a13a-fixtures";

/** Repeatable numbers in [0, 1). */
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Xy = { readonly x: number; readonly y: number };
const wall = (elementId: string, start: Xy, end: Xy, thicknessMm = 200, levelId = "L1") =>
  ({ type: "create_element", kind: "wall", elementId, levelId, placement: { kind: "line", start, end }, size: { thicknessMm, heightMm: 3000 } });
const wallsOf = (m: ModelState) => Object.values(m.elements).filter((el) => el.kind === "wall").map((el) => el.id);
const joinsOf = (elements: ModelState["elements"], standing: PhaseStanding | null = null) =>
  Object.fromEntries(Object.values(elements).filter((el) => el.kind === "wall").map((el) => [el.id, lineJoinsOf(elements, el.id, undefined, standing)]));

it.each([1, 2, 3])("answers as if it had never seen the revision before, whatever the edit (%i)", (seed) => {
  const next = numbers(seed);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const m = twoLevels("joins-carried");
  m.ok({ type: "create_phase", phaseId: "later", name: "Later", after: "phase-existing" });
  m.ok({ type: "create_element_type", typeId: "wide", name: "Wide", forKinds: ["wall"], values: { "join.priority": 900 } });
  // A glazed wall yields to a solid one, so what its material looks like can change who runs through.
  const material = (pattern: string) => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.panel", name: "Panel", category: "finish", color: "#aabbcc", pattern } });
  m.ok(material("glass"));
  m.ok({ type: "create_element_type", typeId: "panel", name: "Panel", forKinds: ["wall"], values: { "material.id": "project.panel" } });
  // Points of a small grid, so walls meet in corners, tees and crossings all the time.
  const at = (): Xy => ({ x: Math.floor(next() * 5) * 3000, y: Math.floor(next() * 4) * 3000 });
  const placementOf = (id: string) => { const el = m.head.elements[id]; return el?.kind === "wall" ? el.placement : null; };
  let made = 0;
  const build = () => {
    const start = at();
    const along = next() < 0.5;
    const by = (1 + Math.floor(next() * 3)) * 3000;
    return wall(`w${made++}`, start, along ? { ...start, x: start.x + by } : { ...start, y: start.y + by }, pick([100, 200, 300]), pick(["L1", "L1", "L2"]));
  };
  for (let i = 0; i < 14; i++) m.ok(build());
  const heads: ModelState[] = [];
  let edits = 0;
  const accepted = new Set<number>();
  for (let i = 0; i < 150; i++) {
    const ids = wallsOf(m.head);
    const id = pick(ids);
    heads.push(m.head);
    const kind = Math.floor(next() * 14);
    const done = [
      () => m.submit(build()),
      () => m.submit({ type: "move_elements", ids: [id], delta: { x: pick([-3000, 0, 40, 3000]), y: pick([-3000, 40, 3000]) } }),
      () => (ids.length > 6 ? m.submit({ type: "delete_elements", ids: [id], policy: "cascade" }) : m.submit(build())),
      () => m.submit({ type: "set_element_thickness", elementIds: [id], thicknessMm: pick([100, 200, 300, 400]) }),
      () => m.submit({ type: "set_element_values", elementIds: [id], values: { [pick(["join.disallow_start", "join.disallow_end"])]: next() < 0.5 } }),
      () => m.submit({ type: "set_element_values", elementIds: [id], values: { "join.priority": pick([1, 500, 1000]) } }),
      () => m.submit({ type: "set_element_phases", ids: [id], phaseCreated: pick(["phase-existing", "later"]) }),
      () => m.submit({ type: "set_element_placement", elementId: id, placement: placementOf(id), heightMm: pick([900, 3000]) }),
      () => m.submit({ type: "set_element_values", elementIds: [id], values: { "material.id": pick(["project.panel", null]) } }),
      () => m.submit({ type: "set_element_type", elementIds: [id], typeId: pick(["wide", "panel"]) }),
      () => m.submit(material(pick(["glass", "concrete"]))),
      () => m.submit({ type: "set_element_values", elementIds: ["wide"], values: { "join.priority": pick([1, 900]) } }),
      () => m.submit({ type: "update_level", levelId: pick(["L1", "L2"]), name: pick(["Ground", "Top", "Roof"]) }),
      // Undo, then go on from there: two revisions made from one.
      () => { m.head = pick(heads.slice(-4)); return { ok: true }; },
    ][kind]?.();
    if (done?.ok) { edits++; accepted.add(kind); }
    const { elements } = m.head;
    // A copy has no revision before it, so everything in it is worked out from nothing.
    const fresh = { ...m.head, elements: { ...elements } };
    // Some revisions are never asked, as when edits come faster than drawings.
    if (next() < 0.7) expect(joinsOf(elements)).toEqual(joinsOf(fresh.elements));
    if (next() < 0.3) {
      const phase = pick(organizationOf(m.head).phases).id;
      const in_ = (model: ModelState) => phaseStandingOf(model, { phaseId: phase } as never);
      expect(joinsOf(elements, in_(m.head))).toEqual(joinsOf(fresh.elements, in_(fresh)));
    }
  }
  expect(edits).toBeGreaterThan(90);
  expect([...accepted].sort((a, b) => a - b)).toEqual([...Array(14).keys()]);
});

it.each([10, 40])("solves only the walls near an edit, in a row of %i rooms", (rooms) => {
  const m: Log = twoLevels("joins-near");
  for (let n = 0; n < rooms; n++) {
    m.ok(wall(`a${n}`, { x: n * 5000, y: 0 }, { x: (n + 1) * 5000, y: 0 }));
    m.ok(wall(`b${n}`, { x: n * 5000, y: 0 }, { x: n * 5000, y: 4000 }));
  }
  const before = joinsOf(m.head.elements);
  const solvedAgain = () => {
    const after = joinsOf(m.head.elements);
    const again = Object.keys(after).filter((id) => after[id] !== before[id]).length;
    Object.assign(before, after);
    return again;
  };
  m.ok({ type: "move_elements", ids: ["b4"], delta: { x: 100, y: 0 } });
  // The wall and those that share a cell with either end of where it was and is.
  expect(solvedAgain()).toBe(7);
  m.ok({ type: "delete_elements", ids: ["b4"], policy: "cascade" });
  expect(solvedAgain()).toBe(2);
  // Nothing that joins changed.
  m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 8000 });
  expect(solvedAgain()).toBe(0);
  // More edits than the index keeps apart.
  for (let i = 0; i < 70; i++) m.ok({ type: "move_elements", ids: ["b7"], delta: { x: 10, y: 0 } });
  expect(solvedAgain()).toBeLessThanOrEqual(7);
});

/** The next revision with these records written, or removed when undefined, as every host makes one. */
function edited(from: ModelState["elements"], records: Readonly<Record<string, object | undefined>>): ModelState["elements"] {
  const to = { ...from, ...records } as Record<string, unknown>;
  for (const [id, el] of Object.entries(records)) if (el === undefined) delete to[id];
  const next = to as ModelState["elements"];
  joinsOf(from);
  carryRevision(from, next, Object.keys(records));
  return next;
}

/** That the joins changed, and are what a model read for the first time would have. */
function rejoined(from: ModelState["elements"], to: ModelState["elements"]) {
  expect(joinsOf(to)).toEqual(joinsOf({ ...to }));
  expect(joinsOf(to)).not.toEqual(joinsOf(from));
}

describe("a join that rests on another record", () => {
  /** Four walls that meet at a crossing, where the thicker pair runs through and the others stop at its faces. */
  const crossing = () => {
    const m = twoLevels("joins-read");
    m.ok(wall("a", { x: 0, y: 0 }, { x: 5000, y: 0 }, 300));
    m.ok(wall("a2", { x: 5000, y: 0 }, { x: 10_000, y: 0 }, 300));
    m.ok(wall("b", { x: 5000, y: 0 }, { x: 5000, y: 5000 }, 200));
    m.ok(wall("b2", { x: 5000, y: -5000 }, { x: 5000, y: 0 }, 200));
    return m;
  };
  const material = (pattern: string) => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.panel", name: "Panel", category: "finish", color: "#aabbcc", pattern } });

  it("follows a project material that turns to glass", () => {
    const m = crossing();
    m.ok(material("concrete"));
    m.ok({ type: "set_element_values", elementIds: ["a", "a2"], values: { "material.id": "project.panel" } });
    const before = m.head.elements;
    joinsOf(before);
    m.ok(material("glass"));
    rejoined(before, m.head.elements);
  });

  it.each([[true, false], [false, false], [true, true], [false, true]])(
    "isolates a late priority read across revisions (old first: %s, distant edit: %s)",
    (oldFirst, distant) => {
      const m = crossing();
      m.ok(material("glass"));
      m.ok({ type: "create_element_type", typeId: "panel", name: "Panel", forKinds: ["wall"], values: { "material.id": "project.panel" } });
      m.ok({ type: "set_element_type", elementIds: ["a", "a2"], typeId: "panel" });
      const from = { ...m.head.elements };
      if (distant) m.ok(wall("far", { x: 40_000, y: 0 }, { x: 50_000, y: 0 }));
      const to = { ...m.head.elements, panel: { ...from.panel, values: {} } } as unknown as ModelState["elements"];
      // The spatial query builds the lines but has no reason to compare priorities.
      expect(joinLinesNear(from, "L1", { x: 5000, y: 0 })).toContain("a");
      carryRevision(from, to, distant ? ["panel", "far"] : ["panel"]);
      // The horizontal pair yields while glazed, then runs through at its full 300 mm width.
      const before = joinsOf({ ...from });
      const after = joinsOf({ ...to });
      expect(before.b).not.toEqual(after.b);
      if (oldFirst) expect(joinsOf(from)).toEqual(before);
      expect(joinsOf(to)).toEqual(after);
      expect(joinsOf(from)).toEqual(before);
    },
  );

  it("follows its type, changed or deleted", () => {
    const m = crossing();
    m.ok({ type: "create_element_type", typeId: "panel", name: "Panel", forKinds: ["wall"], values: { "material.id": "project.panel" } });
    m.ok(material("glass"));
    m.ok({ type: "set_element_type", elementIds: ["a", "a2"], typeId: "panel" });
    const typed = m.head.elements;
    rejoined(typed, edited(typed, { panel: undefined }));
    rejoined(typed, edited(typed, { panel: { ...typed.panel, values: {} } }));
  });

  it("follows the level it names, renamed or deleted", () => {
    const m = crossing();
    // As older models store a wall: its level by name, and no placement.
    const old = (id: string) => ({ ...m.head.elements[id], placement: undefined, partition: { level: "Level 1", zone: "", discipline: "architecture" } });
    const from = edited(m.head.elements, { b: old("b") });
    expect(lineJoinsOf(from, "b")?.cleanups[0].with).toContain("a");
    rejoined(from, edited(from, { L1: { ...from.L1, name: "Ground" } }));
    rejoined(from, edited(from, { L1: undefined }));
  });

  it("follows whatever an add-on's row looks up, and asks again about nothing else", () => {
    const fence = (at: { start: Xy; end: Xy }) => ({ kind: "zz.fence", version: 0, authoredRev: {}, ...at });
    let asked = 0;
    // The second fence runs through once a record is called Fences first, found by its id or by looking at everything.
    const setOf = (named: (elements: ModelState["elements"]) => readonly object[]) => PackSet.create([definePack({ id: "zz", name: "ZZ fences", version: "1.0.0", kernel: "^1.11.0" }, [
      contribute(ELEMENT_KIND_POINT, [{ kind: "zz.fence", label: "Fence", nature: "physical" }]),
      contribute(LINE_JOIN_POINT, [{
        kind: "zz.fence",
        label: "Fence",
        styles: ["butt"],
        line: (el) => ({ ...(el as unknown as { start: Xy; end: Xy }), widthMm: 100, levelId: "L1" as never }),
        priority: (el, elements) => { asked++; return el.id === "f" && named(elements).some((other) => "name" in other && other.name === "Fences first") ? 9 : 1; },
      }]),
    ])]);
    const start = {
      ...twoLevels("joins-fence").head.elements,
      e: { id: "e", ...fence({ start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }) },
      f: { id: "f", ...fence({ start: { x: 5000, y: 0 }, end: { x: 5000, y: 5000 } }) },
    } as unknown as ModelState["elements"];
    const ends = (elements: ModelState["elements"]) => ["e", "f"].map((id) => lineJoinsOf(elements, id));
    for (const [named, again] of [[(all: ModelState["elements"]) => (all.L2 ? [all.L2] : []), 0], [(all: ModelState["elements"]) => Object.values(all), 1]] as const) withPackSet(setOf(named), () => {
      const from = { ...start };
      expect(ends(from)[0]?.cleanups[1].with).toEqual(["f"]);
      const first = { ...from, L2: { ...from.L2, name: "Fences first" } } as unknown as ModelState["elements"];
      carryRevision(from, first, ["L2"]);
      expect(ends(first)).toEqual(ends({ ...first }));
      expect(ends(first)).not.toEqual(ends(from));
      const other = { ...first, note: { id: "note", kind: "zz.note" } } as unknown as ModelState["elements"];
      const before = ends(first);
      asked = 0;
      carryRevision(first, other, ["note"]);
      // Asked again only when it looked at everything, and the same priority keeps the same answers.
      expect(ends(other).map((joins, i) => joins === before[i])).toEqual([true, true]);
      expect(asked).toBe(again);
    });
  });
});
