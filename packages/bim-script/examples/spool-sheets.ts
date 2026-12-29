// SPDX-License-Identifier: Apache-2.0
/**
 * Prefab pipe spools, one shop sheet per spool with cut lengths.
 *
 * The script routes a 4 in. steel chilled water header (20 ft, an elbow, then
 * 10 ft) with a 2 in. branch off a tee, then asks for spools no longer than
 * 32 ft that split at branches. The header and its tee and elbow become one
 * spool; the branch is its own, joined to the header's tee in the field. It
 * stores them, reads each spool's cut list (centre to centre, less each
 * fitting's take-out), and draws a sheet per spool plus a spool schedule.
 *
 * Each spool sheet also gets an isometric of the spool alone: a saved 3D view
 * cropped round the spool's pipe and fittings, with the other spool and
 * anything else in that box hidden in the view. Hiding needs the whole model,
 * so the script reads all of it; `isometric: false` leaves the block alone.
 *
 * Nothing on the sheets is typed in: each block reads the model at every
 * print, so stretching a leg or swapping a fitting changes the cut list, and
 * the isometric draws the spool's pipe from the model too.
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
  notes: { publicNote: "Worked example: prefab pipe spools with live cut lists, one sheet per spool." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const ft = (x: number, y: number) => ({ x: units.ft(700 + x), y: units.ft(700 + y) });
    const system = { id: ctx.id("spool-chws"), kind: "chilled_water_supply" as const, name: "Spool example CHWS" };
    const header = routes.along(ctx, {
      level, domain: "pipe", height: units.mm(2500), system, id: "spool-example-header",
      size: routes.pipe(units.in(4), "steel"), points: [ft(0, 0), ft(20, 0), ft(20, 10)],
    });
    const branch = routes.branch(ctx, {
      level, domain: "pipe", system, id: "spool-example-branch", trunk: header.segment(1),
      size: routes.pipe(units.in(2), "steel"), points: [ft(10, 0), ft(10, -5)],
    });

    const proposal = routes.proposeSpools(ctx, [header.segment(1), header.segment(2), branch.segment(1)], {
      maxLength: units.ft(32), startNumber: "EX-101",
    });
    ctx.report("Proposed spools", proposal.spools.map((s) => ({ number: s.number, segments: s.segmentIds, fittings: s.fittingIds, centrelineFt: +(s.centrelineMm / 304.8).toFixed(2) })));
    ctx.report("Problems", proposal.problems);
    routes.makeSpools(ctx, proposal.spools);

    for (const s of proposal.spools) {
      const t = routes.spoolTakeoff(ctx, s.number);
      ctx.report(`Spool ${s.number}`, {
        pieces: t.pieces.map((p) => ({ mark: p.mark, size: p.size, segment: p.segmentId, piece: p.piece, cutIn: +(p.cutLengthMm / 25.4).toFixed(2) })),
        fittings: t.fittings.map((f) => `${f.label} ${f.size}`),
        joints: { shop: t.joints.shop, field: t.joints.field, open: t.joints.open },
        problems: t.problems.map((p) => p.message),
      });
    }

    const sheets = documents.spoolSheets(ctx, { spools: proposal.spools.map((s) => s.number), firstSheet: "X-601", scheduleSheet: "X-600" });
    ctx.report("Sheets", sheets);
    ctx.label("Spool the example header and draw its shop sheets");
  },
});
