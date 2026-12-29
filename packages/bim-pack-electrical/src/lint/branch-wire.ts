// SPDX-License-Identifier: Apache-2.0
import { clip, type RuleDef } from "@permitzip/bim-lint";
import { meetsVoltageDropTarget } from "../calc/nec";
import { branchVoltageDropText, reviewBranchWire, readBranchWireSettings } from "../circuiting/wire-settings";
import { atOf } from "./electrical";

/** Keep missing inputs in the review dialog. Surface actionable departures as warnings. */
export const branchWireRule: RuleDef = {
  id: "branch-wire-review", version: 1, pack: "electrical", severity: "warning",
  title: "Branch conductors differ from project defaults or exceed the voltage drop target",
  scope: "element", kinds: ["service_link"], reads: ["determination", "part", "part_type"],
  partialModelReadIssue(_model, scope) {
    return scope.complete ? null : "Check branch wire defaults and connected loads with reads.all set to true.";
  },
  run(ctx, el) {
    if (el.kind !== "service_link") return;
    const row = reviewBranchWire(ctx.model, el);
    if (!row) return;
    const limit = readBranchWireSettings(ctx.model.elements).dropPct;
    const high = row.dropPct !== null && !meetsVoltageDropTarget(row.dropPct, limit);
    if (row.actual === row.baseline && !high) return;
    const reason = high ? "Verify route and load distribution." : row.issues[0];
    const drop = row.dropPct === null ? "Drop unknown." : `Far-end estimate ${branchVoltageDropText(row.dropPct, limit)} (target ${limit}%).`;
    ctx.emit({
      rule: "branch-wire-review", severity: "warning", elementIds: [el.id],
      at: atOf(ctx, el.source.elementId),
      message: clip(`${row.name} · ${row.ratingA} A · #${row.actual} Cu (default #${row.baseline}). ${drop} ${reason}`),
    });
  },
};
