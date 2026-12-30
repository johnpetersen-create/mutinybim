// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { findImpactedSheets, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ratedCrossings, ratedCrossingSheetSpec, RATED_CROSSING_SHEET_ID, type RatedCrossingOptions, type RatedCrossingReport } from "../src";

beforeAll(() => installFirstPartyAddOns());

type Raw = { readonly type: string } & Readonly<Record<string, unknown>>;
const NOTE = "fire.firestop_note";
const types: readonly Raw[] = [["w1h", 1, "wall"], ["w2h", 2, "wall"], ["plain", null, "wall"], ["f2h", 2, "slab"]].map(([typeId, h, kind]) => ({ type: "create_element_type", typeId, name: typeId, forKinds: [kind], values: h === null ? {} : { "arch.fire_resistance": h } }));
/** A 200 mm wall along x, 3 m tall. */
const wall = (elementId: string, y: number, typeId = "w1h", heightMm = 3000): Raw => ({ type: "create_element", kind: "wall", elementId, levelId: "L1", typeId, size: { thicknessMm: 200, heightMm }, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
const pipe = (idPrefix: string, points: readonly (readonly [number, number, number])[], extra: Raw | object = {}): Raw => ({
  type: "route_run", idPrefix, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "copper" }, elevationMm: points[0]?.[2] ?? 0,
  system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" }, points: points.map(([x, y, elevationMm]) => ({ x, y, elevationMm })), ...extra,
});
const duct = (idPrefix: string, a: readonly [number, number, number], b: readonly [number, number, number]): Raw => ({
  type: "route_run", idPrefix, levelId: "L1", domain: "duct", size: { shape: "rect", width: 400, height: 200 }, elevationMm: a[2],
  system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [a, b].map(([x, y, elevationMm]) => ({ x, y, elevationMm })),
});
const hole = (elementId: string, hostId: string, s: number, widthMm: number, heightMm: number, sill: number, shape?: string): Raw => ({
  type: "create_hosted", elementId, kind: "opening", openingType: "opening", hostId, side: 1, s, size: { widthMm, heightMm }, values: { "opening.sill_mm": sill, ...(shape ? { "opening.shape": shape } : {}) },
});
function model(...commands: Raw[]): ModelState {
  return withUpgradePolicy(() => true, () => { const m = twoLevels("rated-crossings"); for (const c of [...types, ...commands]) m.ok(c); return m.head; });
}
function read(m: ModelState, options?: RatedCrossingOptions): RatedCrossingReport {
  const out = ratedCrossings(m, options);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const rows = (r: RatedCrossingReport) => r.hosts.flatMap((h) => h.crossings.map((c) => ({ host: h.id, ...c })));

describe("ratedCrossings", () => {
  it("finds a pipe through a rated wall, and leaves out a wall with no rating", () => {
    const r = read(model(wall("a", 0), wall("b", 2000, "plain"), pipe("p", [[1000, -1000, 1500], [1000, 3000, 1500]])));
    expect(r).toMatchObject({ ratedCount: 1, count: 1, notRead: [], sharedNotes: [] });
    expect(r.hosts).toMatchObject([{ id: "a", hours: 1, kind: "wall" }]);
    const [c] = rows(r);
    expect(c).toMatchObject({ domain: "pipe", system: "Cold water", way: "through", opening: null, status: "not_assessed", evidence: null, evidenceOn: null });
    expect(c?.at.x).toBeCloseTo(1000, 6);
    expect(c?.at.y).toBeCloseTo(0, 6);
  });

  it("tells going through from passing over, stopping short, ending inside and cutting into the edge", () => {
    const ways = rows(read(model(wall("a", 0),
      pipe("over", [[500, -1000, 3200], [500, 1000, 3200]]),
      pipe("short", [[1000, -1000, 1500], [1000, -300, 1500]]),
      pipe("ends", [[1500, -1000, 1500], [1500, 0, 1500]]),
      // Its middle is 80 above a 3,000 wall and it is 200 tall, so 20 of it is in the wall.
      duct("edge", [3000, -1000, 3080], [3000, 1000, 3080]),
    ))).map((c) => [String(c.runId).split("-")[0], c.way]);
    expect(ways).toEqual([["ends", "inside"], ["edge", "edge"]]);
  });

  it("measures the space at the faces for a run that crosses at a slant", () => {
    // A 45 degree copper tube is on the bore's axis halfway through the 200 mm wall, but 100 mm off it at each face: outside a 75 mm radius.
    const slanted = read(model(wall("a", 0), hole("bore", "a", 1000, 150, 150, 1425, "round"), pipe("p", [[0, -1000, 1500], [2000, 1000, 1500]])));
    expect(rows(slanted)[0]?.opening?.spaceMm).toBeLessThan(0);
    // The same tube square on is the control: it fits with room round it.
    expect(rows(read(model(wall("a", 0), hole("bore", "a", 1000, 150, 150, 1425, "round"), pipe("p", [[1000, -1000, 1500], [1000, 1000, 1500]]))))[0]?.opening?.spaceMm).toBeGreaterThan(47);
  });

  it("keeps the true vertical clearance of a tube skewed only in plan", () => {
    // The ellipse is wider, but still 53.975 mm high in a 64 mm slot.
    const slot = read(model(wall("a", 0), hole("slot", "a", 1000, 400, 64, 1468),
      pipe("p", [[0, -1000, 1500], [2000, 1000, 1500]])));
    expect(rows(slot)[0]?.opening?.spaceMm).toBeCloseTo((64 - 53.975) / 2, 5);
  });

  it("still lists a pipe sleeved at the head of a rated wall, with the sleeve it goes through (#286)", () => {
    const sleeve = { ...hole("head", "a", 1000, 150, 150, 2925, "round"), values: { "opening.sill_mm": 2925, "opening.shape": "round", "opening.past_top": true } };
    // 10 mm below the wall's 3,000 top, so its middle is in the wall.
    const [c, ...rest] = rows(read(model(wall("a", 0), sleeve, pipe("p", [[1000, -1000, 2990], [1000, 1000, 2990]]))));
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ host: "a", way: "through", opening: { id: "head", filled: false } });
    expect(c?.opening?.spaceMm).toBeCloseTo((150 - 53.975) / 2 - 10, 1);
  });

  it("measures the space round a run in its hole", () => {
    const m = model(wall("a", 0),
      // A 150 round bore on centre, and a 54 mm copper tube (2 in nominal is 2-1/8 in outside): (150 - 53.975) / 2.
      hole("bore", "a", 1000, 150, 150, 1425, "round"), pipe("p", [[1000, -1000, 1500], [1000, 1000, 1500]]),
      // A 400 by 200 duct in a 450 by 220 hole has 10 above and below. In a 380 one it sticks 10 out each side.
      hole("fits", "a", 3000, 450, 220, 1390), duct("d1", [3000, -1000, 1500], [3000, 1000, 1500]),
      hole("tight", "a", 5000, 380, 220, 1390), duct("d2", [5000, -1000, 1500], [5000, 1000, 1500]),
    );
    const holes = rows(read(m)).map((c) => c.opening);
    expect(holes.map((h) => [h?.id, h?.filled])).toEqual([["bore", false], ["fits", false], ["tight", false]]);
    expect(holes[0]?.spaceMm).toBeGreaterThan(47);
    expect(holes[0]?.spaceMm).toBeLessThanOrEqual((150 - 53.975) / 2 + 0.01);
    expect(holes[1]?.spaceMm).toBeCloseTo(10, 6);
    expect(holes[2]?.spaceMm).toBeCloseTo(-10, 6);
  });

  it("checks the bore at both wall faces and reports unsupported clearances on the sheet", () => {
    const m = model(wall("a", 0),
      hole("bore", "a", 1000, 150, 150, 1425, "round"),
      pipe("p", [[0, -1000, 1500], [2000, 1000, 1500]]),
      hole("slot", "a", 4000, 500, 300, 1350), duct("d", [3000, -1000, 1500], [5000, 1000, 1500]),
    );
    const [angled, unsupported] = rows(read(m));
    // 100 mm drift at each face, plus the 45 degree projection of the tube radius.
    const gap = angled?.opening?.spaceMm;
    expect(gap).toBeLessThan(-62);
    expect(gap).toBeGreaterThan(-65);
    expect(unsupported?.opening).toMatchObject({ id: "slot", spaceMm: null });
    const sheet = ratedCrossingSheetSpec(m, { template: RATED_CROSSING_SHEET_ID, options: {} } as never);
    if ("refused" in sheet) throw new Error(sheet.refused);
    const words = sheet.sections?.flatMap(section => section.rows).flat().join(" ");
    expect(words).toContain("too small");
    expect(words).toContain("clearance not checked");
  });

  it("finds a riser through a rated floor, and the hole drawn in it", () => {
    const floor = (holes: readonly unknown[]): Raw => ({
      type: "create_element", kind: "slab", elementId: "f", levelId: "L2", typeId: "f2h", size: { thicknessMm: 200 },
      placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }], holes },
    });
    const riser = pipe("r", [[1000, 1000, 1000], [1000, 1000, 5000]]);
    const solid = rows(read(model(floor([]), riser)));
    expect(solid).toMatchObject([{ host: "f", way: "through", opening: null }]);
    expect(solid[0]?.at.z).toBeCloseTo(3900, 6);
    const cut = rows(read(model(floor([[{ x: 900, y: 900 }, { x: 1100, y: 900 }, { x: 1100, y: 1100 }, { x: 900, y: 1100 }]]), riser)));
    expect(cut[0]?.opening).toMatchObject({ id: null, filled: false });
    expect(cut[0]?.opening?.spaceMm).toBeCloseTo(100 - 53.975 / 2, 0);
    expect(rows(read(model(floor([]), pipe("out", [[7000, 1000, 1000], [7000, 1000, 5000]]))))).toEqual([]);
  });

  it("takes a note only where someone typed one, the hole's before the run's", () => {
    const m = model(wall("a", 0), wall("b", 2000, "w2h"), hole("bore", "a", 1000, 150, 150, 1425, "round"), pipe("p", [[1000, -1000, 1500], [1000, 3000, 1500]]), pipe("q", [[4000, -1000, 1500], [4000, 1000, 1500]]));
    const at = (r: RatedCrossingReport) => rows(r).map((c) => [c.host, c.status, c.evidence]);
    expect(at(read(m, { evidenceKey: NOTE }))).toEqual([["b", "missing", null], ["a", "missing", null], ["a", "missing", null]]);
    const run = rows(read(m)).find((c) => c.host === "b")?.runId ?? "";
    const noted = withUpgradePolicy(() => true, () => { const l = twoLevels("x"); l.head = m; l.ok({ type: "set_element_values", elementIds: [run], values: { [NOTE]: "Note R" } }); return l; });
    const shared = read(noted.head, { evidenceKey: NOTE });
    expect(at(shared)).toEqual([["b", "documented", "Note R"], ["a", "documented", "Note R"], ["a", "missing", null]]);
    // One note on the run stands for both walls, so it is pointed out.
    expect(shared.sharedNotes).toEqual([{ runId: run, hostIds: ["b", "a"] }]);
    withUpgradePolicy(() => true, () => noted.ok({ type: "set_element_values", elementIds: ["bore"], values: { [NOTE]: "Note H" } }));
    const own = read(noted.head, { evidenceKey: NOTE });
    expect(at(own)).toEqual([["b", "documented", "Note R"], ["a", "documented", "Note H"], ["a", "missing", null]]);
    expect(own.sharedNotes).toEqual([]);
    expect(at(read(noted.head))[0]).toEqual(["b", "not_assessed", null]);
  });

  it("refuses in plain words", () => {
    const m = model(wall("a", 0), wall("b", 2000, "plain"));
    expect(ratedCrossings(m, { hostIds: ["b"] })).toEqual({ refused: "b isn't a wall or floor with a fire rating." });
    expect(ratedCrossings(m, { evidenceKey: " " })).toMatchObject({ refused: expect.stringContaining("evidenceKey is empty") });
    expect(ratedCrossingSheetSpec(m, { options: { hours: 1 } })).toMatchObject({ refused: expect.stringContaining("hours is not an option") });
    expect(ratedCrossingSheetSpec(model(wall("b", 0, "plain")), {})).toEqual({ refused: "No wall or floor in this model has a fire rating." });
  });

  it("redraws its sheet when a run is added, moved into a rated wall or noted", () => {
    withUpgradePolicy(() => true, () => {
      const m = twoLevels("rated-sheet");
      for (const c of [...types, wall("a", 0), wall("b", 2000, "plain"), pipe("p", [[1000, -1000, 1500], [1000, 1000, 1500]])]) m.ok(c);
      m.ok({ type: "create_sheet", sheetId: "s", number: "A-1", name: "Crossings", discipline: "architecture" });
      m.ok({ type: "add_field_block", itemId: "f", sheetId: "s", at: { x: 20, y: 20 }, textSize: 1.8, block: { template: "Rated crossings", title: "CROSSINGS", calc: { template: RATED_CROSSING_SHEET_ID, options: { evidenceKey: NOTE } } } });
      const redraws = (command: Raw): void => { const before = m.head; m.ok(command); expect(findImpactedSheets(before, m.head).map((i) => i.sheetId)).toContain("s"); };
      redraws(pipe("q", [[4000, -1000, 1500], [4000, 1000, 1500]]));
      redraws(hole("bore", "a", 1000, 150, 150, 1425, "round"));
      redraws({ type: "set_element_values", elementIds: ["bore"], values: { [NOTE]: "Note H" } });
      redraws({ type: "set_element_type", elementIds: ["b"], typeId: "w2h" } as Raw);
      expect(read(m.head, { evidenceKey: NOTE }).ratedCount).toBe(2);
    });
  });
});
