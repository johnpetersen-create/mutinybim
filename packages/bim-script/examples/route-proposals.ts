// SPDX-License-Identifier: Apache-2.0
/**
 * Three ways to run one drain past a column, side by side, with nothing drawn.
 *
 * Straight through meets the column. Round it at 1/4" per ft is clear and falls enough. Round it at 1/8" is clear too,
 * and falls less than the project's least. Each is drawn on a copy, read by the model's checks and by the fall check
 * below, and taken off again.
 *
 * The clear way still reads "open": nobody checked its vent or its supports, and a clear way isn't a drain that works.
 *
 * Set `use` to a name to draw that one. It is reviewed again first, and refused if it no longer reads the same.
 * The clearance and the least fall are the project's: change them to yours.
 */
import { building, defineScript, plumbing, routes, units, type RouteReviewSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { use: { type: "text", label: "Way to draw (its name; blank: none)", default: "", maxLength: 40 } },
  run(ctx, { use }) {
    const level = ctx.model.levels()[0];
    if (!level) return;
    const at = (x: number, y: number) => ({ x: units.ft(-400 + x), y: units.ft(-400 + y) });
    building.column(ctx, { id: "rp-column", level: level.id, at: at(12, 0), width: units.ft(2), depth: units.ft(2), height: units.ft(12) });
    const drain = (id: string, points: readonly { x: ReturnType<typeof units.ft>; y: ReturnType<typeof units.ft> }[], riseIn: number) => () => {
      routes.along(ctx, {
        id, level: level.id, domain: "pipe", size: routes.pipe(units.in(3), "pvc"), system: { id: "rp-drain", kind: "sanitary", name: "Route proposals drain" },
        height: units.ft(2), slope: { rise: units.in(riseIn), per: units.ft(1) }, points: [...points],
      });
    };
    const round = [at(0, 0), at(6, 0), at(6, 4), at(24, 4)];
    const spec: RouteReviewSpec = {
      clearance: units.in(2),
      proposals: [
        { name: "straight", draw: drain("rp-straight", [at(0, 0), at(24, 0)], 0.25) },
        { name: "round at 1/4", draw: drain("rp-quarter", round, 0.25) },
        { name: "round at 1/8", draw: drain("rp-eighth", round, 0.125) },
      ],
      checks: {
        fall: ({ pieces }) => {
          const falls = pieces.filter((id) => ctx.model.get(id)?.kind === "run_segment").map((segment) =>
            plumbing.drainFall(ctx, { segment, upstream: "start", downstream: "end", design: { drop: units.in(0.25), per: units.ft(1), source: "Project standard" } }));
          const least = Math.min(...falls.map((f) => f.modelledRatio ?? 0));
          // Points are kept to the nearest thousandth of a millimetre, so allow that much in the drop.
          return { outcome: falls.every((f) => f.modelledDropMm >= f.planMm * (0.25 / 12) - 0.01) ? "meets" : "fails", detail: `The least fall is ${(least * 12).toFixed(3)} in per ft, against 0.250 in the project standard.` };
        },
      },
    };
    const review = routes.reviewProposals(ctx, spec);
    ctx.report("Ways compared", review.proposals.map((p) => ({ name: p.name, status: p.status, rank: p.rank, bends: p.bends, reasons: p.reasons, open: p.subjects.filter((s) => s.outcome !== "meets").map((s) => s.detail) })));
    ctx.report("Not checked", review.notChecked);
    const chosen = review.proposals.find((p) => p.name === use);
    if (chosen) {
      routes.useProposal(ctx, spec, chosen);
      ctx.report("Drawn", chosen.name);
    }
    ctx.note({ publicNote: chosen ? `Drew the drain "${chosen.name}" after comparing three ways.` : "Compared three ways past a column. No drain was drawn." });
  },
});
