// SPDX-License-Identifier: Apache-2.0
/**
 * Why a soft clash passed or failed: the numbers behind one pair.
 *
 * checks.clashes says whether a pair is too close. checks.clearanceEvidence
 * says why, the way the soft clash check reads the pair: how each body was
 * measured (exact, or a round section on 12 corners on its curve and how far
 * the curve can stand outside them), the clearance the check holds the pair
 * to, the gap measured on the solids and the least the real gap can be. It
 * tests nothing and changes nothing.
 *
 * This draws a 20 x 12 in. supply duct, a 12 in. round return-air duct beside
 * its bottom corner with a real gap of `gap_mm` (22 mm by default, inside the
 * 1 in. clearance between services), and a rectangular return-air duct the
 * same distance off its other side. The round pair is reported though its
 * corners clear 1 in.: its least gap is inside. The rectangular pair is exact.
 * Set `gap_mm` to 30 and both pass.
 *
 * Run it: `npm run example -- clearance-evidence`. On the Showcase, sheet
 * G-465 prints the same read for two ducts, live.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
/** A point in mm from a corner well away from anything else on the model. */
const at = (x: number, y: number) => ({ x: mm(-121_920 + x), y: mm(-91_440 + y) });

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: { gap_mm: { type: "number", label: "Real gap from each return duct to the supply duct, mm", default: 22, min: 5, max: 60 } },
  notes: { publicNote: "Draw two return ducts just inside the clearance of a supply duct and read why the soft clash check reports each." },
  run(ctx, { gap_mm }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const supply = { width: 20 * 25.4, height: 12 * 25.4, centre: 8 * 304.8 };
    const round = 12 * 25.4;
    // The round duct's centre stands off the supply duct's bottom corner by the same across and down.
    const off = (gap_mm + round / 2) / Math.SQRT2;
    const run = (id: string, kind: string, size: ReturnType<typeof routes.rect>, y: number, z: number) =>
      routes.along(ctx, { level, domain: "duct", size, system: { id, kind, name: id }, height: mm(z), points: [{ ...at(0, y), height: mm(z) }, { ...at(16 * 304.8, y), height: mm(z) }] });
    const sa = run("Evidence example supply", "supply_air", routes.rect(mm(supply.width), mm(supply.height)), 0, supply.centre);
    const roundRa = run("Evidence example round return", "return_air", routes.round(mm(round)), supply.width / 2 + off, supply.centre - supply.height / 2 - off);
    const rectRa = run("Evidence example rect return", "return_air", routes.rect(mm(8 * 25.4), mm(supply.height)), -(supply.width / 2 + gap_mm + 4 * 25.4), supply.centre);

    const soft = checks.clashes(ctx, { types: ["soft"], ids: [sa.segment(1)], involving: true, scope: "all" });
    ctx.report("Soft clash check", soft.length ? soft.map((f) => f.message) : "No finding");
    const roundPair = checks.clearanceEvidence(ctx, { first: roundRa.segment(1), second: sa.segment(1) });
    const rect = checks.clearanceEvidence(ctx, { first: rectRa.segment(1), second: sa.segment(1) });
    ctx.report("Why: round return and supply", roundPair);
    ctx.report("Why: rectangular return and supply", rect);
    const verdict = (e: typeof rect) => e.status !== "measured" ? e.status : e.least && e.clearance && e.least.value < e.clearance.value ? "inside the clearance" : "clear";
    ctx.label(`At ${gap_mm} mm: round pair ${verdict(roundPair)}, rectangular pair ${verdict(rect)}`);
  },
});
