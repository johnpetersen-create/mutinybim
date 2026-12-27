/**
 * @jest-environment node
 *
 * A part standing on one of our roofs. The kit and the stored host both said
 * "a slab or roof", but every edit refused a host that wasn't a slab, so a
 * rooftop unit could state no curb and no host. The kernel now asks the
 * element's `kernel.surface_face` row (the rows `surfacesAt` reads) for the
 * top at the part's insertion point: one rule for a flat, pitched, gable, hip
 * or zoned roof. What a part does when its slab changes, it does on a roof.
 */
import { hostState, partFloorMm, surfacesAt, surfacesUnder, withUpgradePolicy, type BimElement, type Command, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { lintEdit } from "../src";
import { config, engineFor, FT, IN, Model, ROOF_ELEVATION } from "./fixtures";

const CURB = 14 * IN;
const THICK = 10 * IN;
const ROOF = "roof-1";
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * FT, y: y0 * FT }, { x: x1 * FT, y: y0 * FT }, { x: x1 * FT, y: y1 * FT }, { x: x0 * FT, y: y1 * FT },
];
const at = (x: number, y: number) => ({ x: x * FT, y: y * FT });
const onRoof = { kind: "slab", elementId: ROOF } as const;

/** A plain box unit `side` ft square whose type says it mounts on a roof. */
const unitType = (side: number): PartTypeDefinition => ({
  familyName: "Rooftop unit", typeName: `${side} ft square`, category: "mechanical_equipment",
  typeParams: [{ name: "mounting", label: "Mounting", kind: "text" }], typeValues: { mounting: "roof" }, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 450], size: [side * FT, side * FT, 900] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [side * FT, side * FT] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
});

/** The fixture's model server is current: it reads drawn elements. */
const current = <T>(run: () => T): T => withUpgradePolicy(() => true, run);

/** A 40 x 20 ft roof whose underside is 1 ft above the ROOF level. */
function roofed(values: Record<string, string | number | boolean> = {}, holes: { x: number; y: number }[][] = []): Model {
  const m = new Model();
  current(() => m.ok({ type: "create_element", kind: "architecture.roof", elementId: ROOF, levelId: "lvl-roof", placement: { kind: "area", outline: rect(0, 0, 40, 20), holes }, size: { thicknessMm: THICK }, values: { "architecture.base_offset_mm": FT, ...values } }));
  return m;
}
const FLAT_TOP = FT + THICK;

const place = (id: string, p: { x: number; y: number }, over: Partial<Extract<Command, { type: "place_part" }>> = {}, side = 3): Command =>
  ({ type: "place_part", partId: id, typeId: `test:unit-${side}@1`, partType: unitType(side), levelId: "lvl-roof", position: p, offsetMm: 0, mark: id.toUpperCase(), ...over });
const seat = (id: string, curbMm = CURB): Command => ({ type: "set_part_host", ids: [id], host: onRoof, curbMm });
const part = (m: Model, id: string) => m.head.elements[id] as PartInstance;
const refused = (m: Model, command: Command): string => {
  const r = current(() => m.try(command));
  if (typeof r !== "string") throw new Error(`${command.type} was accepted`);
  return r;
};
const ONLY = ["floating-equipment", "buried-equipment"];
const placement = (m: Model) => engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: ONLY }).map((f) => f.message);

/** A unit seated on the roof at `p`, on the curb. */
function seated(p = at(10, 5), values: Record<string, string | number | boolean> = {}): Model {
  const m = roofed(values);
  m.ok(place("rtu-1", p));
  m.ok(seat("rtu-1"));
  return m;
}

describe("a part standing on one of our roofs", () => {
  it("sits on a flat roof's top plus its curb, and every reader agrees", () => {
    const m = seated();
    expect(part(m, "rtu-1")).toMatchObject({ host: onRoof, curbMm: expect.closeTo(CURB, 3) });
    expect(part(m, "rtu-1").offsetMm).toBeCloseTo(FLAT_TOP + CURB, 3);
    expect(hostState(m.head, part(m, "rtu-1"))).toMatchObject({ status: "seated", label: "Stands on roof roof-1 on ROOF on a 1'-2\" curb" });
    expect(partFloorMm(m.head, part(m, "rtu-1"))).toBeCloseTo(ROOF_ELEVATION + FLAT_TOP, 3);
    const read = surfacesAt(m.head, { elementId: part(m, "rtu-1").id });
    if (!read.ok) throw new Error(read.reason);
    expect(read.floor?.elevationMm).toBeCloseTo(ROOF_ELEVATION + FLAT_TOP, 3);
    expect(placement(m)).toEqual([]);
  });

  // Each rise is worked out by hand from the roof's own definition: 1 in 4 from the low edge (or eaves).
  it.each([
    ["shed", { "architecture.roof_form": "shed", "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 }, 5 * 0.25 * FT],
    ["gable", { "architecture.roof_form": "gable", "architecture.slope_rise": 0.25 }, 5 * 0.25 * FT],
    ["hip", { "architecture.roof_form": "hip", "architecture.slope_rise": 0.25 }, 5 * 0.25 * FT],
  ])("on a %s roof, stands at the height of the slope at its insertion point", (_form, values, rise) => {
    const m = seated(at(20, 5), values);
    expect(part(m, "rtu-1").offsetMm).toBeCloseTo(FLAT_TOP + rise + CURB, 0);
    expect(hostState(m.head, part(m, "rtu-1")).status).toBe("seated");
  });

  it("on a roof with slope zones, reads the zone under its insertion point", () => {
    // Two halves falling to the middle line at 1 in 48: 15 ft from the drain line on either side is 3.75 in. up.
    const zone = (x0: number, x1: number, directionDeg: number) => JSON.stringify({ outline: rect(x0, 0, x1, 20), rise: 1 / 48, directionDeg });
    const values = { "architecture.slope_zone_1": zone(0, 20, 180), "architecture.slope_zone_2": zone(20, 40, 0) };
    for (const x of [5, 35]) {
      expect(part(seated(at(x, 5), values), "rtu-1").offsetMm).toBeCloseTo(FLAT_TOP + (15 / 48) * FT + CURB, 0);
    }
  });

  it("offers the roof under a point or part, highest first, and nothing past its edge", () => {
    const m = roofed();
    m.ok(place("rtu-1", at(10, 5)));
    expect(surfacesUnder(m.head, part(m, "rtu-1"))).toEqual([{ id: ROOF, name: "roof roof-1 on ROOF", topMm: expect.closeTo(ROOF_ELEVATION + FLAT_TOP, 3) }]);
    expect(surfacesUnder(m.head, at(60, 5))).toEqual([]);
  });

  it("reads an opening in the roof by the part's footprint: bearing round it stands, wholly inside is refused", () => {
    const m = roofed({}, [rect(8, 3, 12, 7)]);
    m.ok(place("ef-1", at(10, 5), {}, 6));
    m.ok(seat("ef-1"));
    expect(hostState(m.head, part(m, "ef-1"))).toMatchObject({ status: "seated", opening: "spans" });
    expect(placement(m)).toEqual([]);
    m.ok(place("ef-2", at(10, 5)));
    expect(refused(m, seat("ef-2"))).toBe("EF-2 is over an opening in roof roof-1 on ROOF, with none of the roof under it; move it so its curb bears on the roof round the opening");
  });

  it("refuses a part off the roof's edge, a wall, and an id that isn't there, naming what works", () => {
    const m = roofed();
    current(() => m.ok({ type: "create_element", elementId: "w-1", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: at(0, 0), end: at(20, 0) } }));
    m.ok(place("rtu-1", at(50, 5)));
    expect(refused(m, seat("rtu-1"))).toBe("RTU-1 isn't over roof roof-1 on ROOF: its insertion point is outside the roof. Move it onto the roof, or name what is under it");
    const wall = { kind: "slab", elementId: "w-1" } as const;
    const why = /^w-1 \(wall\) isn't a slab or roof, so .* can't stand on it\. Name the slab or roof under .*, or leave the host out and give a height above the level$/;
    expect(refused(m, { type: "set_part_host", ids: ["rtu-1"], host: wall })).toMatch(why);
    expect(refused(m, place("rtu-2", at(5, 5), { host: wall }))).toMatch(why);
    expect(refused(m, { type: "set_part_level", ids: ["rtu-1"], levelId: "lvl-1", host: wall })).toMatch(why);
    expect(refused(m, place("rtu-2", at(5, 5), { host: { kind: "slab", elementId: "nope" } }))).toBe("There is no slab or roof nope to stand RTU-2 on");
  });

  it("goes with the roof's level when that moves", () => {
    const m = seated();
    m.ok({ type: "update_level", levelId: "lvl-roof", elevationMm: ROOF_ELEVATION + 2 * FT });
    expect(hostState(m.head, part(m, "rtu-1"))).toMatchObject({ status: "seated", topMm: expect.closeTo(ROOF_ELEVATION + 2 * FT + FLAT_TOP, 3) });
  });

  it.each([
    ["thinner", { thicknessMm: 4 * IN }, "floating", 1],
    ["thicker", { thicknessMm: 16 * IN }, "buried", 1],
    ["lower", { baseOffsetMm: 0 }, "floating", 1],
  ])("a roof made %s keeps the part where it is, says so in the edit's own check, and seats it again when asked", (_how, size, status, findings) => {
    const m = seated();
    const before = m.head;
    const offset = part(m, "rtu-1").offsetMm;
    const engine = engineFor(m.head);
    m.put({ ...m.head.elements[ROOF], ...size } as BimElement);
    expect(part(m, "rtu-1").offsetMm).toBe(offset);
    expect(hostState(m.head, part(m, "rtu-1")).status).toBe(status);
    const block = lintEdit(engine, { before, after: m.head, changedIds: [ROOF], options: { config: config({ ruleset: "issue" }), onlyRules: ONLY }, budgetMs: Infinity });
    expect(block.new.filter((f) => f.ids.includes("rtu-1"))).toHaveLength(findings);
    m.ok({ type: "set_part_host", ids: ["rtu-1"], host: onRoof });
    expect(hostState(m.head, part(m, "rtu-1"))).toMatchObject({ status: "seated", curbMm: expect.closeTo(CURB, 3) });
    expect(placement(m)).toEqual([]);
  });

  it("deleting the roof leaves the part where it is with its host gone, and the check says it", () => {
    const m = seated();
    const before = m.head;
    const engine = engineFor(m.head);
    const changedIds = m.ok({ type: "delete_elements", ids: [ROOF], policy: "refuse" });
    expect(hostState(m.head, part(m, "rtu-1")).status).toBe("missing");
    const block = lintEdit(engine, { before, after: m.head, changedIds, options: { config: config(), onlyRules: ONLY }, budgetMs: Infinity });
    expect(JSON.stringify(block.new)).toContain("RTU-1 has nothing under it: its host slab or roof roof-1 (deleted) is gone");
  });

  it("moves to another level onto the roof there, and a copy to another level names no host", () => {
    const m = roofed();
    m.ok(place("rtu-1", at(10, 5), { levelId: "lvl-1", offsetMm: FLAT_TOP }));
    m.ok({ type: "set_part_level", ids: ["rtu-1"], levelId: "lvl-roof", host: onRoof });
    expect(part(m, "rtu-1")).toMatchObject({ levelId: "lvl-roof", host: onRoof });
    m.ok(place("rtu-2", at(50, 5), { levelId: "lvl-1" }));
    expect(refused(m, { type: "set_part_level", ids: ["rtu-2"], levelId: "lvl-roof", host: onRoof })).toMatch(/^RTU-2 isn't over roof roof-1 on ROOF: its insertion point is outside the roof /);
    m.ok(seat("rtu-1"));
    current(() => m.ok({ type: "copy_to_levels", ids: ["rtu-1"], targets: [{ levelId: "lvl-1", idMap: { "rtu-1": "rtu-1b" } }] }));
    expect(part(m, "rtu-1b").host).toBeUndefined();
    expect(part(m, "rtu-1").host).toEqual(onRoof);
  });
});
