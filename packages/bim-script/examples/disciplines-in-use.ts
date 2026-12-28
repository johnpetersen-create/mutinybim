// SPDX-License-Identifier: Apache-2.0
/**
 * Which disciplines a model draws. checks.disciplinesInUse reads each
 * element's class and counts the elements of every discipline; elements no
 * class covers (type records, viewports) are counted by kind, not dropped.
 *
 * The editor's Focused layout reads the same thing: it shows a trade's tab
 * only when the model draws that trade. This script reads a blank model (no
 * trade yet), draws one wall (and a level, if there is none), and reads
 * again: Architecture joins the list, so Focused would now show the
 * Architecture tab. A level is a datum, counted under General.
 *
 * Run locally with `npm run example -- disciplines-in-use`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Read the disciplines the model draws, draw a wall, read again");
    const before = checks.disciplinesInUse(ctx);
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(6), height: ft(10) });
    const after = checks.disciplinesInUse(ctx);
    const words = (r: typeof before) => r.disciplines.map((d) => `${d.label}: ${d.elements}`);
    ctx.report("Disciplines before the wall", { disciplines: words(before), unclassified: before.unclassified });
    ctx.report("Disciplines after the wall", { disciplines: words(after), unclassified: after.unclassified });
    const joined = after.disciplines.filter((d) => !before.disciplines.some((b) => b.discipline === d.discipline)).map((d) => d.label);
    ctx.report("Newly drawn disciplines", joined.length > 0 ? joined : ["none"]);
  },
});
