// SPDX-License-Identifier: Apache-2.0
/**
 * An inspection checklist read from the model.
 *
 * Before a ceiling closes, someone walks the floor checking each damper. The
 * script places two fire dampers and a volume damper on Level 1 (the volume
 * damper outside the corridor) and one damper on Level 2, draws a mechanical
 * plan of Level 1 on a sheet, then reads an "above-ceiling" checklist for
 * Level 1's dampers and makes a live schedule of it. Then it narrows the
 * walk: two grid lines and a construction stage, and a checklist of the
 * dampers in that stage at grid crossing 1/A.
 *
 * A checklist template is data: a name, a filter (element classes, and
 * optionally families, levels, construction stages and grid locations) and
 * the checks in plain words. A grid location is the crossing of two grid
 * lines nearest the element, where both are drawn: "1/A". The read
 * gives one row per damper per check, each with the damper's tag, level,
 * room and the sheet that locates it. Where the model has no room or sheet
 * the row says so; nothing is guessed. The schedule lists the same dampers
 * with a box per check to tick on paper or a tablet. Edit the model and both
 * follow: nothing but the schedule's definition is stored.
 *
 * The checks are illustrative wording, not copied from any standard.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- inspection-checklist`.
 */
import { building, defineScript, documents, equipment, parts, schedule, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: an above-ceiling damper checklist read from the model, and a live schedule of it." },
  run(ctx) {
    // Reuse the model's levels where it has them (the Showcase does), else add them.
    const named = (name: string) => ctx.model.levels().find((l) => l.name === name)?.id;
    const l1 = named("Level 1") ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const l2 = named("Level 2") ?? building.level(ctx, { name: "Level 2", elevation: units.mm(4000) });
    building.space(ctx, { level: l1, number: "110", name: "Corridor", outline: [at(0, 0), at(12000, 0), at(12000, 3000), at(0, 3000)] });

    const fire = parts.part("Fire damper", { category: "duct_accessory", type: "12x12, illustrative" });
    fire.box({ length: units.mm(350), width: units.mm(350), height: units.mm(300) });
    const volume = parts.part("Volume damper", { category: "duct_accessory", type: "8 in round, illustrative" });
    volume.box({ length: units.mm(250), width: units.mm(250), height: units.mm(200) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.fire-damper", definition: fire.build() },
      { typeId: "example.volume-damper", definition: volume.build() },
    ] });

    const fd1 = equipment.place(ctx, { level: l1, type: "example.fire-damper", at: at(2000, 1500), mark: "FD-1" });
    const fd2 = equipment.place(ctx, { level: l1, type: "example.fire-damper", at: at(8000, 1500), mark: "FD-2" });
    // Outside the corridor: its row says it is in no room.
    equipment.place(ctx, { level: l1, type: "example.volume-damper", at: at(6000, 6000), mark: "VD-1" });
    // On Level 2: the Level 1 checklist leaves it out, while the all-level rollup groups it separately.
    const fd3 = equipment.place(ctx, { level: l2, type: "example.fire-damper", at: at(2000, 1500), mark: "FD-3" });

    // A mechanical plan of Level 1 on a sheet: the checklist names the sheet that shows each damper.
    const sheet = documents.sheet(ctx, { number: "M-109", name: "LEVEL 1 DAMPER PLAN", discipline: "mechanical" });
    const plan = documents.planView(ctx, { level: l1, name: "Level 1 mechanical", discipline: "mechanical" });
    documents.place(ctx, sheet, plan, at(200, 140));

    const template = {
      name: "Level 1 above-ceiling checklist",
      filter: { classes: ["mep.duct_accessory"], levels: ["Level 1"] },
      items: ["Installed as shown", "Access door within reach", "Blade moves freely"],
    };
    const list = documents.checklist(ctx, template);
    ctx.report("Checklist rows", list.rows.map((r) => ({ tag: r.tag, check: r.item, level: r.level, room: r.room ?? "NO ROOM", sheet: r.sheet ?? "NO SHEET" })));
    ctx.report("Summary", list.summary);
    ctx.report("Problems", list.problems);

    const view = documents.checklistSchedule(ctx, template);
    ctx.report("Schedule", view);

    // Narrow the walk to a stage and a grid crossing. Grid line 1 runs north
    // through FD-1, grid line A east along the corridor; FD-2 stands nearer
    // the crossing of 2 and A. A model that already has grid lines 1, 2 and A
    // (the Showcase) keeps its own: FD-1 is still nearest 1/A.
    const labels = new Set(ctx.model.ofKind("grid").map((g) => String(g.label).trim()));
    const gridLine = (label: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) => {
      if (!labels.has(label)) building.grid(ctx, { level: l1, label, from, to });
    };
    gridLine("1", at(2000, -2000), at(2000, 8000));
    gridLine("2", at(8000, -2000), at(8000, 8000));
    gridLine("A", at(-2000, 1500), at(12000, 1500));
    const roughIn = schedule.addStage(ctx, { id: "stage-example-rough-in", name: "Example rough-in", plannedStart: "2027-02-01", plannedFinish: "2027-02-20" });
    schedule.assignElements(ctx, roughIn, [fd1.id, fd2.id]);
    const walk = {
      name: "Rough-in at 1/A",
      filter: { classes: ["mep.duct_accessory"], stages: ["Example rough-in"], grids: ["1/A"] },
      items: ["Installed as shown", "Sleeve sealed"],
    };
    const narrowed = documents.checklist(ctx, walk);
    ctx.report("Rough-in at 1/A", narrowed.elements.map((e) => ({ tag: e.tag, stage: e.stage?.name ?? "NO STAGE", grid: e.grid ?? "NO GRID" })));
    ctx.report("Rough-in at 1/A, left out", narrowed.problems);
    ctx.report("Rough-in schedule", documents.checklistSchedule(ctx, walk));

    // Record illustrative installed status, then advance only the passing damper to inspected from checklist results.
    schedule.setInstallStatus(ctx, [fd1.id, fd2.id], { status: "installed", on: "2027-02-05", by: "Duct crew" });
    const inspectedFromChecklist = schedule.setInstallStatusFromChecklist(ctx, {
      checklist: list,
      on: "2027-02-08",
      by: "QC walk",
      note: "Corridor ceiling walk",
      results: [
        { elementId: fd1.id, checkId: "check_1", outcome: "pass" },
        { elementId: fd1.id, checkId: "check_2", outcome: "pass" },
        { elementId: fd1.id, checkId: "check_3", outcome: "pass" },
        { elementId: fd2.id, checkId: "check_1", outcome: "pass" },
        { elementId: fd2.id, checkId: "check_2", outcome: "pass" },
        { elementId: fd2.id, checkId: "check_3", outcome: "fail", note: "Blade rubs frame" },
      ],
    });
    ctx.report("Status from checklist", {
      updated: inspectedFromChecklist.updated.map((u) => ({ id: u.elementId, tag: u.tag, note: u.note })),
      blocked: inspectedFromChecklist.blocked.map((b) => ({ id: b.elementId, tag: b.tag, failed: b.failedChecks, pending: b.pendingChecks })),
      emittedCommands: inspectedFromChecklist.emittedCommands,
    });
    schedule.setInstallStatus(ctx, [fd3.id], { status: "installed", on: "2027-02-12", by: "Duct crew" });

    const allLevels = {
      name: "All-level damper checklist",
      filter: { classes: ["mep.duct_accessory"] },
      items: ["Installed as shown", "Access door within reach", "Blade moves freely"],
    };
    const rollup = documents.checklistRollup(ctx, allLevels, { on: "2027-02-10" });
    ctx.report("Rollup overall", rollup.overall);
    ctx.report("Rollup by level", rollup.byLevel);
    ctx.report("Rollup by stage", rollup.byStage);
    ctx.report("Rollup summary", rollup.summary);

    const rollupSheet = documents.sheet(ctx, { number: "M-110", name: "DAMPER CHECKLIST ROLLUP", discipline: "mechanical" });
    const block = documents.checklistRollupBlock({ template: allLevels, on: "2027-02-10" });
    documents.placeCalcBlock(ctx, rollupSheet, block.template, at(19, 30), { title: "DAMPER CHECKLIST ROLLUP (LIVE)", options: block.options, textSize: units.mm(1.8) });
  },
});
