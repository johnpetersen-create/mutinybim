/** @jest-environment node */
// Gauntlet m15: a 20 min door in a 2 h wall is flagged, a 20 min door in a 0.75 h wall is not, once the model saves a
// rating table; without one, both doors say the rating wasn't checked. Made-up table values, no code.
import { runPackLint } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { RULE_IDS } from "../src";
import { TEST_RATING_TABLE, saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, wall } from "./helpers/model";

const set = openingsSet();
const TABLE = { ...TEST_RATING_TABLE, rows: [[0.75, 0.33], [2, 1.25]] };

function twoDoors(extra: readonly unknown[]): ModelState {
  return apply(set, emptyModel("openings-m15"), [
    level,
    wall("W-A", 0, { values: { "arch.fire_resistance": 2 } }),
    wall("W-B", 1, { values: { "arch.fire_resistance": 0.75 } }),
    door("D-A", "W-A", { "arch.fire_rating": "20 min", "architecture.door_operation": "SINGLE_SWING_LEFT" }),
    door("D-B", "W-B", { "arch.fire_rating": "20 min", "architecture.door_operation": "SINGLE_SWING_LEFT" }),
    ...extra,
  ]);
}

const rulesOn = (m: ModelState, id: string) =>
  runPackLint(m, set)
    .filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes(id))
    .map((f) => f.rule)
    .sort();

describe("Gauntlet m15: a door rated below its wall", () => {
  it("with a rating table: the door in the 2 h wall is flagged, the door in the 0.75 h wall is clean", () => {
    const m = twoDoors([saveTable(TABLE)]);
    expect(rulesOn(m, "D-A")).toStrictEqual([RULE_IDS.doorRatingMismatch]);
    expect(rulesOn(m, "D-B")).toStrictEqual([]);
  });

  it("with no rating table: both doors say the rating wasn't checked, and neither is passed or failed", () => {
    const m = twoDoors([]);
    expect(rulesOn(m, "D-A")).toStrictEqual([RULE_IDS.ratingNotChecked]);
    expect(rulesOn(m, "D-B")).toStrictEqual([RULE_IDS.ratingNotChecked]);
  });
});
