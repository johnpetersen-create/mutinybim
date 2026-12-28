// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Trim cut from bought lengths. The room is 5,800 × 3,800 inside, with a 900 door in the south wall, so its
 * baseboard is 5800, 3800, 3800 and the two sides of the door: 1450 and 3450. That is 18,300.
 */
import { trimStockTakeoff, withUpgradePolicy, type BimElement, type ModelState, type TrimStockLine, type TrimStockOptions, type Vec2 } from "../src";
import { withPackSet } from "../src/packs";
import { executeSpaceDesignCommand } from "../src/spaces/space-commands";
import { BUILTINS, box, modelWith, wall } from "./a13b-fixtures";

const run = <T>(fn: () => T): T => withPackSet(BUILTINS, () => withUpgradePolicy(() => true, fn));
const door = (hostId: string, offset: number, width = 900): BimElement =>
  ({ id: `d-${hostId}`, kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, hostId, openingType: "door", offset, width, height: 2100, values: { "opening.sill_mm": 0 } }) as unknown as BimElement;
function room(walls: readonly BimElement[], openings: readonly BimElement[], seed: Vec2 = { x: 2500, y: 1500 }): ModelState {
  const made = run(() => executeSpaceDesignCommand(modelWith(walls), { type: "place_space_in_walls", spaceId: "s-1", levelId: "L1", seed, number: "101", name: "Office" }));
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, elements: { ...made.model.elements, ...Object.fromEntries(openings.map((o) => [o.id, o])) } };
}
const OPTIONS: TrimStockOptions = { baseboardHeightMm: 100, stockMm: [2400, 4800, 6000], kerfMm: 3 };
const office = room(box("w", 0, 0, 6000, 4000), [door("w-s", 2000)]);
function baseboard(options: Partial<TrimStockOptions> = {}, model = office): TrimStockLine {
  const line = run(() => trimStockTakeoff(model.elements, { ...OPTIONS, ...options })).lines.find((l) => l.trim === "baseboard");
  if (!line) throw new Error("no baseboard");
  return line;
}
const lengths = (l: TrimStockLine) => l.cuts.map((c) => Math.round(c.cutMm)).sort((a, b) => b - a);

describe("trimStockTakeoff", () => {
  it("keeps the better offcut layout and accounts for allowances when choosing joint positions", () => {
    const m = room(box("w", 0, 0, 5000, 2600), []);
    const options = { stockMm: [2400, 3600], shortestJoinedMm: 1200 };
    expect(lengths(baseboard(options, m))).toEqual(Array(6).fill(2400));
    const withEnds = baseboard({ ...options, allowanceMm: 10 }, m);
    expect(withEnds.cuts.every(c => c.cutMm === c.netMm + 10)).toBe(true);
    expect(withEnds.cuts.every(c => c.netMm >= 1200)).toBe(true);
    expect(withEnds.plan.netMm).toBe(14460);
    const narrow = room(box("w", 0, 0, 5000, 1250), [], { x: 2500, y: 600 });
    // Each 1200 piece shares a stick with a short wall. Six whole sticks cost more.
    expect(baseboard(options, narrow).plan.boughtMm).toBe(12000);
  });

  it("cuts each stretch whole, from the least length that can be bought", () => {
    const line = baseboard();
    expect(lengths(line)).toEqual([5800, 3800, 3800, 3450, 1450]);
    expect(line.cuts.map((c) => c.key).sort()).toEqual(["101 B1", "101 B2", "101 B3", "101 B4", "101 B5"]);
    // 5800 needs a 6000. Two 3800s and the 3450 each need a 4800 or longer, and only a 6000 also takes the 1450.
    // 6000 + 6000 + 4800 + 4800 = 21,600, against 6000 + 3 × 4800 + 2400 = 22,800.
    expect(line.buy).toEqual([{ stockMm: 6000, count: 2 }, { stockMm: 4800, count: 2 }]);
    expect(line.plan).toMatchObject({ boughtMm: 21600, least: true });
    expect(line.plan.netMm).toBeCloseTo(18300, 3);
    expect(line.plan.boughtMm).toBeCloseTo(line.plan.netMm + line.plan.kerfMm + line.plan.offcutMm, 6);
  });

  it("adds the allowance to every piece", () => {
    const line = baseboard({ allowanceMm: 50 });
    expect(lengths(line)).toEqual([5850, 3850, 3850, 3500, 1500]);
    expect(line.cuts.reduce((sum, c) => sum + c.netMm, 0)).toBeCloseTo(18300, 6);
  });

  it("reports a stretch longer than any stock length, and joins it only when told how short a piece may be", () => {
    const whole = run(() => trimStockTakeoff(office.elements, { ...OPTIONS, stockMm: [4800] }));
    expect(whole.complete).toBe(false);
    expect(whole.lines[0]?.tooLong.map((c) => Math.round(c.netMm))).toEqual([5800]);
    expect(whole.lines[0]?.cuts).toHaveLength(4);
    const line = baseboard({ stockMm: [4800], shortestJoinedMm: 1200, allowanceMm: 10 });
    expect(line).toMatchObject({ joints: 1, tooLong: [] });
    // 4790 + 10 fills a length. The other 1010 is under 1200, so the first piece gives some up.
    expect(line.cuts.filter((c) => c.key.includes(".")).map((c) => Math.round(c.netMm))).toEqual([4600, 1200]);
  });

  it("runs one piece across two walls in one line", () => {
    const at = (x: number, y: number): Vec2 => ({ x, y });
    const split = room([wall("a", at(0, 0), at(2000, 0)), wall("b", at(2000, 0), at(6000, 0)), wall("e", at(6000, 0), at(6000, 4000)), wall("n", at(6000, 4000), at(0, 4000)), wall("w", at(0, 4000), at(0, 0))], []);
    const line = baseboard({}, split);
    expect(lengths(line)).toEqual([5800, 5800, 3800, 3800]);
    expect(line.cuts.some((c) => c.hostIds.length === 2)).toBe(true);
  });

  it("is complete only when every edge was measured", () => {
    expect(run(() => trimStockTakeoff(office.elements, OPTIONS)).complete).toBe(true);
    const unknown = run(() => trimStockTakeoff(room(box("w", 0, 0, 6000, 4000), [door("w-s", 2000, 0)]).elements, OPTIONS));
    expect(unknown).toMatchObject({ complete: false, lines: [{ issues: [{ problem: "unknown_opening", spaceId: "s-1" }] }] });
    expect(run(() => trimStockTakeoff(office.elements, { ...OPTIONS, spaceIds: ["gone"] }))).toEqual({ lines: [], notMeasured: [{ spaceId: "gone", reason: "not_found" }], complete: false });
  });

  it("refuses inputs it can't cut from", () => {
    const bad = (o: Partial<TrimStockOptions>) => () => run(() => trimStockTakeoff(office.elements, { ...OPTIONS, ...o }));
    expect(bad({ stockMm: [] })).toThrow(/at least one stock length/);
    expect(bad({ stockMm: [0] })).toThrow(/more than 0/);
    expect(bad({ kerfMm: -1 })).toThrow(/saw cut/);
    expect(bad({ allowanceMm: 6000 })).toThrow(/allowance/);
    expect(bad({ shortestJoinedMm: 7000 })).toThrow(/shortest joined/);
  });
});
