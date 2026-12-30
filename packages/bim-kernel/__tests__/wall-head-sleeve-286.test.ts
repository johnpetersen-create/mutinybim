/**
 * @jest-environment node
 *
 * #286: a sleeve centred on the top of a wall, and holes meant to run into each other.
 *
 * Both were refused: an opening's head could not stand above its wall, and no two openings could overlap. Now a plain
 * opening may say so. `opening.past_top` lets it run past the top, and only the wall that is there is cut.
 * `opening.combine` is a name; plain openings that share it may overlap, each keeps its own record, and the wall is cut
 * once. Everything that doesn't say so is refused as before, and so is a hole that would cut nothing of its own.
 */
import { canonicalJson, hostSolidBlocks, hostVoidsOf, measuredValue, type ModelState, type Wall } from "../src";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const LONG = 6000, HIGH = 2800, THICK = 200;
const PAST = "opening.past_top", JOIN = "opening.combine", SILL = "opening.sill_mm";

function wall(): Log {
  const m = twoLevels("wall-head-286");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: LONG, y: 0 } }, size: { thicknessMm: THICK, heightMm: HIGH } });
  return m;
}
const hole = (id: string, s: number, widthMm: number, heightMm: number, sill: number, values: Record<string, unknown> = {}, openingType = "opening") => ({
  type: "create_hosted", elementId: id, kind: "opening", openingType, hostId: "w", s, side: 1, mark: id.toUpperCase(), size: { widthMm, heightMm }, values: { [SILL]: sill, ...values },
});
const sleeve = (id: string, s: number, diameter: number, centre: number, values: Record<string, unknown> = {}) => hole(id, s, diameter, diameter, centre - diameter / 2, { "opening.shape": "round", ...values });
const setValues = (id: string, values: Record<string, unknown>) => ({ type: "set_element_values", elementIds: [id], values });
const netM2 = (m: ModelState): number => measuredValue(m.elements, "w", "qto.area_net") as number;
/** What the wall's solid is short of its uncut box, seen on its face, m². */
const cutM2 = (m: ModelState): number => {
  const w = element(m, "w") as Wall;
  const solid = (hostSolidBlocks(m.elements, w, HIGH) ?? []).reduce((sum, b) => {
    const xs = b.outline.map((p) => p.x);
    return sum + (Math.max(...xs) - Math.min(...xs)) * (b.z1 - b.z0);
  }, 0);
  return (LONG * HIGH - solid) / 1e6;
};
/** Nothing landed: the refusal's words. */
const refusedWhole = (m: Log, command: Parameters<Log["ok"]>[0]): string => {
  const was = canonicalJson(m.head);
  const why = m.refused(command);
  expect(canonicalJson(m.head)).toBe(was);
  return why;
};

describe("a sleeve at the head of a wall", () => {
  it("is refused without the word for it, as before", () => {
    expect(refusedWhole(wall(), sleeve("s", 3000, 200, HIGH))).toMatch(/above the top of wall w/);
    expect(refusedWhole(wall(), sleeve("s", 3000, 200, HIGH, { [PAST]: false }))).toMatch(/above the top of wall w/);
  });

  it("lands centred on the top, whole in the record, and cuts half its circle out of the wall", () => {
    const m = wall();
    m.ok(sleeve("s", 3000, 200, HIGH, { [PAST]: true }));
    expect(element(m.head, "s")).toMatchObject({ width: 200, height: 200, offset: 3000, values: { [SILL]: HIGH - 100, [PAST]: true } });
    const ys = hostVoidsOf(m.head.elements, "w")[0]!.profile.map((p) => p.y);
    expect(Math.max(...ys)).toBeCloseTo(HIGH + 100, 0);
    const half = (Math.PI * 100 * 100) / 2 / 1e6;
    expect(LONG * HIGH / 1e6 - netM2(m.head)).toBeCloseTo(half, 3);
    expect(cutM2(m.head)).toBeCloseTo(half, 3);
  });

  it("the boundary: level with the top needs no word, and one that starts at the top cuts nothing", () => {
    wall().ok(hole("p", 3000, 400, 300, HIGH - 300));
    wall().ok(hole("p", 3000, 400, 300, HIGH - 1, { [PAST]: true }));
    expect(refusedWhole(wall(), hole("p", 3000, 400, 300, HIGH, { [PAST]: true }))).toMatch(/would cut no wall\. Lower the sill/);
    expect(refusedWhole(wall(), hole("p", 3000, 400, 300, HIGH + 50, { [PAST]: true }))).toMatch(/would cut no wall/);
  });

  it("still has to stay between the wall's ends", () => {
    expect(refusedWhole(wall(), sleeve("s", 50, 200, HIGH, { [PAST]: true }))).toMatch(/doesn't fit there/);
  });

  it("is for a plain opening only", () => {
    for (const type of ["door", "window", "cased_opening"]) {
      expect(refusedWhole(wall(), hole("d", 3000, 900, 2100, 1000, { [PAST]: true }, type))).toMatch(/Only a plain opening may run past the wall's top/);
    }
    expect(refusedWhole(wall(), hole("p", 3000, 400, 300, 1000, { [PAST]: "yes" }))).toMatch(/is true or false/);
  });

  it("can be resized and moved, and can't take the word back while its head is above the wall", () => {
    const m = wall();
    m.ok(sleeve("s", 3000, 200, HIGH, { [PAST]: true }));
    m.ok({ type: "set_opening_size", elementIds: ["s"], widthMm: 250, heightMm: 250 });
    m.ok({ type: "move_elements", ids: ["s"], delta: { x: 500, y: 0 } });
    expect(refusedWhole(m, setValues("s", { [PAST]: null }))).toMatch(/above the top of/);
    expect(refusedWhole(m, setValues("s", { [SILL]: HIGH }))).toMatch(/would cut no wall/);
    m.ok(setValues("s", { [SILL]: 1000, [PAST]: null }));
  });

  it("an opening already in a wall can be told it may, and then raised", () => {
    const m = wall();
    m.ok(hole("p", 3000, 400, 300, 2400));
    expect(refusedWhole(m, setValues("p", { [SILL]: 2600 }))).toMatch(/above the top of/);
    m.ok(setValues("p", { [SILL]: 2600, [PAST]: true }));
  });
});

describe("holes meant to run into each other", () => {
  const A = { [JOIN]: "louver" };

  it("without a shared name, or with two names, they are refused as before", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    expect(refusedWhole(m, hole("b", 2300, 400, 400, 1000))).toBe("The opening would overlap opening A in this wall; move it along the wall");
    expect(refusedWhole(m, hole("b", 2300, 400, 400, 1000, { [JOIN]: "other" }))).toMatch(/would overlap opening A/);
  });

  it("with one, both land, each with its own record, and the shared part is cut once", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    m.ok(hole("b", 2300, 400, 400, 1100, A));
    expect(hostVoidsOf(m.head.elements, "w").map((v) => v.elementId)).toEqual(["a", "b"]);
    // Two 400 mm squares less the 100 x 300 mm they share.
    const cut = (2 * 400 * 400 - 100 * 300) / 1e6;
    expect(LONG * HIGH / 1e6 - netM2(m.head)).toBeCloseTo(cut, 9);
    expect(cutM2(m.head)).toBeCloseTo(cut, 9);
  });

  it("refuses one that would cut nothing the other doesn't, either way round", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    expect(refusedWhole(m, hole("b", 2000, 400, 400, 1000, A))).toMatch(/wholly inside opening A, so it would cut no wall of its own/);
    expect(refusedWhole(m, sleeve("b", 2000, 200, 1200, A))).toMatch(/wholly inside opening A/);
    expect(refusedWhole(m, hole("b", 2000, 900, 900, 800, A))).toMatch(/take in the whole of opening A/);
    // A round hole of the same width leaves the corners, so the square one still cuts.
    const round = wall();
    round.ok(sleeve("a", 2000, 400, 1200, A));
    round.ok(hole("b", 2100, 400, 400, 1000, A));
  });

  it("never lets one run into a door or a window", () => {
    const m = wall();
    m.ok(hole("d", 3000, 900, 2100, 0, {}, "door"));
    expect(refusedWhole(m, hole("b", 3500, 400, 400, 1000, A))).toMatch(/would cut away the wall that holds door D/);
    m.ok(hole("v", 5000, 900, 1200, 900, {}, "window"));
    expect(refusedWhole(m, hole("b", 5000, 400, 400, 1000, A))).toMatch(/would cut away the wall that holds window V/);
    expect(refusedWhole(m, setValues("d", A))).toMatch(/Only a plain opening may run into another/);
  });

  it("a third that shares no name is kept clear of both", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    m.ok(hole("b", 2300, 400, 400, 1000, A));
    expect(refusedWhole(m, hole("c", 2600, 400, 400, 1000))).toMatch(/would overlap opening B/);
    m.ok(hole("c", 2700, 400, 400, 1000));
  });

  it("can't drop the name while they overlap, and can once they are apart", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    m.ok(hole("b", 2300, 400, 400, 1000, A));
    expect(refusedWhole(m, setValues("b", { [JOIN]: null }))).toMatch(/would overlap opening A/);
    m.ok({ type: "move_elements", ids: ["b"], delta: { x: 500, y: 0 } });
    m.ok(setValues("b", { [JOIN]: null }));
  });

  it("resizes into the one it shares a name with, and not into another", () => {
    const m = wall();
    m.ok(hole("a", 2000, 400, 400, 1000, A));
    m.ok(hole("b", 2500, 400, 400, 1000, A));
    m.ok(hole("c", 1400, 400, 400, 1000));
    m.ok({ type: "set_opening_size", elementIds: ["b"], widthMm: 800 });
    expect(refusedWhole(m, { type: "set_opening_size", elementIds: ["a"], widthMm: 1000 })).toMatch(/would overlap/);
  });
});
