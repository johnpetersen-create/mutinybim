/**
 * @jest-environment node
 *
 * What the wiring in a model turns on and off, read from its circuits and
 * switch legs: the same answer the outage report gives, and nothing the model
 * doesn't say.
 */
import { asElementId, draftElements, EffectGraph, EffectIndex, effectLinksOf, effectReads, EffectRun, elementsOfKind, freezeElements, UsableIndex, walkUseSchema, withUpgradePolicy, type PartTypeDefinition, type Room } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ELECTRICAL_EFFECTS, ELECTRICAL_PACK, outageFrom } from "@permitzip/bim-pack-electrical";
import { Building, loadType } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const LEG = "electrical.switch_leg";
const switchType = (familyName: string): PartTypeDefinition => ({ ...loadType("Switch", "electrical_device", 1), familyName });

/** A run whose handles are turned by where they are. */
class Turned extends EffectRun {
  constructor(readonly of: EffectGraph) { super(of); }
  turn(elementId: string, on: boolean, position?: number) {
    const found = this.of.handle(elementId, position);
    if (!found) throw new Error(`nothing to turn on ${elementId}`);
    this.put(found.node, on);
  }
}

function graphOf(b: Building, change: Record<string, Room> = {}) {
  const elements = { ...b.head.elements, ...change };
  return { elements, graph: new EffectGraph(effectReads(ELECTRICAL_EFFECTS, elements)) };
}

function lit(run: EffectRun, ...ids: string[]) {
  return ids.map((id) => run.isRunning(id));
}

describe("circuits", () => {
  function station() {
    const b = new Building();
    b.place("mdp", "switchboard", { panel_name: "MDP" }, "mdp");
    b.place("h1", "panel480", { panel_name: "H1" }, "h1", { x: 2000, y: 0 });
    b.ok({ type: "create_service_link", linkId: "f-h1", sourceId: "mdp", positions: [1, 3, 5], members: [{ elementId: "h1" }] });
    for (const [i, id] of ["lt1", "lt2", "lt3", "spare"].entries()) b.place(id, "light", { voltage: 277, load_va: 40 }, id, { x: 4000 + i * 1000, y: 0 });
    b.ok({ type: "create_service_link", linkId: "c-1", sourceId: "h1", positions: [7], members: [{ elementId: "lt1" }, { elementId: "lt2" }], description: "Office lighting" });
    b.ok({ type: "create_service_link", linkId: "c-2", sourceId: "h1", positions: [9], members: [{ elementId: "lt3" }] });
    return b;
  }

  it("turns off what a circuit feeds, by its own number", () => {
    const { graph } = graphOf(station());
    const run = new Turned(graph);
    expect(graph.handlesOf("h1").filter((h) => h.positions).map((h) => [h.name, h.positions, h.note])).toEqual([["Circuit 7", [7], "Office lighting"], ["Circuit 9", [9], undefined]]);
    run.turn("h1", false, 7);
    expect(lit(run, "lt1", "lt2", "lt3")).toEqual([false, false, true]);
    expect([run.without("lt1"), run.because("lt1")]).toEqual(["No power", ["H1-7"]]);
    // It is on no circuit, so nothing is said about it.
    expect([run.isRunning("spare"), run.isSupplied("spare")]).toEqual([null, true]);
  });

  it("calls a circuit by its place, so what people say of it never holds the link's own id", () => {
    const b = station();
    const long = "c".repeat(199);
    b.place("more", "light", { voltage: 277, load_va: 40 });
    for (const [i, elementId] of ["spare", "more"].entries()) b.ok({ type: "create_service_link", linkId: `${long}${i}`, sourceId: "h1", positions: [11 + 2 * i], members: [{ elementId }] });
    const uses = withPackSet(PackSet.create([ELECTRICAL_PACK]), () => effectLinksOf(b.head.elements)).uses.usesOf("h1").map((use) => use.id);
    expect(uses.every((use) => walkUseSchema.safeParse(use).success)).toBe(true);
    expect(uses).toEqual(expect.arrayContaining(["way:11", "way:13"]));
    expect(new Set(uses).size).toBe(uses.length);
  });

  it("carries on down through a panel, as the outage report does", () => {
    const { elements, graph } = graphOf(station());
    const outage = outageFrom(elements, { linkId: asElementId("f-h1") });
    const run = new Turned(graph);
    run.turn("mdp", false, 3);
    const lost = [...(outage?.lost ?? []), ...(outage?.equipmentDown ?? [])].map((p) => p.id);
    expect(elementsOfKind(elements, "part").map((p) => p.id).filter((id) => !run.isSupplied(id)).sort()).toEqual([...lost].sort());
    expect(run.isSupplied("mdp")).toBe(true);
  });
});

it("asks again only about the circuits and legs an edit touched", () => {
  withPackSet(PackSet.create([ELECTRICAL_PACK]), () => {
    const b = new Building();
    b.place("p1", "panel480", { panel_name: "P1" }, "p1");
    b.place("seat", "mech1", {}, "seat", { x: 8000, y: 0 });
    for (let c = 1; c <= 9; c++) {
      b.ok({ type: "place_part", partId: `s${c}`, typeId: "type-s", partType: switchType("Switch, single pole"), levelId: "lvl-1", position: { x: c * 1000, y: 0 }, mark: `s${c}`, values: { voltage: 277, [LEG]: `z${c}` } });
      b.place(`lt${c}`, "light", { voltage: 277, load_va: 40, [LEG]: `z${c}` }, `lt${c}`, { x: c * 1000, y: 500 });
      b.ok({ type: "create_service_link", linkId: `c${c}`, sourceId: "p1", positions: [c * 2 - 1], members: [{ elementId: `s${c}` }, { elementId: `lt${c}` }] });
    }
    const [uses, index] = [new UsableIndex(), new EffectIndex()];
    let elements = freezeElements({ ...b.head.elements });
    const edit = (id: string, values: Record<string, string> = {}) => {
      const next = draftElements(elements);
      const was = next[asElementId(id)];
      if (was?.kind === "part") next[was.id] = { ...was, version: was.version + 1, values: { ...was.values, ...values } };
      elements = freezeElements(next);
      uses.read(elements);
      return [index.read(elements, uses) === null, index.asked];
    };
    edit("none");
    // Each add-on may know something about a part, so both are asked about it, and about nothing else.
    expect(edit("seat")).toEqual([true, 2]);
    edit("lt3", { [LEG]: "z4" });
    // The light by both, its circuit, and the legs it left and joined.
    expect(index.asked).toBe(5);
    const run = new Turned(index.graph);
    run.turn("s4", false);
    // It is on another circuit than the only switch for its letter, so that switch doesn't work it.
    expect([lit(run, "lt3", "lt4"), index.graph.unstated.length]).toEqual([[true, false], 1]);
  });
});

describe("switch legs", () => {
  const room = (id: string, x0: number, x1: number): Room => ({
    id: asElementId(id), version: 1, authoredRev: {}, partition: { level: "lvl-1", zone: "Z1", discipline: "architecture" }, kind: "room", number: id, name: id, areaSqM: 10,
    outline: [{ x: x0, y: -2000 }, { x: x1, y: -2000 }, { x: x1, y: 2000 }, { x: x0, y: 2000 }],
  });
  function legs(...switches: readonly (readonly [id: string, family: string, x: number])[]) {
    const b = new Building();
    for (const [id, family, x] of switches) {
      b.ok({ type: "place_part", partId: id, typeId: `type-${family}`, partType: switchType(family), levelId: "lvl-1", position: { x, y: 0 }, mark: id, values: { voltage: 277, [LEG]: "a" } });
    }
    b.place("lt1", "light", { voltage: 277, load_va: 40, [LEG]: "a" }, "lt1", { x: 1000, y: 0 });
    b.place("lt2", "light", { voltage: 277, load_va: 40, [LEG]: "a" }, "lt2", { x: 6000, y: 0 });
    b.place("night", "light", { voltage: 277, load_va: 40, [LEG]: "a", "electrical.control_emergency_mode": "unswitched" }, "night", { x: 1500, y: 0 });
    b.place("other", "light", { voltage: 277, load_va: 40, [LEG]: "b" }, "other", { x: 1500, y: 500 });
    return b;
  }

  it("works every light on its leg, and no other", () => {
    const run = new Turned(graphOf(legs(["s1", "Switch, single pole", 0])).graph);
    run.turn("s1", false);
    expect(lit(run, "lt1", "lt2", "night", "other")).toEqual([false, false, null, null]);
    // Off at the switch is not the same as having no power.
    expect(run.without("lt1")).toBeNull();
  });

  it("changes the lights from either of two three-way switches", () => {
    const run = new Turned(graphOf(legs(["s1", "Switch, three-way", 0], ["s2", "Switch, three-way", 500])).graph);
    run.turn("s1", false);
    expect(lit(run, "lt1")).toEqual([false]);
    run.turn("s2", false);
    expect(lit(run, "lt1")).toEqual([true]);
  });

  it("goes by the room when a letter is used twice on a level, and says so when nothing settles it", () => {
    const b = legs(["s1", "Switch, single pole", 0], ["s2", "Switch, single pole", 5000]);
    const unsettled = graphOf(b).graph;
    expect(unsettled.unstated).toEqual([expect.stringMatching(/2 switches on one level are marked "a".*Give each room/)]);
    expect(unsettled.handlesOf("s1")).toEqual([]);
    const settled = graphOf(b, { r1: room("r1", -500, 3000), r2: room("r2", 3000, 8000) }).graph;
    expect(settled.unstated).toEqual([]);
    const run = new Turned(settled);
    run.turn("s2", false);
    expect(lit(run, "lt1", "lt2")).toEqual([true, false]);
  });

  it("goes by the circuit first, as the plans draw it", () => {
    const b = legs(["s1", "Switch, single pole", 0], ["s2", "Switch, single pole", 5000]);
    b.place("lp", "panel480", { panel_name: "LP" }, "LP");
    b.place("lt3", "light", { voltage: 277, load_va: 40, [LEG]: "a" }, "lt3", { x: 9000, y: 0 });
    for (const [n, ids] of [["s1", "lt1"], ["s2", "lt2"], ["lt3"]].entries()) {
      b.ok({ type: "create_service_link", linkId: `c${n}`, sourceId: "lp", positions: [n + 1], members: ids.map((elementId) => ({ elementId })) });
    }
    const { graph } = graphOf(b);
    const run = new Turned(graph);
    run.turn("s2", false);
    expect(lit(run, "lt1", "lt2", "lt3")).toEqual([true, false, true]);
    expect(graph.unstated).toEqual([expect.stringMatching(/^1 of the loads marked "a" is on a circuit with no switch/)]);
  });

  it("takes a type at its word that it is a switch, whatever it is called", () => {
    const b = legs();
    const partType: PartTypeDefinition = { ...switchType("Lichtschalter"), interactions: [{ id: "wippe", name: "Wippe", trigger: "use", mover: "still", turns: { off: "Unten" }, states: [{ name: "Oben", values: { q: 0 } }, { name: "Unten", values: { q: 1 } }] }] };
    withUpgradePolicy(() => true, () => b.ok({ type: "place_part", partId: "schalter", typeId: "type-schalter", partType, levelId: "lvl-1", position: { x: 0, y: 0 }, values: { [LEG]: "a" } }));
    const run = new Turned(graphOf(b).graph);
    run.turn("schalter", false);
    expect(lit(run, "lt1", "other")).toEqual([false, null]);
  });

  it("leaves a sensor out: nobody throws it", () => {
    const { graph } = graphOf(legs(["s1", "Occupancy sensor switch", 0]));
    expect([[...graph.elements()], [...graph.handled()]]).toEqual([[], []]);
  });
});
