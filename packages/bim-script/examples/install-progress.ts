// SPDX-License-Identifier: Apache-2.0
/**
 * Installed status per element, and progress against the 4D plan (#2291).
 *
 * The script draws four walls and puts them in two dated construction
 * stages: the east walls from 2027-01-04 to 2027-01-29, with 20% complete
 * entered by hand, and the west walls through February. It records two east
 * walls installed on 2027-01-10 and one of them inspected on 2027-01-20, then
 * reads progress on 2027-01-31.
 *
 * Counted by hand: the east stage is due done by then and two of its three
 * walls are installed, so 66.7% by count and by length (the walls are the
 * same length). That is more than 10 points from the 20% entered, so the read
 * says they disagree. The third east wall is late. The west stage hasn't
 * started, so nothing there is late.
 *
 * Each step keeps its own day, so the inspection doesn't erase the install.
 * Recording the install again with another day is refused unless you pass
 * replace: true. The stage's entered percent is never changed.
 *
 * Last, it places the same table on a new sheet as a live block: the block
 * stores only the day, and reads the model each time the sheet draws.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- install-progress`.
 */
import { building, defineScript, documents, schedule, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    on: { type: "text", label: "Day to read progress on (YYYY-MM-DD)", default: "2027-01-31", maxLength: 10 },
  },
  notes: { publicNote: "Worked example: walls recorded installed and inspected, read against two dated stages, and a live progress table on a sheet." },
  run(ctx, { on }) {
    // Far from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (x: number, y: number) => ({ x: mm(260_000 + x), y: mm(y) });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: m(0) });
    const wall = (x: number) => building.wall(ctx, { level, from: at(x, 0), to: at(x, 4000), thickness: mm(150), height: m(3) });
    const east = [wall(0), wall(3000), wall(6000)];
    const west = [wall(9000)];

    const eastStage = schedule.addStage(ctx, { name: "Example east walls", plannedStart: "2027-01-04", plannedFinish: "2027-01-29", percentComplete: 20, elementIds: east });
    const westStage = schedule.addStage(ctx, { name: "Example west walls", plannedStart: "2027-02-01", plannedFinish: "2027-02-26", elementIds: west });

    schedule.setInstallStatus(ctx, [east[0]!, east[1]!], { status: "installed", on: "2027-01-10", by: "Framing crew" });
    schedule.setInstallStatus(ctx, [east[0]!], { status: "inspected", on: "2027-01-20", by: "Site inspector" });

    const progress = schedule.progress(ctx, { on, stages: [eastStage, westStage] });
    ctx.report("Progress", progress.stages.map((s) => ({
      stage: s.name,
      plan: `${s.plannedState} (${s.plannedPercent ?? "-"}% of its span)`,
      installed: `${s.installed} of ${s.elementCount} (${s.inspected} inspected)`,
      byCount: s.percentByCount,
      byQuantity: s.percentByQuantity,
      recorded: s.recordedPercent,
      disagree: s.disagreement ? `${s.disagreement.difference} points apart` : "no",
      late: s.late,
    })));
    ctx.report("Totals", progress.totals);
    ctx.report("East wall 1, read back", schedule.installStatus(ctx, [east[0]!]).rows[0]);

    const block = schedule.progressBlock({ on, stages: [eastStage, westStage] });
    const sheet = documents.sheet(ctx, { number: "G-989", name: "EXAMPLE INSTALLED PROGRESS (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(40) }, { title: `INSTALLED AGAINST PLAN ON ${on}`, options: block.options, textSize: units.mm(1.8) });
    ctx.label(`Recorded 2 walls installed; progress on ${on} placed live on G-989`);
  },
});
