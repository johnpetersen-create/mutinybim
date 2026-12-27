/**
 * A view of one phase joins and cuts walls only by what stands in that phase.
 * Before, a wall built later still broke the face of the wall it would tee
 * into, opened the corners it would meet, and a door not built yet was already
 * a hole. Each phase is compared with a model that never held the other work,
 * so these don't depend on how a join is drawn.
 */
import {
  asElementId, drawView, lineJoinsOf, organizationOf, phaseStandingOf,
  type BimElement, type DisplayContext, type ModelState, type PhaseStanding, type Primitive,
} from "../src";
import { elementSolid, viewSolid3d } from "../src/drawing/solids";
import { sightlineVisibility } from "../src/sightline";
import { hostVoidsOf, planGapsOf } from "../src/hosting/voids";
import { element, Log, twoLevels } from "./a13a-fixtures";

const EXISTING = "phase-existing";
const DEMO = "phase-demo";
const NEW = "phase-new";

type Xy = readonly [number, number];
interface Piece { readonly id: string; readonly created?: string; readonly demolished?: string; readonly line?: readonly [Xy, Xy]; readonly mm?: number; readonly door?: { readonly host: string; readonly s: number } }

/** An existing building with a wing and a partition to demolish, and a partition, a door and an addition to build. */
const RENOVATION: readonly Piece[] = [
  { id: "south", line: [[0, 0], [12000, 0]], created: EXISTING },
  { id: "east", line: [[12000, 0], [12000, 7000]], created: EXISTING },
  { id: "north", line: [[12000, 7000], [0, 7000]], created: EXISTING },
  { id: "west", line: [[0, 7000], [0, 0]], created: EXISTING },
  { id: "old-partition", line: [[8000, 0], [8000, 7000]], mm: 200, created: EXISTING, demolished: DEMO },
  { id: "stub", line: [[8000, 3500], [12000, 3500]], mm: 200, created: EXISTING },
  { id: "wing-s", line: [[0, 0], [-3000, 0]], created: EXISTING, demolished: DEMO },
  { id: "wing-w", line: [[-3000, 0], [-3000, 7000]], created: EXISTING, demolished: DEMO },
  { id: "wing-n", line: [[-3000, 7000], [0, 7000]], created: EXISTING, demolished: DEMO },
  { id: "new-partition", line: [[4000, 0], [4000, 7000]], mm: 200, created: NEW },
  { id: "add-s", line: [[12000, 0], [16000, 0]], created: NEW },
  { id: "add-e", line: [[16000, 0], [16000, 7000]], created: NEW },
  { id: "add-n", line: [[16000, 7000], [12000, 7000]], created: NEW },
  { id: "door-old", door: { host: "south", s: 6000 }, created: EXISTING },
  { id: "door-gone", door: { host: "north", s: 6000 }, created: EXISTING, demolished: DEMO },
  { id: "door-new", door: { host: "south", s: 2000 }, created: NEW },
];

function build(pieces: readonly Piece[], phased = true): Log {
  const m = twoLevels("phase-joins");
  m.ok({ type: "create_phase", phaseId: DEMO, name: "Demolition", after: EXISTING });
  for (const p of pieces) {
    if (p.line) {
      const [a, b] = p.line;
      m.ok({ type: "create_element", kind: "wall", elementId: p.id, levelId: "L1", placement: { kind: "line", start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] } }, size: { thicknessMm: p.mm ?? 300, heightMm: 3000 } });
    } else if (p.door) {
      m.ok({ type: "create_hosted", elementId: p.id, kind: "opening", openingType: "door", hostId: p.door.host, s: p.door.s, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    }
    if (phased && p.created) m.ok({ type: "set_element_phases", ids: [p.id], phaseCreated: p.created, ...(p.demolished ? { phaseDemolished: p.demolished } : {}) });
  }
  return m;
}

const without = (gone: (p: Piece) => boolean) => build(RENOVATION.filter((p) => !gone(p)));
const later = (p: Piece) => p.created === NEW;
const demolished = (p: Piece) => p.demolished !== undefined;

const VIEWS = {
  plan: { viewType: "floor_plan", props: {} },
  // Along the south wall, from outside: its doors in elevation, the walls behind it beyond.
  elevation: { viewType: "elevation", props: { section: { start: { x: -4000, y: -2000 }, end: { x: 17000, y: -2000 }, direction: 1, depthMm: 12000 } } },
  // Through the south wall's own length, cutting it where the new door goes.
  section: { viewType: "section", props: { section: { start: { x: -4000, y: 0 }, end: { x: 17000, y: 0 }, direction: 1, depthMm: 9000 } } },
  iso: { viewType: "three_d", props: {} },
} as const;

function drawn(m: Log, kind: keyof typeof VIEWS, phaseId: string, phaseFilterId = "pf-all"): Primitive[] {
  const head = m.head;
  m.ok({
    type: "create_view", viewId: "v", name: "Phase view", viewType: VIEWS[kind].viewType, crop: { min: { x: -5000, y: -5000 }, max: { x: 18000, y: 9000 } },
    props: { ...(kind === "section" || kind === "elevation" ? {} : { level: "Level 1" }), scale: 100, phaseId, phaseFilterId, ...VIEWS[kind].props },
  });
  const view = element(m.head, "v");
  if (view.kind !== "view") throw new Error("not a view");
  const prims: Primitive[] = [];
  drawView(prims, [], m.head, view, { center: { x: 200, y: 200 }, size: { x: 400, y: 400 }, scale: 100, modelCenter: { x: 6000, y: 2000 } });
  m.head = head;
  expect(prims.length).toBeGreaterThan(20);
  return prims;
}

const at = (m: ModelState, ctx: DisplayContext): PhaseStanding => phaseStandingOf(m, ctx);
const joins = (m: ModelState, id: string, ctx: DisplayContext) => lineJoinsOf(m.elements, id, undefined, at(m, ctx));
/** Line primitives of one dash look, as rounded paper segments. */
const lines = (prims: readonly Primitive[], dashed: boolean) =>
  prims.flatMap((p) => (p.kind === "line" && (p.dash !== undefined && p.dash.length > 0) === dashed ? [p] : []));

describe("a view draws the joins and cuts of its own phase", () => {
  it.each(Object.keys(VIEWS) as (keyof typeof VIEWS)[])("%s: later work leaves no trace in an earlier phase", (kind) => {
    expect(drawn(build(RENOVATION), kind, EXISTING)).toEqual(drawn(without(later), kind, EXISTING));
    expect(drawn(build(RENOVATION), kind, DEMO)).toEqual(drawn(without(later), kind, DEMO));
  });

  it.each(Object.keys(VIEWS) as (keyof typeof VIEWS)[])("%s: work demolished earlier leaves no trace later", (kind) => {
    expect(drawn(build(RENOVATION), kind, NEW)).toEqual(drawn(without(demolished), kind, NEW));
  });

  it("a phase filter that hides demolished or new work draws the walls whole without it", () => {
    expect(drawn(build(RENOVATION), "plan", DEMO, "pf-complete")).toEqual(drawn(without((p) => later(p) || demolished(p)), "plan", DEMO, "pf-complete"));
    expect(drawn(build(RENOVATION), "plan", NEW, "pf-existing-demo")).toEqual(drawn(without((p) => later(p) || demolished(p)), "plan", NEW, "pf-existing-demo"));
  });

  it("a filter that hides existing work still stops new walls on it", () => {
    const m = build(RENOVATION).head;
    expect(joins(m, "new-partition", { phaseId: NEW, phaseFilterId: "pf-new" })?.faces).toEqual(joins(m, "new-partition", { phaseId: NEW })?.faces);
    expect(joins(m, "new-partition", { phaseId: NEW })?.faces).toEqual({ startLeft: 150, startRight: 150, endLeft: 6850, endRight: 6850 });
  });
});

describe("demolition reads against the walls that stay", () => {
  const demo: DisplayContext = { phaseId: DEMO };

  it("walls that stay join each other as if the demolished ones were gone", () => {
    const m = build(RENOVATION).head;
    const left = without((p) => later(p) || demolished(p)).head;
    for (const id of ["south", "east", "north", "west"]) expect(joins(m, id, demo)?.outline).toEqual(joins(left, id, demo)?.outline);
    const solid = lines(drawn(build(RENOVATION), "plan", DEMO), false);
    // The north wall's inside face runs unbroken past the demolished partition, from its door to the east corner (paper mm).
    const y = 200 - (6850 - 2000) / 100;
    expect(solid.some((l) => Math.abs(l.a.y - y) < 0.01 && Math.abs(l.b.y - y) < 0.01 && Math.min(l.a.x, l.b.x) < 200 + 19 && Math.max(l.a.x, l.b.x) > 200 + 58)).toBe(true);
  });

  it("a demolished wall stops on the face of the one that stays", () => {
    const m = build(RENOVATION).head;
    expect(joins(m, "old-partition", demo)?.faces).toEqual({ startLeft: 150, startRight: 150, endLeft: 6850, endRight: 6850 });
    // In line with one wall of a corner that stays, it stops on the other one.
    expect(joins(m, "wing-s", demo)?.faces).toMatchObject({ startLeft: 150, startRight: 150 });
    // Two demolished walls still meet at their corner.
    expect(joins(m, "wing-s", demo)?.cleanups[1]).toMatchObject({ style: "miter", with: ["wing-w"] });
  });

  it("an end only demolished work meets is closed on it", () => {
    const stub = joins(build(RENOVATION).head, "stub", demo);
    expect(stub?.cleanups[0]).toMatchObject({ style: "free", with: [] });
    expect(stub?.faces).toMatchObject({ startLeft: 100, startRight: 100 });
    const corner = build([
      { id: "stays", line: [[0, 0], [4000, 0]], created: EXISTING },
      { id: "goes", line: [[4000, 0], [4000, 3000]], created: EXISTING, demolished: DEMO },
    ]).head;
    expect(joins(corner, "stays", demo)?.faces).toMatchObject({ endLeft: 4150, endRight: 4150 });
    expect(joins(corner, "goes", demo)?.faces).toMatchObject({ startLeft: 150, startRight: 150 });
    // Once it is gone the wall ends where it was drawn to.
    expect(joins(corner, "stays", { phaseId: NEW })?.faces).toMatchObject({ endLeft: 4000, endRight: 4000 });
  });

  it("new work ignores what its own phase demolishes, and the other way round", () => {
    const m = build([
      { id: "old", line: [[0, 0], [4000, 0]], created: EXISTING, demolished: NEW },
      { id: "new", line: [[2000, 0], [2000, 3000]], created: NEW },
    ]).head;
    expect(joins(m, "new", { phaseId: NEW })?.cleanups[0].with).toEqual([]);
    expect(joins(m, "old", { phaseId: NEW })?.cleanups.map((c) => c.style)).toEqual(["free", "free"]);
  });
});

describe("hosted openings", () => {
  const m = build(RENOVATION).head;
  const cutters = (host: string, ctx: DisplayContext) => hostVoidsOf(m.elements, host, at(m, ctx)).map((v) => v.elementId);

  it.each([
    [EXISTING, "pf-all", ["door-old"], ["door-gone"]],
    // The demolished door is still drawn, dashed, in its hole.
    [DEMO, "pf-all", ["door-old"], ["door-gone"]],
    [DEMO, "pf-complete", ["door-old"], []],
    [NEW, "pf-all", ["door-new", "door-old"], []],
    [NEW, "pf-existing-demo", ["door-old"], []],
  ])("%s with %s", (phaseId, phaseFilterId, south, north) => {
    expect(cutters("south", { phaseId, phaseFilterId })).toEqual(south);
    expect(cutters("north", { phaseId, phaseFilterId })).toEqual(north);
    expect(planGapsOf(m.elements, "south", undefined, at(m, { phaseId, phaseFilterId }))).toHaveLength(south.length);
  });

  it("a body is cut by its phase's doors, and is whole without them", () => {
    const pieces = (id: string, ctx: DisplayContext) => elementSolid(m, element(m, id), 0, "display", at(m, ctx))?.pieces.length;
    // One door leaves the wall in three blocks: each side of it and over it.
    expect(pieces("south", { phaseId: EXISTING })).toBe(3);
    expect(pieces("south", { phaseId: NEW })).toBe(5);
    expect(viewSolid3d(m, element(m, "north"), 0, at(m, { phaseId: NEW }))?.pieces).toHaveLength(1);
  });

  it("no one sees through a door that is not built yet", () => {
    const pieces: Piece[] = [
      { id: "wall", line: [[0, 0], [6000, 0]] },
      { id: "door", door: { host: "wall", s: 3000 }, created: "phase-later" },
      { id: "target", line: [[2700, 3000], [3300, 3000]] },
    ];
    const log = twoLevels("sight");
    log.ok({ type: "create_phase", phaseId: "phase-later", name: "Later" });
    log.head = { ...log.head, elements: { ...log.head.elements, ...Object.fromEntries(Object.entries(build(pieces, false).head.elements).filter(([id]) => pieces.some((p) => p.id === id))) } };
    const seen = () => sightlineVisibility(log.head, { eye: { x: 3000, y: -3000, z: 1500 }, targets: [asElementId("target")] }).targets[0]?.visibleSamples ?? 0;
    expect(seen()).toBeGreaterThan(0);
    log.ok({ type: "set_element_phases", ids: ["door"], phaseCreated: "phase-later" });
    expect(seen()).toBe(0);
  });
});

describe("models without phased work, and edits", () => {
  it("shares the plain joins when the phase tells no walls apart", () => {
    const plain = build(RENOVATION, false).head;
    const kept = build(RENOVATION.filter((p) => !demolished(p))).head;
    for (const m of [plain, kept]) for (const id of ["south", "west", "new-partition"]) expect(joins(m, id, { phaseId: NEW })).toBe(lineJoinsOf(m.elements, id));
  });

  it("reads the joins again when a wall changes phase, a phase moves, or a wall moves", () => {
    const m = build(RENOVATION);
    const southBreaks = () => joins(m.head, "east", { phaseId: EXISTING })?.cleanups[0].with;
    expect(southBreaks()).toEqual(["south"]);
    m.ok({ type: "set_element_phases", ids: ["add-s"], phaseCreated: EXISTING });
    expect(southBreaks()).toEqual(["add-s", "south"]);
    m.ok({ type: "set_element_phases", ids: ["add-s"], phaseCreated: NEW });
    expect(southBreaks()).toEqual(["south"]);

    // Phase order is not a wall edit, so the join index is shared by both revisions.
    const inDemo = () => joins(m.head, "new-partition", { phaseId: DEMO })?.cleanups[0].with;
    m.ok({ type: "create_phase", phaseId: "phase-fit-out", name: "Fit-out" });
    m.ok({ type: "set_element_phases", ids: ["south"], phaseCreated: "phase-fit-out" });
    expect(inDemo()).toEqual([]);
    m.ok({ type: "update_phase", phaseId: "phase-fit-out", after: EXISTING });
    expect(organizationOf(m.head).phases.map((p) => p.id).indexOf("phase-fit-out")).toBe(1);
    expect(inDemo()).toEqual(["south"]);
  });

  it("keeps a wall's stored joins the same whichever phase was asked for first", () => {
    const a = build(RENOVATION).head;
    const b = build(RENOVATION).head;
    const all = (m: ModelState, order: readonly string[]) => Object.fromEntries(order.map((phaseId) => [phaseId, (Object.values(m.elements) as BimElement[]).filter((e) => e.kind === "wall").map((e) => joins(m, e.id, { phaseId })?.faces)]));
    expect(all(a, [EXISTING, DEMO, NEW])).toEqual(all(b, [NEW, DEMO, EXISTING]));
  });
});
