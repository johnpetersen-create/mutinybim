// SPDX-License-Identifier: Apache-2.0
/**
 * Check a lighting sheet the way it prints. A sample office on a level of its
 * own gets one troffer, a plan with a normal lighting heatmap, and a
 * sheet that places the plan. The photometric-sheet-incomplete check warns
 * that no photometric summary schedule is on the sheet. The script then places
 * one, and the check finds nothing.
 *
 * The same check warns when the plan's overlay draws nothing on the sheet (its
 * level or crop misses the lit rooms) and when the summary there has no rows.
 * Showcase sheet E-209 draws it live for E-203. It needs the whole model, so
 * the script reads everything.
 *
 * Run locally with `npm run example -- lighting-sheet-check`.
 */
import { building, checks, defineScript, documents, electrical, equipment, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const RULE = "photometric-sheet-incomplete";
// Plan in feet, clear of anything else in the model.
const at = (x: number, y: number) => ({ x: ft(2600 + x), y: ft(2600 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Check a sample lighting sheet for its overlay and summary schedule");
    ctx.note({ publicNote: "Add a sample office with one troffer, a lighting plan and a sheet, check the sheet, then place the photometric summary schedule it lacked." });
    const level = building.level(ctx, { name: "Lighting sheet sample", elevation: ft(700) });
    const outline = [at(0, 0), at(20, 0), at(20, 14), at(0, 14)];
    building.walls(ctx, { level, points: outline, closed: true, thickness: units.in(5), height: ft(10) });
    building.room(ctx, { level, number: "L-1", name: "Sample office", outline });
    const light = equipment.place(ctx, { level, type: "builtin:troffer-2x4-led-em@1", at: at(10, 7), height: ft(9), mark: "LT-1" });
    electrical.setLuminaireIes(ctx, light, { profile: "troffer_2x4_led" });

    const plan = documents.planView(ctx, { level, name: "Sample lighting plan", discipline: "electrical", scale: 48 });
    electrical.enablePhotometricOverlay(ctx, plan, { mode: "normal", showHeatmap: true, gridSpacing: ft(2) });
    const sheet = documents.sheet(ctx, { number: "E-900", name: "SAMPLE LIGHTING" });
    documents.place(ctx, sheet, plan, { x: mm(200), y: mm(250) });

    // The check needs every room and light, but only this sheet needs drawing.
    const check = () => checks.clashes(ctx, { onlyRules: [RULE], ids: [sheet], involving: true });
    const before = check();
    ctx.report("Lighting sheet: before", before.map((f) => f.message));

    // Place the photometric summary on the same sheet; its rows are the model's rooms.
    const summary = documents.formSchedule(ctx, { kind: "photometric_summary" });
    documents.place(ctx, sheet, summary, { x: mm(620), y: mm(250) });
    const after = check();
    ctx.report("Lighting sheet: after", after.length === 0 ? "No findings: the overlay draws and the summary has rows." : after.map((f) => f.message));
  },
});
