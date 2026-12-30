// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Things that pass straight through a ceiling. A ceiling has no clash body
 * (devices sit in it by design), so before this check a 14 ft roof ladder went
 * through a 9 ft lay-in ceiling and the hard clash check said nothing.
 *
 * As important is what stays quiet: whatever sits in or hangs from a ceiling,
 * a part in an opening that fits it, structure, partitions, hangers and small
 * pipes with an escutcheon.
 */
import { withUpgradePolicy, type Command, type PartTypeDefinition, type Vec2 } from "@permitzip/bim-kernel";
import { activeLintRules, lintEdit, type Finding, type LintConfig } from "../src";
import { config, engineFor, FT, IN, Model } from "./fixtures";

const RULE = "ceiling-no-opening";
/** The same crossing by a pipe or duct riser: information, so it has its own rule id. */
const RISER_RULE = "ceiling-riser-opening";
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: x! * FT, y: y! * FT }));
const CEILING_FT = 9;

type Box = readonly [center: readonly [number, number, number], size: readonly [number, number, number]];
/** A part drawn from boxes, in inches, from its own base up. */
const boxes = (name: string, list: readonly Box[], more: Partial<PartTypeDefinition> = {}): PartTypeDefinition => ({
  familyName: name, typeName: "Test", category: "generic",
  typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: list.map(([c, s]) => ({ kind: "box" as const, center: [c[0] * IN, c[1] * IN, c[2] * IN] as [number, number, number], size: [s[0] * IN, s[1] * IN, s[2] * IN] as [number, number, number] })),
  symbol: [{ kind: "rect", center: [0, 0], size: [12 * IN, 12 * IN] }],
  source: { kind: "builtin", libraryVersion: "test" }, ...more,
});
/** One solid `w` x `d` x `h` inches standing on its base. */
const block = (name: string, w: number, d: number, h: number, more?: Partial<PartTypeDefinition>) => boxes(name, [[[0, 0, h / 2], [w, d, h]]], more);
/** Two 3/8 x 2-1/2 in. rails 20 in. apart outside to outside, with a rung every foot: 14 ft tall. */
const LADDER = boxes("Fixed roof ladder", [
  [[-9.8125, 0, 84], [0.375, 2.5, 168]], [[9.8125, 0, 84], [0.375, 2.5, 168]],
  ...Array.from({ length: 13 }, (_, i): Box => [[0, 0, 12 * (i + 1)], [19.25, 0.75, 0.75]]),
]);

/** One 30 x 20 ft room, 14 ft to Level 2, with a south wall and a lay-in ceiling at 9 ft. */
class Room extends Model {
  constructor(ceiling: Record<string, unknown> = {}) {
    super(false);
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 14 * FT });
    this.wall("south", 0, 14);
    this.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg", levelId: "lvl-1", heightMm: CEILING_FT * FT, form: "flat", outline: box(0, 0.25, 30, 20), grid: { spacingXMm: 4 * FT, spacingYMm: 2 * FT }, ...ceiling }] } as Command);
  }
  /** As a current model server takes it: walls and columns are drawn with `create_element`. */
  override try(command: Command): string[] | string {
    return withUpgradePolicy(() => true, () => super.try(command));
  }
  wall(id: string, yFt: number, heightFt: number, thicknessIn = 6): string[] {
    return this.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "lvl-1", values: { mark: id }, placement: { kind: "line", start: { x: 0, y: yFt * FT }, end: { x: 30 * FT, y: yFt * FT } }, size: { thicknessMm: thicknessIn * IN, heightMm: heightFt * FT } });
  }
  part(id: string, xFt: number, yFt: number, zFt: number, definition: PartTypeDefinition, more: Record<string, unknown> = {}): string[] {
    return this.ok({ type: "place_part", partId: id, typeId: `type-${id}`, partType: definition, levelId: "lvl-1", position: { x: xFt * FT, y: yFt * FT }, offsetMm: zFt * FT, mark: id, ...more } as Command);
  }
  riser(id: string, xFt: number, yFt: number, domain: "pipe" | "duct", size: Record<string, unknown>, fromFt: number, toFt: number): string[] {
    const system = domain === "pipe" ? { id: "cw", kind: "domestic_cold_water", name: "Cold water" } : { id: "sa", kind: "supply_air", name: "Supply" };
    const at = { x: xFt * FT, y: yFt * FT };
    return this.ok({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain, size, system, elevationMm: fromFt * FT, points: [{ ...at, elevationMm: fromFt * FT }, { ...at, elevationMm: toFt * FT }] } as unknown as Command);
  }
  hole(...holes: Vec2[][]): string[] {
    return this.ok({ type: "edit_ceiling", ceilingId: "clg", holes });
  }
  all(over: Partial<LintConfig> = {}): Finding[] {
    return engineFor(this.head).check({ config: config({ ruleset: "coordination", ...over }) });
  }
  found(over: Partial<LintConfig> = {}): Finding[] {
    return this.all(over).filter((f) => f.rule === RULE || f.rule === RISER_RULE);
  }
}

const LADDER_NEEDS = "1'-8\" x 0'-2 1/2\"";

describe("a part through a ceiling", () => {
  it("names the ladder, the ceiling, the place and the opening it needs", () => {
    const m = new Room();
    m.part("L-1", 10, 1, 0, LADDER);
    const [hit, ...rest] = m.found();
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ severity: "warning", elementIds: ["L-1", "clg"], at: { level: "Level 1", x_ft: 10, y_ft: 1, z_ft: 9 } });
    expect(hit!.message).toBe(`L-1 passes through ceiling clg at 9'-0" with no opening: it needs one at least ${LADDER_NEEDS}`);
    expect(hit!.fix?.hint).toContain(`cut an opening at least ${LADDER_NEEDS} there`);
  });

  it("is quiet once an opening of that size is cut, and says so when the opening is too small or off to one side", () => {
    const m = new Room();
    m.part("L-1", 10, 1, 0, LADDER);
    const around = (dx: number, halfIn: number, deepIn: number) => box(10 + dx - halfIn / 12, 1 - deepIn / 12, 10 + dx + halfIn / 12, 1 + deepIn / 12);
    m.hole(around(0, 10, 1.25));
    expect(m.found()).toEqual([]);
    m.hole(around(0, 6, 1.25));
    expect(m.found().map((f) => f.message)).toEqual([`L-1 doesn't fit the opening in ceiling clg at 9'-0": it needs one at least ${LADDER_NEEDS}`]);
    m.hole(around(0.5, 10, 1.25));
    expect(m.found()).toHaveLength(1);
    m.hole(around(8, 10, 1.25));
    expect(m.found()[0]?.message).toContain("with no opening");
  });

  it("fits a round opening, however finely it is drawn", () => {
    const m = new Room();
    m.part("drum", 10, 10, 0, block("Drum", 12, 12, 168));
    const round = (radiusIn: number) => Array.from({ length: 96 }, (_, i) => ({ x: 10 * FT + radiusIn * IN * Math.cos((i * Math.PI) / 48), y: 10 * FT + radiusIn * IN * Math.sin((i * Math.PI) / 48) }));
    m.hole(round(9));
    expect(m.found()).toEqual([]);
    m.hole(round(7));
    expect(m.found()[0]?.message).toBe("drum doesn't fit the opening in ceiling clg at 9'-0\": it needs one at least 1'-0\" x 1'-0\"");
  });

  it("sizes a turned part's opening along the part, not along the building", () => {
    const m = new Room();
    m.part("turned", 10, 10, 0, block("Cabinet", 36, 12, 168), { rotationDeg: 30 });
    expect(m.found()[0]?.message).toContain("at least 3'-0\" x 1'-0\"");
  });

  it("sizes a round part by its diameter, not by the flats its circle is drawn with", () => {
    const m = new Room();
    m.part("tank", 10, 10, 0, { ...block("Tank", 1, 1, 1), geometry: [{ kind: "cylinder", center: [0, 0, 84 * IN], radius: 9 * IN, height: 168 * IN, axis: "z" }] });
    expect(m.found()[0]?.message).toContain("at least 1'-6\" x 1'-6\"");
  });

  it("reads a sloped ceiling at the part, and a tall part against the ceilings of each floor it passes", () => {
    const sloped = new Room({ form: "sloped", slope: { directionDeg: 0, pitch: 0.1 }, reference: { x: 0, y: 0 } });
    sloped.part("tall", 20, 10, 0, block("Cabinet", 24, 12, 168));
    sloped.part("low", 3, 10, 0, block("Cabinet", 24, 12, 108));
    sloped.part("same", 25, 10, 0, block("Cabinet", 24, 12, 120));
    expect(sloped.found().map((f) => [...f.elementIds, f.at.z_ft])).toEqual([["clg", "tall", 11]]);
    const two = new Room();
    two.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "clg-2", levelId: "lvl-2", heightMm: 8 * FT, outline: box(0, 0.25, 30, 20) }] });
    two.part("tower", 10, 10, 0, block("Tower", 24, 24, 300));
    expect(two.found().map((f) => [f.elementIds.find((id) => id !== "tower"), f.at.level, f.at.z_ft]).sort()).toEqual([["clg", "Level 1", 9], ["clg-2", "Level 2", 22]]);
  });

  it("shows up in the hard clash check, the one a script asks for with types: [\"hard\"]", () => {
    const rule = (id: string) => activeLintRules().find((r) => r.id === id);
    expect(rule(RULE)).toMatchObject({ hardClash: true, severity: "warning" });
    expect(rule(RISER_RULE)).toMatchObject({ hardClash: true, severity: "info" });
  });
});

describe("a pipe or duct riser through a ceiling", () => {
  it("is listed, not a clash, and only when an escutcheon wouldn't cover it", () => {
    const m = new Room();
    m.riser("drop", 5, 10, "pipe", { shape: "pipe", nominalMm: 1 * IN, material: "copper" }, 1, 12);
    m.riser("main", 8, 10, "duct", { shape: "rect", width: 20 * IN, height: 12 * IN }, 1, 12);
    m.riser("round", 12, 10, "duct", { shape: "round", diameter: 8 * IN }, 1, 12);
    expect(m.found().map((f) => [f.rule, f.severity, f.message.replace(/^.*? passes/, "passes")])).toEqual([
      [RISER_RULE, "info", "passes through ceiling clg at 9'-0\" with no opening: it needs one at least 1'-8\" x 1'-0\""],
      [RISER_RULE, "info", "passes through ceiling clg at 9'-0\" with no opening: it needs one at least 0'-8\" x 0'-8\""],
    ]);
    expect(m.found({ rule_overrides: { [RISER_RULE]: { params: { cover_up_to_in: 0.5 } } } })).toHaveLength(3);
    expect(m.all().filter((f) => f.severity !== "info")).toEqual([]);
  });

  it("requires a partition to cover the high edge of a sloped ceiling crossing", () => {
    const m = new Room({ form: "sloped", slope: { directionDeg: 0, pitch: 0.1 }, reference: { x: 0, y: 0 }, thicknessMm: IN });
    const duct = { shape: "rect", width: 10 * IN, height: 10 * IN };
    // At x = 10 ft the board top is 10 ft + 1 in, another half inch higher at the far edge.
    m.wall("center-only", 8, 10 + IN / FT, 14);
    m.riser("exposed", 10, 8, "duct", duct, 1, 12);
    m.wall("full", 15, 10 + 2 * IN / FT, 14);
    m.riser("covered", 10, 15, "duct", duct, 1, 12);
    expect(m.found().map((f) => f.elementIds.some((id) => id.startsWith("exposed")))).toEqual([true]);
  });

  it("is quiet for one that ends at the ceiling, stays above it, or drops inside a partition", () => {
    const m = new Room();
    const duct = { shape: "rect", width: 10 * IN, height: 10 * IN };
    m.riser("to-ceiling", 5, 10, "duct", duct, 9, 12);
    m.riser("above", 8, 10, "duct", duct, 10, 12);
    m.wall("thick", 15, 14, 14);
    m.riser("in-wall", 12, 15, "duct", duct, 1, 12);
    expect(m.found()).toEqual([]);
    // The same riser over a partition that stops at the ceiling does pass through it.
    m.wall("low", 18, 9, 14);
    m.riser("over-low-wall", 12, 18, "duct", duct, 1, 12);
    expect(m.found().map((f) => f.elementIds.some((id) => id.startsWith("over-low-wall")))).toEqual([true]);
  });
});

describe("equipment that goes above the ceiling", () => {
  const equipment = { category: "mechanical_equipment" as const };
  const above = { ...equipment, hosting: "ceiling_space" as const };
  /** An 18 in. tall unit whose underside is `belowIn` under the 9 ft ceiling. */
  const unit = (m: Room, id: string, xFt: number, belowIn: number, more: Partial<PartTypeDefinition>) => m.part(id, xFt, 10, CEILING_FT - belowIn / 12, block("Unit", 48, 18, 18, more));

  it("honors an explicit above-ceiling mount even in a category that usually sits in the ceiling", () => {
    const m = new Room();
    unit(m, "controls", 10, 3, { ...above, category: "electrical_device" });
    expect(m.found().map((f) => f.message)).toEqual([expect.stringContaining("goes above the ceiling")]);
  });

  it("is reported when it hangs 3 in. below, with how far to raise it", () => {
    const m = new Room();
    unit(m, "AH-1", 10, 3, above);
    const [hit, ...rest] = m.found();
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ rule: RULE, severity: "warning", elementIds: ["AH-1", "clg"], at: { level: "Level 1", x_ft: 10, y_ft: 10, z_ft: 9 } });
    expect(hit!.message).toBe("AH-1 goes above the ceiling, but hangs 0'-3\" below ceiling clg at 9'-0\"");
    expect(hit!.fix?.hint).toMatch(/^raise it at least 0'-3 13\/16", or lower the ceiling there\./);
  });

  it("says to raise it, not to cut an opening, when it hangs a foot below", () => {
    const m = new Room();
    unit(m, "AH-1", 10, 12, above);
    expect(m.found().map((f) => f.message)).toEqual(["AH-1 goes above the ceiling, but hangs 1'-0\" below ceiling clg at 9'-0\""]);
  });

  it("is clear above the ceiling, resting on it, within the tolerance, wholly below it, beside it or over an opening", () => {
    const m = new Room();
    unit(m, "over", 3, -12, above);
    unit(m, "resting", 8, 0, above);
    unit(m, "close", 13, 0.4, above);
    unit(m, "under", 18, 30, above);
    unit(m, "beside", 40, 3, above);
    unit(m, "opening", 25, 3, above);
    m.hole(box(22.5, 9, 27.5, 11));
    expect(m.found()).toEqual([]);
  });

  it("leaves a shallow dip alone when the type is made for the ceiling or states no mounting", () => {
    const m = new Room();
    unit(m, "cassette", 5, 3, { ...equipment, hosting: "ceiling" });
    unit(m, "unstated", 15, 3, equipment);
    expect(m.found()).toEqual([]);
    // Deeper than any trim, the one that states nothing is reported as before, by the opening it needs.
    unit(m, "deep", 25, 9, equipment);
    expect(m.found().map((f) => f.message)).toEqual(["deep passes through ceiling clg at 9'-0\" with no opening: it needs one at least 4'-0\" x 1'-6\""]);
  });

  it("measures the dip under a sloped ceiling where most of it shows", () => {
    const m = new Room({ form: "sloped", slope: { directionDeg: 0, pitch: 0.1 }, reference: { x: 0, y: 0 } });
    // The ceiling is at 10 ft over the unit's middle and 2.4 in. higher over its east end, where most of it shows.
    m.part("AH-1", 10, 10, 9.9, block("Unit", 48, 18, 18, above));
    expect(m.found()[0]?.message).toContain("hangs 0'-3 5/8\" below ceiling clg");
  });

  it("lets a unit resting on the ceiling drop a collar through its own opening, and reports the housing once that dips", () => {
    // An 18 in. housing on the ceiling with a 12 in. collar reaching 7 in. down from it.
    const withCollar = boxes("Unit with a collar", [[[0, 0, 16], [48, 18, 18]], [[0, 0, 3.5], [12, 12, 7]]], above);
    const m = new Room();
    m.hole(box(9.4, 9.4, 10.6, 10.6));
    m.part("AH-1", 10, 10, CEILING_FT - 0.5, withCollar);
    expect(m.found()).toEqual([]);
    m.part("AH-2", 20, 10, CEILING_FT - 0.5, withCollar);
    expect(m.found().map((f) => f.message)).toEqual(["AH-2 goes above the ceiling, but hangs 0'-6\" below ceiling clg at 9'-0\""]);
    m.hole(box(9.4, 9.4, 10.6, 10.6), box(19.4, 9.4, 20.6, 10.6));
    expect(m.found()).toEqual([]);
    m.part("AH-3", 10, 15, CEILING_FT - 10 / 12, withCollar);
    m.hole(box(9.4, 9.4, 10.6, 10.6), box(19.4, 9.4, 20.6, 10.6), box(9.4, 14.4, 10.6, 15.6));
    expect(m.found().map((f) => f.message)).toEqual(["AH-3 goes above the ceiling, but hangs 0'-3\" below ceiling clg at 9'-0\""]);
  });
});

describe("what a ceiling is built round or for", () => {
  it("leaves alone lights, diffusers and sensors, and what stops below or hangs above it", () => {
    const m = new Room();
    const pendant = { category: "lighting_fixture" as const };
    m.part("troffer", 4, 5, 8.95, block("Recessed light", 48, 24, 5, { ...pendant, hosting: "ceiling" }));
    m.part("pendant", 8, 5, 6, block("Pendant", 48, 24, 96, pendant));
    m.placeDiffuser("sd-1", { x: 12 * FT, y: 5 * FT }, 9 * FT);
    m.part("cassette", 16, 5, 8.9, block("Cassette", 33, 33, 12, { category: "mechanical_equipment" }));
    m.part("chair-rail", 20, 5, 0, block("Cabinet", 24, 24, 108));
    m.part("fan-box", 24, 5, 10, block("Fan box", 24, 24, 24));
    expect(m.found()).toEqual([]);
    // A light on a wall isn't in the ceiling, whatever its category.
    m.part("sconce", 8, 12, 6, block("Tall sconce", 12, 8, 96, { ...pendant, hosting: "wall_face" }));
    expect(m.found().map((f) => f.elementIds.includes("sconce"))).toEqual([true]);
  });

  it("leaves alone columns, structural parts, partitions, hangers and thin posts", () => {
    const m = new Room();
    m.wall("partition", 10, 14);
    m.ok({ type: "create_element", kind: "column", elementId: "col", levelId: "lvl-1", placement: { kind: "point", position: { x: 5 * FT, y: 5 * FT } }, size: { widthMm: 12 * IN, depthMm: 12 * IN, heightMm: 14 * FT } } as unknown as Command);
    m.part("frame-column", 9, 5, 0, block("Frame column", 12, 12, 168));
    m.ok({ type: "set_element_class", elementIds: ["frame-column"], classId: "struct.framing_part" });
    m.part("post", 13, 5, 0, block("Post", 4, 4, 168));
    m.ok({ type: "route_run", idPrefix: "cw", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" } as never, system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, elevationMm: 7 * FT, points: [{ x: 15 * FT, y: 5 * FT }, { x: 20 * FT, y: 5 * FT }] });
    const trapeze = boxes("Trapeze", [[[-12, 0, 48], [0.5, 0.5, 96]], [[12, 0, 48], [0.5, 0.5, 96]], [[0, 0, 0.5], [24, 1.5, 1]]]);
    m.part("hanger", 17, 5, 6, trapeze);
    expect(m.found().map((f) => f.elementIds.includes("hanger"))).toEqual([true]);
    const segment = Object.values(m.head.elements).find((e) => e.kind === "run_segment")!;
    m.ok({ type: "set_run_support", partId: "hanger", segmentId: segment.id } as unknown as Command);
    expect(m.found()).toEqual([]);
  });

  it("leaves alone an exposed area and phases that never meet", () => {
    const open = new Room({ form: "open_to_structure" });
    open.part("L-1", 10, 1, 0, LADDER);
    expect(open.found()).toEqual([]);
    const m = new Room();
    m.part("L-1", 10, 1, 0, LADDER);
    for (const phaseId of ["p-1", "p-2"]) m.ok({ type: "create_phase", phaseId, name: phaseId });
    m.ok({ type: "set_element_phases", ids: ["L-1"], phaseCreated: "p-1", phaseDemolished: "p-2" });
    m.ok({ type: "set_element_phases", ids: ["clg"], phaseCreated: "p-2" });
    expect(m.found()).toEqual([]);
  });
});

it("checks the part again when only the ceiling, or its level, changes", () => {
  const m = new Room();
  m.part("cabinet", 10, 10, 0, block("Cabinet", 24, 24, 96));
  const newAfter = (edit: () => string[]) => {
    const before = m.head;
    const engine = engineFor(before);
    const changedIds = edit();
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config() }, budgetMs: Infinity });
    expect(block.status).toBe("ok");
    return { found: block.new.filter((f) => f.rule === RULE).map((f) => f.ids), resolved: block.resolved.length };
  };
  expect(m.found()).toEqual([]);
  expect(newAfter(() => m.ok({ type: "edit_ceiling", ceilingId: "clg", heightMm: 7 * FT }))).toEqual({ found: [["cabinet", "clg"]], resolved: 0 });
  expect(newAfter(() => m.hole(box(8.9, 8.9, 11.1, 11.1)))).toEqual({ found: [], resolved: 1 });
  expect(newAfter(() => m.hole()).found).toEqual([["cabinet", "clg"]]);
});
