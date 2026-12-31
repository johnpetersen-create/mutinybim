// SPDX-License-Identifier: Apache-2.0
/**
 * The installed-status view filter (#2291): the classes the editor colours
 * the live model by, read from a script.
 *
 * The script draws four walls and puts three of them in a construction
 * stage planned from 2027-01-04 to 2027-01-29. It records one wall
 * installed on 2027-01-10 and inspected on 2027-01-20, and the fourth wall,
 * in no stage, installed on 2027-01-12. It then reads the filter on
 * 2027-01-31.
 *
 * Counted by hand: the stage's finish has passed, so its two walls with no
 * install are late; the inspected wall is inspected; the wall in no stage is
 * installed, because it has a record. Nothing is not started. In the editor,
 * Manage, then Colour by installed status, colours the same walls with the
 * theme's status colours.
 *
 * Last, it places the key on a new sheet as a live block: each class with
 * its count, named rather than coloured, read again each time it draws.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- install-status-filter`.
 */
import { building, defineScript, documents, schedule, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    on: { type: "text", label: "Day to colour by (YYYY-MM-DD)", default: "2027-01-31", maxLength: 10 },
  },
  notes: { publicNote: "Worked example: walls recorded installed and inspected, classed the way the editor's installed-status filter colours them." },
  run(ctx, { on }) {
    // Far from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (x: number, y: number) => ({ x: mm(280_000 + x), y: mm(y) });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: m(0) });
    const wall = (x: number) => building.wall(ctx, { level, from: at(x, 0), to: at(x, 4000), thickness: mm(150), height: m(3) });
    const staged = [wall(0), wall(3000), wall(6000)];
    const loose = wall(9000);

    schedule.addStage(ctx, { name: "Example filter walls", plannedStart: "2027-01-04", plannedFinish: "2027-01-29", elementIds: staged });
    schedule.setInstallStatus(ctx, [staged[0]!], { status: "installed", on: "2027-01-10", by: "Framing crew" });
    schedule.setInstallStatus(ctx, [staged[0]!], { status: "inspected", on: "2027-01-20", by: "Site inspector" });
    schedule.setInstallStatus(ctx, [loose], { status: "installed", on: "2027-01-12", by: "Framing crew" });

    const mine = new Set([...staged, loose]);
    const filter = schedule.installStatusFilter(ctx, { on });
    ctx.report("Filter classes for this example's walls", filter.groups.map((g) => ({
      class: g.label,
      walls: g.elementIds.filter((id) => mine.has(id)).length,
    })));
    ctx.report("Whole model", { on: filter.on, classed: filter.classed, unreadable: filter.problems.length });

    const key = schedule.installStatusKeyBlock({ on });
    const plan = documents.planView(ctx, { level, name: `Installed status plan (${on})`, scale: 100 });
    documents.setView(ctx, plan, {
      installStatusFilter: { on, display: { not_started: "halftone" }, other: "halftone", hatch: true },
    });
    documents.setCrop(ctx, plan, { from: at(-1000, -1000), to: at(10_500, 5000) });
    const settings = documents.viewSettings(ctx, plan);
    ctx.report("Saved view filter", settings.installStatusFilter);

    const sheet = documents.sheet(ctx, { number: "G-999", name: "EXAMPLE INSTALLED STATUS KEY (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, key.template, { x: units.mm(19), y: units.mm(30) }, { title: `INSTALLED STATUS ON ${on}`, options: key.options, textSize: units.mm(1.8) });
    documents.place(ctx, sheet, plan, { x: units.mm(190), y: units.mm(185) }, 100);
    ctx.label(`Colour-by-status classes on ${on} for 4 example walls; hatched plan & key placed live on G-999`);
  },
});
