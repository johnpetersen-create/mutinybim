// SPDX-License-Identifier: Apache-2.0
/**
 * Live design metrics: area and cost before and after an edit.
 *
 * The script draws four floors on two levels, clear of anything else in the
 * model: a residential floor and an office floor on each level, except that
 * one office floor has no use yet. It reads the design metrics (gross area by
 * use and by level, element counts) priced with placeholder rates per area,
 * grows the Level 2 residential floor by 1,000 sf, reads them again and prints
 * the change. Then it makes a live design metrics schedule.
 *
 * The floor with no use counts in the gross area and by level, never by use,
 * and has no price: the cost names it under unpriced, never as zero. The rates
 * are PLACEHOLDERS and stay in this script: they are never written to the
 * model. The editor's metrics strip shows the same figures as you edit.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- design-metrics`.
 */
import { building, defineScript, documents, units, type DesignMetricsRead } from "@permitzip/bim-script";

const { ft } = units;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
// Plan in feet, far from anything else in the model.
const at = (x: number, y: number) => ({ x: ft(-3000 + x), y: ft(-3000 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

// PLACEHOLDER rates per area, for illustration only: the pro forma's uses[use].hardCost shape.
const RATES = {
  currency: "USD",
  uses: {
    residential: { hardCost: { amount: usd(210), per: "ft2" } },
    office_space: { hardCost: { amount: usd(245), per: "ft2" } },
  },
};

const sf = (m: { readonly value: number }) => Math.round(units.in_(m as Parameters<typeof units.in_>[0], "ft2"));

function summary(m: DesignMetricsRead) {
  return {
    revision: m.basis.revision,
    gross_sf: sf(m.grossArea.total),
    by_use_sf: Object.fromEntries(m.grossArea.byUse.map((u) => [u.use, sf(u.area)])),
    no_use: `${m.grossArea.untagged.count} floor(s), ${sf(m.grossArea.untagged.area)} sf`,
    by_level_sf: Object.fromEntries(m.grossArea.byLevel.map((l) => [l.level ?? "no level", sf(l.area)])),
    cost: m.cost.state === "priced" ? { total: m.cost.total, coverage: m.cost.coverage, unpriced: m.cost.unpriced.map((u) => `${u.what}: ${u.reason}`) } : m.cost.message,
    slabs: m.counts.byKind.slab ?? 0,
  };
}

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: live design metrics (area by use and level, cost under placeholder rates) before and after growing one floor." },
  run(ctx) {
    const levels = [0, 1].map((i) => {
      const name = `Level ${i + 1}`;
      const found = ctx.model.levels().find((l) => l.name === name);
      return found ? found.id : building.level(ctx, { name, elevation: ft(i * 12) });
    });
    const l1 = levels[0]!;
    const l2 = levels[1]!;
    building.floor(ctx, { level: l1, points: rect(0, 0, 100, 50), thickness: units.in(10), occupancy: "residential" }); // 5,000 sf
    building.floor(ctx, { level: l1, points: rect(0, 50, 100, 80), thickness: units.in(10), occupancy: "office_space" }); // 3,000 sf
    const res2 = building.floor(ctx, { level: l2, points: rect(0, 0, 100, 50), thickness: units.in(10), occupancy: "residential" }); // 5,000 sf
    building.floor(ctx, { level: l2, points: rect(0, 50, 100, 80), thickness: units.in(10) }); // 3,000 sf, no use yet

    const before = documents.designMetrics(ctx, { cost: RATES });
    ctx.report("Before", summary(before));

    // Grow the Level 2 residential floor to 100 x 60 ft: +1,000 sf.
    // Kernel commands take plain millimetres.
    const mm = rect(0, 0, 100, 60).map((p) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") }));
    // Keep the floor's own placement (level, offset, which face) and give it the new outline.
    const placed = ctx.model.find(res2) as { readonly placement?: object } | undefined;
    ctx.edit({ type: "set_element_placement", elementId: res2, placement: { ...placed?.placement, kind: "area", levelId: l2, outline: mm } as never });
    const after = documents.designMetrics(ctx, { cost: RATES });
    ctx.report("After", summary(after));

    const change = documents.designMetricsChange(before, after);
    ctx.report("Change", {
      gross_sf: "withheld" in change.grossArea ? change.grossArea.withheld : sf(change.grossArea.total),
      by_use_sf: "withheld" in change.grossArea ? null : Object.fromEntries(change.grossArea.byUse.map((u) => [u.use, sf(u.area)])),
      cost: "withheld" in change.cost ? change.cost.withheld : change.cost.amount,
    });
    // Without a cost basis the cost says so in words.
    ctx.report("Without rates", documents.designMetrics(ctx).cost);

    // A live schedule: it reads the model each time it prints, and never shows cost.
    documents.designMetricsSchedule(ctx, { name: "Design metrics (example)" });
  },
});
