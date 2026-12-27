// SPDX-License-Identifier: Apache-2.0
/**
 * List the checks a project rule makes on single elements, met and not met.
 *
 * Draws two beams that stand in no room, adds one rule on both by id and
 * class, records a synthetic demand to capacity ratio on each, then asks the
 * rule what it checks. B-2 is over the limit, so it is listed as not met,
 * as it is in the editor's Checklist and in the model's findings.
 *
 * The ratios are invented. Nothing here sizes or approves a member.
 *
 * Run it: `npm run example -- element-checks-listed`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Far outside the Showcase campus.
const at = (x: number, y: number) => ({ x: ft(900 + x), y: ft(700 + y) });
const RULE = "demo.beam-ratio";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "rule", "determination"] },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const beam = (mark: string, y: number) =>
      building.beam(ctx, { level, from: at(0, y), to: at(16, y), width: inch(3.5), depth: inch(9.25), mark });
    const beams = [{ mark: "B-1", id: beam("B-1", 0), ratio: 0.82 }, { mark: "B-2", id: beam("B-2", 8), ratio: 1.14 }];

    ctx.edit({
      type: "add_local_rule",
      rule: {
        ruleId: RULE, title: "Beam demand to capacity ratio", discipline: "structure",
        summary: "The recorded ratio of demand to capacity is at most one.",
        citation: { instrument: "Synthetic project brief", edition: "1", section: "S-1" },
        // The elements by id, and the class they are.
        applies: { classes: ["struct.beam"] },
        appliesAt: { anchors: beams.map((b) => ({ kind: "element", id: b.id })) },
        reads: ["determination.demand_capacity_ratio"],
        parameters: { limit: { value: 1, unit: "1" } },
        produces: [{ key: "demo.beam_ratio", anchor: "element", value: "{param.limit}", unit: "1", compare: "at_most", delivered: "determination.demand_capacity_ratio" }],
        verification: { status: "proposed" },
      },
    });
    for (const b of beams) {
      ctx.decisions.record({
        subject: { kind: "element", id: b.id }, key: "demand_capacity_ratio", value: b.ratio, unit: "1",
        reasoning: "Synthetic ratio for the example, not a calculation.", publicNote: "Synthetic example ratio.", decidedBy: "Example script",
      });
    }

    // Every check the rule makes, wherever its element is. `more` counts any beyond the limit.
    const checks = ctx.decisions.why({ kind: "rule", id: RULE }, { limit: 15 }).requirements;
    const listed = checks.items.filter((i) => i.node.kind === "requirement");
    ctx.report("Checks on the beams", {
      checks: beams.map((b) => ({ mark: b.mark, says: listed.find((i) => i.node.id.endsWith(`:${b.id}`))?.cause ?? "not listed" })),
      more: checks.more,
    });
    ctx.note({ publicNote: "Check two synthetic beams against a project rule and list the result." });
    ctx.label("Two beams with a recorded ratio, one over the rule's limit");
  },
});
