// SPDX-License-Identifier: Apache-2.0
import { boxOf, levelElevationOf, occupancyOf, spaceOutlines } from "@permitzip/bim-kernel";
import { clip, feet, type RuleDef } from "@permitzip/bim-lint";

const RULE = "occupancy-below-table";

/**
 * A room designed for fewer people than its use's table density gives, with
 * no approval on record. The code lets the count fall below the table only
 * where approved data supports it, so the finding stays until the approval is
 * recorded, comes back when the table's count grows past the one approved,
 * and says when the reason is missing too. More people than the
 * table, or a use with no density, is not a finding.
 */
export const occupancyBelowTableRule: RuleDef = {
  id: RULE,
  version: 1,
  pack: "systems",
  severity: "warning",
  title: "A room has fewer people than its use's table count, with no approval recorded",
  scope: "element",
  kinds: ["space"],
  // A space made of rooms takes its area from them.
  reads: ["room"],
  run(ctx, el) {
    if (el.kind !== "space") return;
    const o = occupancyOf(ctx.model.elements, el.id);
    if (!o?.needsApproval) return;
    const approved = o.basis?.approval?.tablePeople;
    const lacks = o.approvalLapse === "outgrown" ? `approved for a table count of ${approved}, and the table now gives ${o.tablePeople}` : o.approvalLapse === "unconfirmed" ? "an approval is recorded without the table count it was for, so it has to be confirmed" : o.justification === null ? "no justification and no approval are recorded" : o.approval === "requested" ? "approval was requested and isn't recorded as granted" : "no approval is recorded";
    const clause = o.approvalClause ? ` (${o.approvalClause.text})` : "";
    const level = el.levelId ? ctx.model.elements[el.levelId] : undefined;
    const outline = spaceOutlines(ctx.model.elements, el)[0];
    const box = outline ? boxOf(outline) : null;
    ctx.emit({
      rule: RULE,
      severity: "warning",
      elementIds: [el.id],
      at: { level: level?.kind === "level" ? level.name : "", x_ft: feet(box ? (box.minX + box.maxX) / 2 : 0), y_ft: feet(box ? (box.minY + box.maxY) / 2 : 0), z_ft: feet(el.levelId ? levelElevationOf(ctx.model.elements, el.levelId) : 0) },
      message: clip(`${o.label}: ${o.designPeople} people entered, ${o.tablePeople} by the table; ${lacks}${clause}.`, 240),
      fix: { tool: "bim_run_script", hint: o.approvalLapse ? "record the new approval with its date with building.editSpace occupantsBasis, or clear occupants to use the table's count" : "record the reason and approval with building.editSpace occupantsBasis, or clear occupants to use the table's count" },
    });
  },
};
