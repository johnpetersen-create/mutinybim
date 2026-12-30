// SPDX-License-Identifier: Apache-2.0
/**
 * Prefab pipe spools, one shop sheet per spool with cut lengths, piece marks,
 * cut-length dimensions on the isometric, over-long splitting, and fabricator
 * take-out tables.
 *
 * The script routes a 4 in. steel chilled water header (26 ft, an elbow, then
 * 10 ft) with a 2 in. branch off a tee, then asks for spools no longer than
 * 20 ft that split at branches and split any over-long segment cleanly
 * (`splitLongSegments: true`). The 26 ft leg gets a planned field-joint split
 * clear of its tee; `routes.makeSpools` applies the planned split and tags
 * each spool. It reads each spool's cut list under both the default model
 * take-outs and an explicit fabricator take-out table (`cutRule: "fabricator"`),
 * and draws one shop sheet per spool plus a spool schedule.
 *
 * Each spool sheet gets an annotated isometric of the spool alone: a locked
 * orthographic 3D view cropped round the spool's pipe and fittings with
 * piece marks (`P1`, `P2`, ...), fitting marks (`F1`, `F2`, ...), and
 * cut-length dimensions, with everything else in that box hidden in the view.
 *
 * Outside the building in the Showcase demo, on a separate synthetic system.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- spool-sheets`.
 */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: prefab pipe spools with over-long splitting, fabricator take-outs, and annotated spool isometrics." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const ft = (x: number, y: number) => ({ x: units.ft(700 + x), y: units.ft(700 + y) });
    const system = { id: ctx.id("spool-chws"), kind: "chilled_water_supply" as const, name: "Spool example CHWS" };
    const header = routes.along(ctx, {
      level, domain: "pipe", height: units.mm(2500), system, id: "spool-example-header",
      size: routes.pipe(units.in(4), "steel"), points: [ft(0, 0), ft(26, 0), ft(26, 10)],
    });
    const branch = routes.branch(ctx, {
      level, domain: "pipe", system, id: "spool-example-branch", trunk: header.segment(1),
      size: routes.pipe(units.in(2), "steel"), points: [ft(10, 0), ft(10, -5)],
    });

    const proposal = routes.proposeSpools(ctx, [header.segment(1), header.segment(2), branch.segment(1)], {
      maxLength: units.ft(20), splitLongSegments: true, startNumber: "EX-101",
    });
    ctx.report("Planned splits", proposal.splits ?? []);
    ctx.report("Proposed spools", proposal.spools.map((s) => ({ number: s.number, segments: s.segmentIds, fittings: s.fittingIds, centrelineFt: +(s.centrelineMm / 304.8).toFixed(2) })));
    ctx.report("Problems", proposal.problems);
    routes.makeSpools(ctx, proposal.spools, { splits: proposal.splits });

    const fabricatorTable = {
      name: "Shop Standard A",
      weldGap: units.mm(3),
      entries: [
        { fittingType: "elbow" as const, nominal: units.in(4), takeout: units.in(6) },
        { fittingType: "tee" as const, nominal: units.in(4), branchNominal: units.in(2), takeout: units.in(3.5), runHalf: units.in(4.125) },
      ],
    };

    for (const s of proposal.spools) {
      const t = routes.spoolTakeoff(ctx, s.number);
      const fab = routes.spoolTakeoff(ctx, s.number, { cutRule: "fabricator", takeoutTable: fabricatorTable });
      ctx.report(`Spool ${s.number}`, {
        pieces: t.pieces.map((p) => ({ mark: p.pieceMark, size: p.size, segment: p.segmentId, piece: p.piece, cutIn: +(p.cutLengthMm / 25.4).toFixed(2) })),
        fabricatorCutIn: fab.pieces.map((p) => ({ mark: p.pieceMark, cutIn: +(p.cutLengthMm / 25.4).toFixed(2) })),
        fittings: t.fittings.map((f) => `${f.mark} ${f.label} ${f.size}`),
        joints: { shop: t.joints.shop, field: t.joints.field, open: t.joints.open },
        problems: [...t.problems, ...fab.problems].map((p) => p.message),
      });
    }

    const sheets = documents.spoolSheets(ctx, { spools: proposal.spools.map((s) => s.number), firstSheet: "X-601", scheduleSheet: "X-600" });
    ctx.report("Sheets", sheets);
    ctx.label("Split over-long pipe, spool the example header, and draw annotated shop sheets");
  },
});
