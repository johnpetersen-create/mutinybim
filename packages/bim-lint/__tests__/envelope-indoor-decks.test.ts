// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * What counts as outdoors for `envelope-missing-thermal-data`.
 *
 * Before: a slab with rooms only under it was always an exterior slab, so a
 * platform over the toilets in a tall hall was asked for roof insulation. And
 * a wall was read at one place, its middle: a partition standing there on the
 * far side made the wall, and every door in it, exterior.
 *
 * What must still be reported matters as much: a roof with nothing over it, a
 * deck under an open canopy, a balcony, a floor over open air, and the floor
 * of an attic, which energy codes count as envelope when the attic isn't
 * conditioned.
 */
import { MATERIAL_LAYER_SET_KEY, type Vec2 } from "@permitzip/bim-kernel";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "../src";
import { envelopeRules } from "../src/rules/packs/envelope";

const FT = 304.8;
const RULE = "envelope-missing-thermal-data";
const EAVE = 24;
type P = readonly [number, number];
const at = ([x, y]: P): Vec2 => ({ x: x * FT, y: y * FT });
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const).map(at);

function wall(m: Log, id: string, from: P, to: P, heightFt: number, thicknessFt = 0.4): void {
  m.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", placement: { kind: "line", start: at(from), end: at(to) }, size: { thicknessMm: thicknessFt * FT, heightMm: heightFt * FT } });
}
function slab(m: Log, id: string, outline: Vec2[], topFt: number): void {
  m.ok({ type: "create_element", kind: "slab", elementId: id, levelId: "L1", placement: { kind: "area", outline }, size: { thicknessMm: 50 } });
  m.ok({ type: "set_element_placement", elementId: id, placement: { kind: "area", levelId: "L1", outline, offsetMm: topFt * FT, vertical: "top" } });
}
function room(m: Log, id: string, seed: P): void {
  m.ok({ type: "place_space_in_walls", spaceId: id, levelId: "L1", seed: at(seed), number: id, name: `Room ${id}` });
}
function door(m: Log, id: string, hostId: string, alongFt: number): void {
  m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId, s: alongFt * FT, side: 1, size: { widthMm: 900, heightMm: 2100 } });
}
/** A roof whose underside starts at Level 2, 24 ft up: a gable rising to its ridge, or flat. */
function roof(m: Log, outline = box(-2, -2, 62, 42), form: "gable" | "flat" = "gable"): void {
  m.ok({
    type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2", placement: { kind: "area", outline }, size: { thicknessMm: 100 },
    values: form === "gable" ? { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 } : { "architecture.roof_form": "flat" },
  });
}

/** A 60 x 40 ft hall, its walls up to the eave, with two 10 x 10 ft rooms standing in it behind 11 ft walls. */
function hall(over: { shell?: boolean; rooms?: readonly string[]; wallsRoundRoomsFt?: number } = {}): Log {
  const m = twoLevels("indoor-decks");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: EAVE * FT });
  slab(m, "ground", box(0, 0, 60, 40), 0);
  if (over.shell !== false) {
    wall(m, "s", [0, 0], [60, 0], EAVE);
    wall(m, "e", [60, 0], [60, 40], EAVE);
    wall(m, "n", [60, 40], [0, 40], EAVE);
    wall(m, "w", [0, 40], [0, 0], EAVE);
  }
  const high = over.wallsRoundRoomsFt ?? 11;
  wall(m, "r-s", [20, 10], [40, 10], high);
  wall(m, "r-e", [40, 10], [40, 20], high);
  wall(m, "r-n", [40, 20], [20, 20], high);
  wall(m, "r-w", [20, 20], [20, 10], high);
  wall(m, "r-mid", [30, 10], [30, 20], 11);
  const seeds: Readonly<Record<string, P>> = { hall: [5, 5], a: [25, 15], b: [35, 15] };
  for (const id of over.rooms ?? ["hall", "a", "b"]) room(m, id, seeds[id]!);
  return m;
}

function check(m: Pick<Log, "head">): Finding[] {
  const engine = new LintEngine(envelopeRules);
  engine.build(m.head, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === RULE);
}
const about = (findings: readonly Finding[], id: string) => findings.filter((f) => f.elementIds.includes(id as Finding["elementIds"][number])).map((f) => f.message);
const NO_DATA = "is missing material.layer_set (and has no typed thermal conductivity or u_value/r_value)";
const EXTERIOR = [`exterior slab ${NO_DATA}`];
const UNROOMED = [`slab, under a roof with no room drawn between them, ${NO_DATA}`];

describe("a deck standing inside a taller building", () => {
  it("is not an exterior slab, and the building's own shell still is", () => {
    const m = hall();
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    const findings = check(m);
    expect(about(findings, "low-deck")).toEqual([]);
    expect(about(findings, "ground")).toEqual(EXTERIOR);
    for (const id of ["s", "e", "n", "w"]) expect(about(findings, id)).toEqual([`exterior wall Wall ${NO_DATA}`]);
    for (const id of ["r-s", "r-e", "r-n", "r-w", "r-mid"]) expect(about(findings, id)).toEqual([]);
  });

  it("stays indoors beside a higher deck, under a higher deck, and over a room in the building's corner", () => {
    const m = hall();
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    slab(m, "next-deck", box(30, 10, 40, 20), 11.5);
    slab(m, "over-deck", box(18, 8, 32, 22), 15);
    slab(m, "corner-deck", box(0, 30, 10, 40), 9);
    const findings = check(m);
    for (const id of ["low-deck", "next-deck", "over-deck", "corner-deck"]) expect(about(findings, id)).toEqual([]);
  });

  it("reads a flat roof drawn as a slab the same way, and still asks for that slab's data", () => {
    const m = hall();
    slab(m, "roof-slab", box(0, 0, 60, 40), EAVE + 0.2);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    const findings = check(m);
    expect(about(findings, "low-deck")).toEqual([]);
    expect(about(findings, "roof-slab")).toEqual(EXTERIOR);
  });

  it.each(["roof", "roof-slab", "e"])("does not enclose a new deck with a demolished %s", (id) => {
    const m = hall();
    if (id === "roof-slab") slab(m, id, box(0, 0, 60, 40), EAVE + 0.2);
    else roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    m.ok({ type: "set_element_phases", ids: [id], phaseCreated: "phase-existing" });
    expect(about(check(m), "low-deck")).toEqual([]);
    const engine = new LintEngine(envelopeRules);
    engine.build(m.head, []);
    const before = m.head;
    m.ok({ type: "set_element_phases", ids: [id], phaseDemolished: "phase-new" });
    engine.advance(m.head, [id]);
    const after = engine.run({ box: null, documents: [], changed: [id] }, { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(about(after.filter((f) => f.rule === RULE), "low-deck")).toEqual(EXTERIOR);
    m.ok({ type: "set_element_phases", ids: [id], phaseDemolished: null });
    expect(about(check(m), "low-deck")).toEqual([]);
  });

  it("follows the roof: the deck is exterior again when the roof goes", () => {
    const m = hall();
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    const engine = new LintEngine(envelopeRules);
    engine.build(m.head, []);
    const before = m.head;
    m.ok({ type: "delete_elements", ids: ["roof"], policy: "disconnect" });
    engine.advance(m.head, ["roof"]);
    const after = engine.run({ box: null, documents: [], changed: ["roof"] }, { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(about(after.filter((f) => f.rule === RULE), "low-deck")).toEqual(EXTERIOR);
  });
});

describe("a slab that is still outdoors", () => {
  it("a roof slab with nothing over it", () => {
    const m = hall();
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  it("a deck under a canopy with no walls round it", () => {
    const m = hall({ shell: false, rooms: ["a", "b"] });
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  it("a deck the roof only partly covers", () => {
    const m = hall();
    roof(m, box(-2, -2, 25, 42));
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  it("a deck that runs out through the wall under a wide eave", () => {
    const m = hall();
    roof(m, box(-10, -10, 70, 50));
    slab(m, "balcony", box(-4, 10, 10, 20), 9);
    expect(about(check(m), "balcony")).toEqual(EXTERIOR);
  });

  it("a floor over open air: a room on it and none under it", () => {
    const m = hall({ rooms: ["hall"] });
    m.ok({ type: "create_space", spaces: [{ spaceId: "up", levelId: "L2", number: "201", name: "Over the porch", outline: box(60, 0, 80, 40) }] });
    slab(m, "over-porch", box(61, 0, 80, 40), EAVE);
    expect(about(check(m), "over-porch")).toEqual(EXTERIOR);
  });
});

describe("a slab under an attic", () => {
  it("is reported in its own words, and clears with thermal data", () => {
    const m = hall();
    roof(m);
    slab(m, "attic-floor", box(0, 0, 60, 40), 12);
    const [finding, ...rest] = check(m).filter((f) => f.elementIds.includes("attic-floor" as Finding["elementIds"][number]));
    expect(rest).toEqual([]);
    expect([finding!.message]).toEqual(UNROOMED);
    expect(finding!.fix?.hint).toMatch(/attic or other unconditioned space: set material\.layer_set .* A conditioned space: draw it as a space/);
    m.ok({ type: "set_element_values", elementIds: ["attic-floor"], values: { [MATERIAL_LAYER_SET_KEY]: "layers.roof_r30" } });
    expect(about(check(m), "attic-floor")).toEqual([]);
  });

  it("when the hall beside it has its own ceiling, drawn or stated", () => {
    const drawn = hall();
    roof(drawn);
    slab(drawn, "low-deck", box(20, 10, 30, 20), 9);
    drawn.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", heightMm: 12 * FT, form: "flat", outline: box(0, 0, 60, 40) }] });
    expect(about(check(drawn), "low-deck")).toEqual(UNROOMED);

    // A lower plan marker cannot hide a physical panel over the room.
    drawn.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "marker", levelId: "L1", heightMm: 11 * FT, form: "open_to_structure", outline: box(0, 0, 60, 40) }] });
    expect(about(check(drawn), "low-deck")).toEqual(UNROOMED);
    drawn.ok({ type: "delete_elements", ids: ["clg"], policy: "disconnect" });
    expect(about(check(drawn), "low-deck")).toEqual([]);

    const stated = hall();
    roof(stated);
    slab(stated, "low-deck", box(20, 10, 30, 20), 9);
    slab(stated, "next-deck", box(30, 10, 40, 20), 9);
    stated.ok({ type: "edit_space", spaceId: "hall", ceilingHeightMm: 12 * FT });
    expect(about(check(stated), "low-deck")).toEqual(UNROOMED);
    // A room open to a gable that states its height at the eave is open.
    stated.ok({ type: "edit_space", spaceId: "hall", ceilingHeightMm: EAVE * FT });
    expect(about(check(stated), "low-deck")).toEqual([]);
  });

  it("when walls round it run up to the roof", () => {
    const m = hall({ wallsRoundRoomsFt: EAVE });
    roof(m, undefined, "flat");
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    slab(m, "next-deck", box(30, 10, 40, 20), 9);
    expect(about(check(m), "low-deck")).toEqual(UNROOMED);
  });

  it("when nobody has drawn the hall as a room", () => {
    const m = hall({ rooms: ["a", "b"] });
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    slab(m, "next-deck", box(30, 10, 40, 20), 9);
    expect(about(check(m), "low-deck")).toEqual(UNROOMED);
  });
});

describe("a deck and what stands round it in other phases", () => {
  /** The deck in the hall, built in one phase. */
  function phased(deckPhase?: string): Log {
    const m = hall();
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    if (deckPhase) m.ok({ type: "set_element_phases", ids: ["low-deck"], phaseCreated: deckPhase });
    return m;
  }
  const demolish = (m: Log, ids: readonly string[], phase = "phase-new") => m.ok({ type: "set_element_phases", ids: [...ids], phaseCreated: "phase-existing", phaseDemolished: phase });

  it("is outdoors when the roof is demolished in the phase that builds it", () => {
    const m = phased("phase-new");
    expect(about(check(m), "low-deck")).toEqual([]);
    demolish(m, ["roof"]);
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  it("is outdoors when an outside wall is demolished in the phase that builds it, until a new wall replaces it", () => {
    const m = phased("phase-new");
    demolish(m, ["e"]);
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
    wall(m, "new-e", [60, 0], [60, 40], EAVE);
    m.ok({ type: "set_element_phases", ids: ["new-e"], phaseCreated: "phase-new" });
    expect(about(check(m), "low-deck")).toEqual([]);
  });

  it("is indoors when the roof is demolished in a later phase", () => {
    const m = phased("phase-existing");
    demolish(m, ["roof"]);
    expect(about(check(m), "low-deck")).toEqual([]);
  });

  it("is indoors when nothing round it is demolished, with or without phases", () => {
    expect(about(check(phased()), "low-deck")).toEqual([]);
    expect(about(check(phased("phase-new")), "low-deck")).toEqual([]);
  });

  it("reads two decks of different phases under one roof each in its own phase", () => {
    const m = phased("phase-new");
    slab(m, "old-deck", box(30, 10, 40, 20), 9);
    m.ok({ type: "set_element_phases", ids: ["old-deck"], phaseCreated: "phase-existing" });
    demolish(m, ["roof"]);
    const findings = check(m);
    expect(about(findings, "old-deck")).toEqual([]);
    expect(about(findings, "low-deck")).toEqual(EXTERIOR);
  });

  it("is open to the hall once the hall's old ceiling is gone, and shut off once the hall is", () => {
    const m = phased("phase-new");
    m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "L1", heightMm: 12 * FT, form: "flat", outline: box(0, 0, 60, 40) }] });
    expect(about(check(m), "low-deck")).toEqual(UNROOMED);
    demolish(m, ["clg"]);
    expect(about(check(m), "low-deck")).toEqual([]);
    // A deck over room b too, so no room but the hall is open to the roof.
    slab(m, "next-deck", box(30, 10, 40, 20), 9);
    expect(about(check(m), "low-deck")).toEqual([]);
    demolish(m, ["hall"]);
    expect(about(check(m), "low-deck")).toEqual(UNROOMED);
  });

  it("follows a phase change to the roof without a full check", () => {
    const m = phased("phase-new");
    const engine = new LintEngine(envelopeRules);
    engine.build(m.head, []);
    const before = m.head;
    demolish(m, ["roof"]);
    engine.advance(m.head, ["roof"]);
    const after = engine.run({ box: null, documents: [], changed: ["roof"] }, { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(about(after.filter((f) => f.rule === RULE), "low-deck")).toEqual(EXTERIOR);
  });

  it("follows a change to the order of the phases without a full check", () => {
    const m = hall();
    roof(m);
    slab(m, "low-deck", box(20, 10, 30, 20), 9);
    m.ok({ type: "create_phase", phaseId: "phase-fitout", name: "Fit-out", after: "phase-new" });
    m.ok({ type: "set_element_phases", ids: ["low-deck"], phaseCreated: "phase-fitout" });
    demolish(m, ["roof"]);
    const engine = new LintEngine(envelopeRules);
    engine.build(m.head, []);
    expect(about(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === RULE), "low-deck")).toEqual(EXTERIOR);
    const before = m.head;
    m.ok({ type: "update_phase", phaseId: "phase-fitout", after: "phase-existing" });
    const changed = Object.keys(m.head.elements).filter((id) => m.head.elements[id] !== before.elements[id]);
    engine.advance(m.head, changed);
    engine.run({ box: null, documents: [], changed }, { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(about(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === RULE), "low-deck")).toEqual([]);
    // What a rerun after the edit covers: the rule must name the phases among what it reads.
    expect(envelopeRules.find((r) => r.id === RULE)?.reads).toContain("organization");
  });

  it("is indoors under a temporary roof of its own phase only", () => {
    const m = phased("phase-new");
    m.ok({ type: "set_element_phases", ids: ["roof"], phaseCreated: "phase-new", phaseDemolished: "phase-new" });
    expect(about(check(m), "low-deck")).toEqual([]);
    m.ok({ type: "create_phase", phaseId: "phase-fitout", name: "Fit-out", after: "phase-new" });
    m.ok({ type: "set_element_phases", ids: ["low-deck"], phaseCreated: "phase-fitout" });
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  it("is outdoors when it is demolished before the roof is built", () => {
    const m = phased();
    demolish(m, ["low-deck"]);
    m.ok({ type: "set_element_phases", ids: ["roof"], phaseCreated: "phase-new" });
    expect(about(check(m), "low-deck")).toEqual(EXTERIOR);
  });

  // Where rooms overlap the smallest is read, so a smaller demolished room must not hide the one that replaces it.
  it.each([
    ["the same outline", box(0, 0, 60, 40)],
    ["a smaller one", box(1, 1, 59, 39)],
    ["a larger one", box(-1, -1, 61, 41)],
  ])("is open to the room that replaces the demolished hall in %s", (_, outline) => {
    for (const oldFirst of [true, false]) {
      const m = hall({ rooms: ["a", "b"] });
      roof(m);
      slab(m, "low-deck", box(20, 10, 30, 20), 9);
      slab(m, "next-deck", box(30, 10, 40, 20), 9);
      const old = { spaceId: "old-hall", levelId: "L1", number: "1", name: "Old hall", outline: box(0, 0, 60, 40) };
      const next = { spaceId: "new-hall", levelId: "L1", number: "2", name: "New hall", outline };
      for (const sp of oldFirst ? [old, next] : [next, old]) m.ok({ type: "create_space", spaces: [sp] });
      m.ok({ type: "set_element_phases", ids: ["low-deck", "next-deck", "new-hall"], phaseCreated: "phase-new" });
      demolish(m, ["old-hall"]);
      expect(about(check(m), "low-deck")).toEqual([]);
      m.ok({ type: "delete_elements", ids: ["new-hall"], policy: "disconnect" });
      expect(about(check(m), "low-deck")).toEqual(UNROOMED);
    }
  });
});

describe("a wall and the doors in it", () => {
  /** One long room south of a wall. North of it, two rooms split by a partition that meets the wall at its middle. */
  function split(northRooms: readonly string[] = ["west", "east"]): Log {
    const m = twoLevels("split-wall");
    wall(m, "s", [0, 0], [40, 0], 10);
    wall(m, "se", [40, 0], [40, 10], 10);
    wall(m, "shared", [40, 10], [0, 10], 10);
    wall(m, "sw", [0, 10], [0, 0], 10);
    wall(m, "ne", [40, 10], [40, 20], 10);
    wall(m, "n", [40, 20], [0, 20], 10);
    wall(m, "nw", [0, 20], [0, 10], 10);
    wall(m, "part", [20, 10], [20, 20], 10);
    room(m, "south", [10, 5]);
    if (northRooms.includes("west")) room(m, "west", [10, 15]);
    if (northRooms.includes("east")) room(m, "east", [30, 15]);
    door(m, "d-west", "shared", 30);
    door(m, "d-east", "shared", 10);
    door(m, "d-out", "s", 10);
    return m;
  }

  it("are interior when a partition stands at the middle of the wall's far side", () => {
    const findings = check(split());
    for (const id of ["shared", "d-west", "d-east", "part"]) expect(about(findings, id)).toEqual([]);
    expect(about(findings, "d-out")).toEqual(["exterior door d-out is missing numeric U-factor (u_value)"]);
    expect(about(findings, "s")).toHaveLength(1);
  });

  it("are each read where they stand when the wall passes a room and carries on outdoors", () => {
    // The west part of the far side has a room, the rest is open ground.
    const m = split(["west"]);
    m.ok({ type: "delete_elements", ids: ["ne"], policy: "disconnect" });
    const findings = check(m);
    expect(about(findings, "shared")).toHaveLength(1);
    expect(about(findings, "d-west")).toEqual([]);
    expect(about(findings, "d-east")).toEqual(["exterior door d-east is missing numeric U-factor (u_value)"]);
  });
});
