// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- rated-openings
 * Checks a door, a window and an open passage in a fire-rated wall.
 * The ratings asked for are made up. Take yours from the building code you use.
 */
import { building, defineScript, documents, units, type RatedOpenings } from "@permitzip/bim-script";

const { ft, mm } = units;
const RULE = { source: "Example ratings only", rows: [{ wall: "1 hr", door: "45 min", window: "45 min" }], maxWidthPercent: 50 };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-1139", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a sample fire-rated wall with a door, a window and an open passage, and check their ratings." });
    const level = building.level(ctx, { name: "Rated wall study", elevation: ft(460), buildingStory: false });
    const wall = building.walls(ctx, { level, height: ft(10), thickness: units.in(6), points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }], label: "RW-1", values: { "arch.fire_resistance": 1 } }).element(1);
    building.door(ctx, { wall, along: ft(5), width: ft(3), height: ft(7), mark: "RD-1", fireRating: "45 min" });
    building.window(ctx, { wall, along: ft(13), width: ft(4), height: ft(4), sill: ft(3), mark: "RW-A" });
    building.opening(ctx, { wall, along: ft(23), width: ft(4), height: ft(7), mark: "CO-1" });

    const tell = (title: string, r: RatedOpenings) => ctx.report(title, { openings: r.openings.map((o) => `${o.mark} ${o.status}`), problems: r.problems.map((p) => p.message) });
    tell("As drawn", building.ratedOpenings(ctx, { level, ...RULE }));

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "RATED OPENINGS" });
    documents.placeCalcBlock(ctx, sheet, "architecture.rated_openings", { x: mm(20), y: mm(20) }, {
      subjectId: level, title: "OPENINGS IN RATED WALLS", options: { source: RULE.source, rows: "1 hr/45 min/45 min", maxWidthPercent: RULE.maxWidthPercent },
    });
    ctx.label("Openings in a rated wall checked");
  },
});
