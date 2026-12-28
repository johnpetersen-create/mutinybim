// SPDX-License-Identifier: Apache-2.0
/**
 * Check the stairs against the building code, and list the linked stairs the
 * checks could not measure. Read only.
 *
 * Only a stair in this model can pass or fail. A stair in a linked IFC file
 * is reported once per linked model as not checked. Bring it in with Propose
 * changes to have it measured. If the link is updated after that, its stairs
 * are listed here again, because our copy still has the old shape.
 */
import { checks, defineScript } from "@permitzip/bim-script";

const STAIR_RULES = [
  "architecture.stair_riser_tread", "architecture.stair_width", "architecture.stair_landing",
  "architecture.stair_flight_rise", "architecture.stair_headroom",
];

export default defineScript({
  kind: "layout",
  reads: { all: true, linked: true },
  parameters: {},
  run(ctx) {
    // The report lists 200 items unless asked for more, so passes are only counted. A linked stair never passes or fails.
    const { items, summary, by_rule: byRule } = checks.buildingCode(ctx, { rules: STAIR_RULES, status: ["fail", "unverified"], maxItems: 1000 });
    // The counts cover every result, even those past the list's limit. This rule reports only linked stairs, once per linked model.
    const unchecked = byRule["architecture.building_code_unverified"]?.unverified ?? 0;
    // Reports share 16 KiB. Leave space for the counts and the notice when another report is too big.
    let remaining = 14 * 1024;
    const linked = items.flatMap((item) => {
      if (!item.linked) return [];
      const row = { modelId: item.linked[0]?.modelId, status: item.status, message: item.message, at: item.at, globalIds: item.linked.map((stair) => stair.globalId) };
      // A non-ASCII code unit takes at most three UTF-8 bytes. Include a comma for each row.
      const bytes = JSON.stringify(row).replace(/[^ -~]/g, "xxx").length + 1;
      if (bytes > remaining) return [];
      remaining -= bytes;
      return [row];
    });
    ctx.report("Our stairs", { pass: summary.pass, fail: summary.fail, unverified: summary.unverified - unchecked });
    ctx.report("Linked stairs not checked", unchecked > 0 ? linked : "None in the linked models this run read, by the stair rules that are on. linked_note says if any could not be read.");
    if (linked.length < unchecked) ctx.report("Linked models not listed", `${unchecked - linked.length} more with unchecked stairs. This model has more results than one run can list.`);
    // Last, because a long list can fill the report and push out what comes after it.
    ctx.report("Our stairs that fail", items.filter((item) => item.status === "fail").map((item) => `${item.section} ${item.subject}: ${item.message}`));
  },
});
