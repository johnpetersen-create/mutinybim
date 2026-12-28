// SPDX-License-Identifier: Apache-2.0
import { feet, type RuleDef } from "@permitzip/bim-lint";
import { isDamperPlaceholder } from "../constraints/rated-crossings";

export const damperPlaceholderRule: RuleDef = {
  id: "duct-damper-placeholder", title: "Damper frame has no duct connection", version: 1,
  severity: "warning", pack: "systems", scope: "element", kinds: ["part"],
  reads: ["part_type", "run_segment"],
  dependencyIds: (_, el) => el.kind === "part" ? [el.typeId, ...(el.supportedRunId ? [el.supportedRunId] : [])] : [],
  run(ctx, part) {
    if (part.kind !== "part" || part.planned) return;
    const type = ctx.model.elements[part.typeId];
    if (type?.kind !== "part_type" || !isDamperPlaceholder(ctx.model, part, type.definition)) return;
    ctx.emit({
      rule: "duct-damper-placeholder", severity: "warning", elementIds: [part.id], dependencyIds: [part.typeId],
      at: { level: ctx.levelNameOf(part), x_ft: feet(part.position.x), y_ft: feet(part.position.y), z_ft: feet(part.offsetMm) },
      message: "Damper frame has no duct connectors or supported duct. Verify the crossing and connect an inline damper or declare the supported duct.",
    });
  },
};
