/** @jest-environment node */
import { runPackLint } from "@permitzip/bim-pack";
import { RATING_RULES } from "../src/rules/rating";
import { RULE_IDS } from "../src";
import { TEST_RATING_TABLE, saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, refusal, setValues, wall } from "./helpers/model";

const set = openingsSet();

it("RED on ec7950a4: the 90-hour diagnostic must quote the field that actually supplied 90", () => {
  const model = apply(set, emptyModel("review-rating-source"), [
    level, wall("W", 0),
    door("D", "W", { "arch.fire_resistance": "legacy", "arch.fire_rating": "90" }),
  ]);
  const findings = runPackLint(model, set).filter((f) => f.rule === RULE_IDS.doorRatingUnreadable);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toContain('"90" (arch.fire_rating)');
});

it("RED on ec7950a4: a negative wall-hour count must make the rating check visibly inconclusive", () => {
  const base = apply(set, emptyModel("review-negative-hours"), [
    level, wall("W", 0, { values: { "arch.fire_resistance": 1 } }),
    door("D", "W", { "arch.fire_rating": "20 min" }), saveTable(),
  ]);
  expect(runPackLint(base, set).map((f) => f.rule)).toContain(RULE_IDS.doorRatingMismatch);
  const edited = apply(set, base, [setValues(["W"], { "arch.fire_resistance": -1 })]);
  expect(runPackLint(edited, set).map((f) => f.rule)).toContain(RULE_IDS.ratingNotChecked);
});

it("RED on ec7950a4: a long table name must leave the reason for a skipped check visible", () => {
  const model = apply(set, emptyModel("review-long-table-name"), [
    level, wall("W", 0, { values: { "arch.fire_resistance": 3 } }),
    door("D", "W", { "arch.fire_rating": "45 min" }),
    saveTable({ ...TEST_RATING_TABLE, name: "Synthetic review table ".repeat(8).trim() }),
  ]);
  const findings = runPackLint(model, set).filter((f) => f.rule === RULE_IDS.ratingNotChecked);
  expect(findings).toHaveLength(1);
  expect(findings[0]!.message.length).toBeLessThanOrEqual(160);
  expect(findings[0]!.message).toMatch(/no row/i);
});

describe("impossible or unsupported rating-table basis is not a door verdict (#2392)", () => {
  it("flags a contradictory table basis via openings.rating_not_checked (element scope, info) without manufacturing a door mismatch", () => {
    const ratingRule = RATING_RULES.find((r) => r.id === RULE_IDS.ratingNotChecked);
    expect(ratingRule).toMatchObject({
      id: "openings.rating_not_checked",
      scope: "element",
      severity: "info",
    });

    // Valid table control: 1 h wall with a 45 min (0.75 h >= 0.6 h) door passes with 0 rating findings.
    const validControl = apply(set, emptyModel("rating-basis-valid-control"), [
      level,
      wall("W", 0, { values: { "arch.fire_resistance": 1 } }),
      door("D", "W", { "arch.fire_rating": "45 min" }),
      saveTable(TEST_RATING_TABLE),
    ]);
    const controlFindings = runPackLint(validControl, set).filter(
      (f) => f.rule === RULE_IDS.ratingNotChecked || f.rule === RULE_IDS.doorRatingMismatch,
    );
    expect(controlFindings).toEqual([]);

    // Contradictory table basis on an UNRELATED 2 h row ([2, 1.25] vs [2, 1.5]) alongside the same valid 1 h door.
    const contradictoryTable = {
      ...TEST_RATING_TABLE,
      rows: [
        [1, 0.6],
        [2, 1.25],
        [2, 1.5],
      ],
    };
    const badBasis = apply(set, emptyModel("rating-basis-contradictory"), [
      level,
      wall("W", 0, { values: { "arch.fire_resistance": 1 } }),
      door("D", "W", { "arch.fire_rating": "45 min" }),
      saveTable(contradictoryTable),
    ]);
    const findings = runPackLint(badBasis, set);

    // Never manufactures a per-door compliance error.
    expect(findings.filter((f) => f.rule === RULE_IDS.doorRatingMismatch)).toEqual([]);

    // Never treats the invalid table as proof of a pass: emits info diagnostic naming the bad table basis.
    const notChecked = findings.filter((f) => f.rule === RULE_IDS.ratingNotChecked);
    expect(notChecked).toHaveLength(1);
    expect(notChecked[0]).toMatchObject({
      rule: "openings.rating_not_checked",
      severity: "info",
      elementIds: ["D", "W"],
    });
    expect(notChecked[0]?.message).toContain("rows for a 2 h wall disagree");
  });

  it("refuses an unsupported column unit at save time instead of accepting an unreadable table basis", () => {
    const base = apply(set, emptyModel("rating-basis-bad-unit"), [
      level,
      wall("W", 0, { values: { "arch.fire_resistance": 1 } }),
      door("D", "W", { "arch.fire_rating": "45 min" }),
    ]);
    const unsupportedUnitTable = {
      ...TEST_RATING_TABLE,
      columns: [
        { key: "wall_rating_hr", label: "Wall rating", unit: "ft" },
        { key: "min_door_rating_hr", label: "Minimum door rating", unit: "h" },
      ],
    };
    const why = refusal(set, base, saveTable(unsupportedUnitTable));
    expect(why).not.toBeNull();
    expect(why).toMatch(/hours or minutes/i);

    // Because the unsupported table was refused, linting the unchanged model still reports no rating table saved (never a silent pass).
    const findings = runPackLint(base, set);
    expect(findings.filter((f) => f.rule === RULE_IDS.doorRatingMismatch)).toEqual([]);
    const notChecked = findings.filter((f) => f.rule === RULE_IDS.ratingNotChecked);
    expect(notChecked).toHaveLength(1);
    expect(notChecked[0]?.message).toMatch(/no rating table is saved/i);
  });
});
