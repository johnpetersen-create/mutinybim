// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState, type Wall } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { RATED_OPENINGS_SHEET, ratedOpenings, ratedOpeningsSheetSpec, type RatedOpenings, type RatedOpeningsRow } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
/** Made up. */
const ROWS: readonly RatedOpeningsRow[] = [{ wall: "1 hr", door: "45 min", window: "45 min" }, { wall: "2 hr", door: "1-1/2 hr", window: "not allowed" }];

/** One 30 ft wall, 1 hour by its type, with a door at 5 ft. */
class Hall {
  head: ModelState = { modelId: "rated", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() {
    this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_element_type", typeId: "t-1hr", name: "1 hour wall", forKinds: ["wall"], values: { "arch.fire_resistance": 1 } });
    this.wall("w", 0, { typeId: "t-1hr" }).wall("plain", 10, {});
    this.opening("d", "door", 5, 3, "45 min").opening("plain-door", "door", 5, 3, undefined, "plain");
  }
  wall(id: string, y: number, more: object): this {
    return this.ok({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: y * FT }, end: { x: 30 * FT, y: y * FT } }, size: { heightMm: 9 * FT, thicknessMm: 150 }, ...more });
  }
  opening(id: string, openingType: string, s: number, width: number, rating?: string, hostId = "w"): this {
    return this.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType, mark: id.toUpperCase(), hostId, s: s * FT, side: 1, size: { widthMm: width * FT, heightMm: 6 * FT }, ...(rating === undefined ? {} : { values: { "arch.fire_rating": rating } }) });
  }
  set(id: string, values: object): this {
    return this.ok({ type: "set_element_values", elementIds: [id], values });
  }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-28T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
}
function review(h: Hall, more: object = {}): RatedOpenings {
  const r = ratedOpenings(h.head.elements, { levelId: "L1", source: "Example", rows: ROWS, ...more });
  if ("refused" in r) throw new Error(r.refused);
  return r;
}
const found = (r: RatedOpenings) => r.problems.map((p) => [p.problem, p.elementIds[0]]);

describe("ratedOpenings", () => {
  it("holds a door to its wall's rating, just met and just missed, and leaves an unrated wall alone", () => {
    const r = review(new Hall());
    expect(r.openings).toEqual([{ id: "d", mark: "D", kind: "door", wallId: "w", wallHours: 1, hours: 0.75, neededHours: 0.75, status: "enough" }]);
    expect(r.walls.map((w) => w.id)).toEqual(["w"]);
    expect(r.problems).toEqual([]);
    const short = review(new Hall().set("d", { "arch.fire_rating": "44 min" }));
    expect(short.problems).toEqual([{ problem: "rating_short", elementIds: ["d", "w"], message: "D in the 1 hr wall w needs 45 min and is rated 44 min." }]);
  });

  it("checks windows and open passages, which nothing did", () => {
    const h = new Hall().opening("g", "window", 13, 4).opening("p", "opening", 22, 4);
    expect(found(review(h))).toEqual([["rating_missing", "g"], ["open", "p"]]);
    expect(review(h).openings.map((o) => [o.mark, o.status])).toEqual([["G", "short"], ["P", "not_known"], ["D", "enough"]]);
    expect(found(review(h.set("g", { "arch.fire_rating": "45 min" })))).toEqual([["open", "p"]]);
    // In a 2 hour wall no window is allowed, whatever it is rated.
    expect(found(review(h.set("w", { "arch.fire_resistance": 2 })))).toEqual([["rating_short", "d"], ["not_allowed", "g"], ["open", "p"]]);
  });

  it("reads NR as no rating, and never takes text or a bare number for a time", () => {
    expect(found(review(new Hall().set("d", { "arch.fire_rating": "NR" })))).toEqual([["rating_missing", "d"]]);
    // 90 with no unit is 90 hours, so it is asked about and not passed.
    expect(review(new Hall().set("d", { "arch.fire_rating": "90" }))).toMatchObject({ openings: [{ status: "not_known", hours: null }], problems: [{ problem: "rating_not_read" }] });
    expect(found(review(new Hall().set("d", { "arch.fire_rating": "B label" })))).toEqual([["rating_not_read", "d"]]);
    expect(found(review(new Hall().set("w", { "arch.fire_resistance": 60 })))).toEqual([["wall_rating_not_read", "w"]]);
  });

  it("asks for a missing row once, not once a door", () => {
    const h = new Hall().opening("e", "door", 13, 3).set("w", { "arch.fire_resistance": 3 });
    expect(review(h).problems).toEqual([{ problem: "no_row", elementIds: ["d", "e"], message: "Give what Example asks of a door in a 3 hr wall." }]);
  });

  it("does not round a different duration into a passing rule", () => {
    expect(found(review(new Hall(), { rows: [{ wall: "59.6 min", door: "45 min" }] }))).toEqual([["no_row", "d"]]);
    expect(() => review(new Hall(), { rows: [{ wall: "1 hr", door: 45 }] })).toThrow(/text with units/);
  });

  it("adds up the width of a wall's openings: 3 + 4.5 ft of 30 is 25%", () => {
    const h = new Hall().opening("g", "window", 13, 4.5, "45 min");
    expect(found(review(h, { maxWidthPercent: 25 }))).toEqual([]);
    expect(review(h, { maxWidthPercent: 24.9 }).problems[0]?.message).toBe("Openings take 25.0% of wall w's length. Example allows 24.9%.");
  });

  it("applies a phase to hosts and openings before counting widths or reporting problems", () => {
    const h = new Hall().opening("g", "window", 13, 4).opening("p", "opening", 22, 4)
      .wall("gone", 20, { typeId: "t-1hr" }).opening("old", "door", 6, 3, undefined, "gone")
      .wall("future", 30, { typeId: "t-1hr" });
    h.ok({ type: "create_phase", phaseId: "later", name: "Expansion", after: "phase-new" });
    h.ok({ type: "set_element_phases", ids: ["w", "d"], phaseCreated: "phase-existing" });
    h.ok({ type: "set_element_phases", ids: ["g", "old", "gone"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    h.ok({ type: "set_element_phases", ids: ["future", "p"], phaseCreated: "later" });
    const all = review(h);
    expect(all.walls.map((w) => w.id)).toEqual(["future", "gone", "w"]);
    expect(all.openings).toHaveLength(4);
    const complete = review(h, { phaseId: "phase-new", maxWidthPercent: 10 });
    expect(complete.problems).toEqual([]);
    expect(complete.walls).toHaveLength(1);
    expect(complete.walls[0]).toMatchObject({ id: "w", openingsMm: 3 * FT });
    expect(complete.openings.map((o) => o.id)).toEqual(["d"]);
    expect(review(h, { phaseId: "phase-new", phaseFilterId: "pf-existing-demo" }).openings.map((o) => o.id).sort()).toEqual(["d", "g", "old"]);
    expect(review(h, { phaseId: "later" }).openings.map((o) => o.id).sort()).toEqual(["d", "p"]);
    const request = { subjectId: asElementId("L1"), options: { source: "Example", rows: "1 hr/45 min/45 min", phaseId: "phase-new" } };
    const block = ratedOpeningsSheetSpec(h.head, request);
    if ("refused" in block) throw new Error(block.refused);
    expect(block.sections?.[0]?.rows.map((r) => r[0])).toEqual(["D"]);
    expect(block.reads).toEqual(expect.arrayContaining(["w", "g", "p", "gone", "future", "later"]));
    expect(block.citations).toContainEqual(expect.objectContaining({ note: expect.stringMatching(/New construction.*Show complete/) }));
  });

  it("refuses stale phase or filter references instead of silently changing the inventory", () => {
    const h = new Hall();
    expect(() => review(h, { phaseId: "missing" })).toThrow(/phase/i);
    expect(() => review(h, { phaseId: "phase-new", phaseFilterId: "missing" })).toThrow(/filter/i);
    expect(() => review(h, { phaseFilterId: "pf-complete" })).toThrow(/phaseId/);
  });

  it("prints as a block, watches every wall on the level, and refuses what it can't read", () => {
    const { head } = new Hall();
    const block = (options: Record<string, string | number | boolean>) => ratedOpeningsSheetSpec(head, { subjectId: asElementId("L1"), options });
    const spec = block({ source: "Example", rows: "1 hr/45 min/45 min; 2 hr/1-1/2 hr/not allowed", maxWidthPercent: 25 });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.[0]?.rows).toEqual([["D", "Door", "w", "1 hr", "45 min", "45 min", "Enough"]]);
    expect(spec.reads).toEqual(expect.arrayContaining(["w", "plain", "d", "plain-door", "t-1hr"]));
    const added = new Hall().wall("new", 20, {}).head.elements["new"] as Wall;
    expect(RATED_OPENINGS_SHEET.additionalReads?.(head, { subjectId: asElementId("L1") })(added)).toBe(true);
    const later = new Hall().opening("later", "door", 13, 3).head.elements["later"];
    expect(later && RATED_OPENINGS_SHEET.additionalReads?.(head, { subjectId: asElementId("L1") })(later)).toBe(true);
    expect(block({ source: "Example" })).toMatchObject({ refused: expect.stringContaining("rows") });
    expect(block({ source: "Example", rows: "1 hr" })).toMatchObject({ refused: expect.stringContaining("rows is text") });
    expect(block({ source: "Example", rows: "tall/45 min" })).toMatchObject({ refused: expect.stringContaining('"tall"') });
    expect(block({ source: "Example", rows: "1 hr/45 min; 60 min/45 min" })).toMatchObject({ refused: expect.stringContaining("Keep one") });
    expect(block({ source: "Example", rows: "1-2/3 hr/45 min; 100 min/60 min" })).toMatchObject({ refused: expect.stringContaining("Keep one") });
    expect(ratedOpenings(head.elements, { levelId: "w", source: "x", rows: ROWS })).toMatchObject({ refused: expect.stringContaining("not a level") });
  });
});
