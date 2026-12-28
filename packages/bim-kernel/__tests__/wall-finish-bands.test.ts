// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Bands of finish on wall faces. The figures below are worked by hand from a 5.8 × 3.8 m room, 3 m high.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { wallFinishBands, withUpgradePolicy, type BimElement, type ModelState, type Vec2, type WallFinishBandOptions } from "../src";
import { withModelStatePacks } from "../src/packs";
import { executeSpaceDesignCommand } from "../src/spaces/space-commands";
import { modelWith, box, L1 } from "./a13b-fixtures";

beforeAll(() => { installFirstPartyAddOns(); });

const TILE = "architecture.ceramic_tile";
const PAINT = "architecture.plaster_warm";
const run = <T>(model: ModelState, fn: () => T): T => withModelStatePacks(model, () => withUpgradePolicy(() => true, fn));
const change = (model: ModelState, id: string, values: Record<string, unknown>): ModelState => ({ ...model, elements: { ...model.elements, [id]: { ...model.elements[id], ...values } as BimElement } });
const opening = (id: string, hostId: string, offset: number, width: number, height: number, sill = 0): BimElement =>
  ({ id, kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, hostId, openingType: sill > 0 ? "window" : "door", offset, width, height, values: { "opening.sill_mm": sill } }) as unknown as BimElement;

const seed: Vec2 = { x: 3000, y: 2000 };
/** One room. A 1 × 2 m door in the south wall, a 1.2 × 1 m window at 1 m in the north. */
const ROOM = ((): ModelState => {
  const model = modelWith(box("w", 0, 0, 6000, 4000).map((w) => ({ ...w, values: { "material.id": PAINT } }) as BimElement));
  const made = run(model, () => executeSpaceDesignCommand(model, { type: "place_space_in_walls", spaceId: "r", levelId: L1, seed, number: "101", name: "Washroom" }));
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, elements: { ...made.model.elements, d: opening("d", "w-s", 3000, 1000, 2000), n: opening("n", "w-n", 3000, 1200, 1000, 1000) } };
})();

const h = (v: number) => measure("length", v, "mm");
const sq = (m: Measure | null | undefined) => (m ? measureIn(m, "m2") : m);
const take = (options: WallFinishBandOptions, model = ROOM) => run(model, () => wallFinishBands(model, options));
const near = (v: number) => expect.closeTo(v, 6);
const wainscot = { id: "wainscot", materialId: TILE, to: h(1200), spaceIds: ["r"] };
const onSouth = { faces: [{ wallId: "w-s", spaceId: "r" }] };

describe("bands", () => {
  it("cuts each band at its heights, takes openings out only where they reach, and leaves the rest to the wall's own finish", () => {
    const t = take({ bands: [{ ...wainscot, spaceIds: undefined, ...onSouth }, { id: "frieze", materialId: "x", from: h(1800), to: h(2400), ...onSouth }] });
    // 5.8 m long. 1.2 m high less 1 × 1.2 of door = 5.76. 0.6 m high less 1 × 0.2 of door = 3.28.
    expect(t.rows.map((r) => [r.bandId, sq(r.grossArea), sq(r.openingsArea), sq(r.netArea), r.cutByFace])).toEqual([
      ["wainscot", near(6.96), near(1.2), near(5.76), false], ["frieze", near(3.48), near(0.2), near(3.28), false],
    ]);
    // Whole face 17.4 less a 2 m² door = 15.4, less both bands = 6.36.
    expect(t.remainders).toHaveLength(1);
    expect(t.remainders[0]).toMatchObject({ wallId: "w-s", materialId: PAINT });
    expect(sq(t.remainders[0]?.netArea)).toBeCloseTo(15.4 - 5.76 - 3.28, 6);
    expect(t.complete).toBe(true);
  });

  it("runs round a whole room, and a window counts only by the part inside the band", () => {
    const t = take({ bands: [wainscot] });
    // Perimeter 19.2 × 1.2 = 23.04, less 1.2 of door and 1.2 × 0.2 of window.
    expect(t.totals).toEqual([{ bandId: "wainscot", materialId: TILE, faces: 4, grossArea: expect.anything(), netArea: expect.anything() }]);
    expect([sq(t.totals[0]?.grossArea), sq(t.totals[0]?.netArea)]).toEqual([near(23.04), near(21.6)]);
  });

  it("stops at the ceiling and says so", () => {
    const low = change(ROOM, "r", { ceilingHeightMm: 2500 });
    const t = take({ bands: [{ ...wainscot, to: h(2700) }] }, low);
    expect(t.rows.every((r) => r.cutByFace && Math.abs(measureIn(r.top, "mm") - 2500) < 1e-6)).toBe(true);
    expect(take({ bands: [{ ...wainscot, to: h(2500) }] }, low).rows.every((r) => !r.cutByFace)).toBe(true);
  });

  it("lets bands meet but not overlap", () => {
    expect(take({ bands: [wainscot, { ...wainscot, id: "b", from: h(1200), to: h(1500) }] }).rows).toHaveLength(8);
    expect(() => take({ bands: [wainscot, { ...wainscot, id: "b", from: h(1190), to: h(1500) }] })).toThrow(/"wainscot" and Band "b" overlap on wall .* in room 101/);
  });

  it("withholds the net where an opening's size isn't known", () => {
    const t = take({ bands: [wainscot], required: [{ ...rule(1200) }] }, change(ROOM, "d", { height: Number.NaN }));
    expect(t.rows.find((r) => r.wallId === "w-s")).toMatchObject({ netArea: null, openingsArea: null });
    expect(t.totals[0]?.netArea).toBeNull();
    expect(t.complete).toBe(false);
  });
});

const rule = (to: number, more: object = {}) => ({ id: "splash", source: "Example project standard", to: h(to), spaceIds: ["r"], ...more });

describe("required heights", () => {
  const statuses = (options: WallFinishBandOptions, model = ROOM) => Object.fromEntries(take(options, model).cover.map((c) => [c.wallId, c.status]));

  it.each([[1200, "covered"], [1200.4, "covered"], [1201, "short"]])("a 1200 mm band against %s mm is %s", (to, status) => {
    expect(new Set(Object.values(statuses({ bands: [wainscot], required: [rule(to)] })))).toEqual(new Set([status]));
  });

  it("says where the wall is bare, and does not ask for a finish across an opening", () => {
    const t = take({ bands: [wainscot], required: [rule(1800)] });
    const south = t.cover.find((c) => c.wallId === "w-s");
    expect(south).toMatchObject({ requirementId: "splash", source: "Example project standard", status: "short" });
    // 0.6 m of a 4.8 m stretch beside the door.
    expect(south?.uncovered.map((u) => [measureIn(u.from, "mm"), measureIn(u.to, "mm"), sq(u.area)])).toEqual([[near(1200), near(1800), near(2.88)]]);
    const wide = change(ROOM, "d", { width: 5800 });
    expect(statuses({ bands: [wainscot], required: [rule(1800)] }, wide)).toMatchObject({ "w-s": "covered", "w-e": "short" });
  });

  it("counts only the materials it names, in a band or as the wall's own finish", () => {
    expect(statuses({ bands: [wainscot], required: [rule(1200, { materialIds: ["other"] })] })["w-e"]).toBe("short");
    expect(statuses({ bands: [wainscot], required: [rule(3000, { materialIds: [TILE, PAINT] })] })["w-e"]).toBe("covered");
    expect(statuses({ bands: [], required: [rule(3000, { materialIds: [PAINT] })] })["w-e"]).toBe("covered");
    // The band hides the paint below it.
    expect(statuses({ bands: [wainscot], required: [rule(3000, { materialIds: [PAINT] })] })["w-e"]).toBe("short");
    expect(statuses({ bands: [], required: [rule(1200)] })["w-e"]).toBe("short");
  });

  it("checks each profile corner before deducting openings, even on a short step", () => {
    // Only 2,000 mm² missing on a 5,800 mm face, but the band is 20 mm short over 100 mm.
    const step = (height: number) => change(ROOM, "w-s", {
      bodyProfile: [[0, 1200], [900, 1200], [900, height], [1000, height], [1000, 1200], [6000, 1200]]
        .map(([atMm, topMm]) => ({ atMm, baseMm: 0, topMm })),
    });
    const t = take({ bands: [wainscot], required: [rule(1200)] }, step(1180));
    expect(t.rows.find((r) => r.wallId === "w-s")).toMatchObject({ cutByFace: true });
    expect(t.cover.find((r) => r.wallId === "w-s")?.status).toBe("face_too_low");
    expect(statuses({ bands: [wainscot], required: [rule(1200)] }, step(1199.6))["w-s"]).toBe("covered");
  });

  it("distinguishes incompatible material from exposed wall of unknown material", () => {
    const bare = change(ROOM, "w-e", { values: { "material.id": "no.such.material" } });
    const check = (height: number) => statuses({ bands: [wainscot], required: [rule(height, { materialIds: [PAINT] })] }, bare)["w-e"];
    expect(check(1200)).toBe("short");
    expect(check(1500)).toBe("short");
    expect(statuses({ bands: [wainscot], required: [rule(1500, { materialIds: [TILE] })] }, bare)["w-e"]).toBe("not_known");
  });

  it("does not pass a wall that stops below the height, or a finish it can't tell", () => {
    expect(statuses({ bands: [{ ...wainscot, to: h(3500) }], required: [rule(3500)] })["w-e"]).toBe("face_too_low");
    const bare = change(ROOM, "w-e", { values: { "material.id": "no.such.material" } });
    expect(statuses({ bands: [], required: [rule(1200, { materialIds: [PAINT] })] }, bare)["w-e"]).toBe("not_known");
  });
});

describe("what was asked for", () => {
  it("names a face no room shows and a room that can't be read", () => {
    const t = take({ bands: [{ ...wainscot, spaceIds: ["r", "gone"], faces: [{ wallId: "nowhere" }] }] });
    expect(t).toMatchObject({ complete: false, facesNotFound: [{ wallId: "nowhere", usedBy: 'Band "wainscot"' }], notRead: [{ spaceId: "gone", reason: "not_found" }] });
  });

  it("changes its digest when a wall, an opening or a band changes, and not otherwise", () => {
    const first = take({ bands: [wainscot] }).digest;
    expect(take({ bands: [wainscot] }).digest).toBe(first);
    expect(take({ bands: [wainscot] }, change(ROOM, "d", { width: 900 })).digest).not.toBe(first);
    expect(take({ bands: [{ ...wainscot, to: h(1300) }] }).digest).not.toBe(first);
  });

  it.each([
    [{ bands: [] }, /at least one band/],
    [{ bands: [{ id: "a", materialId: TILE, to: h(1) }] }, /say where it goes/],
    [{ bands: [{ ...wainscot, spaceIds: [] }] }, /spaceIds must list/],
    [{ bands: [{ ...wainscot, from: h(1200) }] }, /to must be above from/],
    [{ bands: [{ ...wainscot, to: measure("area", 1, "m2") }] }, /height above the floor/],
    [{ bands: [wainscot, wainscot] }, /listed twice/],
    [{ bands: [{ ...wainscot, materialId: " " }] }, /needs a materialId/],
    [{ bands: [], required: [{ ...rule(1), source: "" }] }, /needs a source/],
  ])("refuses %j", (options, words) => {
    expect(() => take(options as WallFinishBandOptions)).toThrow(words);
  });
});
