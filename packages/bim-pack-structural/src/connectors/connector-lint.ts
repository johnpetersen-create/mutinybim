// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { isConnectorCatalog, readConnectorCatalog } from "./connector-catalog";
import { isConnectorSet } from "./connector-settings";
import { connectorSetOf } from "./connectors-from-model";

export const CONNECTOR_CHECK_RULE_ID = "struct.wood_connector_check";
export const CONNECTOR_REVIEW_RULE_ID = "struct.wood_connector_review";

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (severity === "error" && isConnectorCatalog(el) && el.kind === "component" && el.placement?.kind === "point") {
    const { problems } = readConnectorCatalog(el);
    const { levelId, position } = el.placement;
    if (problems.length) ctx.emit({
      rule, severity, elementIds: [el.id], subject: "catalog-unreadable", at: { level: levelId, x_ft: position.x / 304.8, y_ft: position.y / 304.8, z_ft: 0 },
      message: `Connector catalog ${el.id} can't be read: ${problems.join("; ")}`.slice(0, 160), fix: { tool: "bim_run_script", hint: "Restate it from its document with structural.connectorCatalog" },
    });
  }
  if (!isConnectorSet(el)) return;
  const p = el.kind === "component" && el.placement?.kind === "point" ? el.placement : null;
  for (const f of connectorSetOf(ctx.model.elements, el, unitSystemOf(ctx.model))?.findings ?? []) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, elementIds: [...new Set(f.ids.filter((id) => ctx.model.elements[id]))], subject: `${f.code}:${f.message}`,
      at: { level: p?.levelId ?? "", x_ft: (f.at?.x ?? p?.position.x ?? 0) / 304.8, y_ft: (f.at?.y ?? p?.position.y ?? 0) / 304.8, z_ft: (f.z ?? 0) / 304.8 },
      message: f.message.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Read it with structural.connectorsOf, try the library with structural.connectorOptions, then choose with structural.chooseConnector" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => connectorSetOf(model.elements, el)?.dependsOn ?? [];
/** What the gravity transfer and the lateral system under it read. */
const READS = ["wall", "opening", "slab", "architecture.roof", "beam", "column", "determination", "component", "level"] as const;

export const connectorCheckRule = (pack: string): RuleDef => ({
  id: CONNECTOR_CHECK_RULE_ID, version: 1, pack, severity: "error",
  title: "Wood connector over its capacity, on the wrong connection or member size, or missing its fasteners or rating; or a connector catalog that can't be read",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds,
  limits: "Compares the capacities, fasteners, sizes and limits typed into the project's own library, from the product's source, with the reactions the gravity transfer and lateral system give. No rating is built in, and a foundation anchorage is never taken as adequate from the connector's rating.",
  run: run("error", CONNECTOR_CHECK_RULE_ID),
});
export const connectorReviewRule = (pack: string): RuleDef => ({
  id: CONNECTOR_REVIEW_RULE_ID, version: 1, pack, severity: "warning",
  title: "Wood connection to review: a hanging end or lifting chord with no connector, an unverified anchorage, an unstated limit, a stale choice, or a product its catalog has since revised",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds,
  limits: "Only the framing and shear walls the set's gravity transfer and lateral system carry.",
  run: run("warning", CONNECTOR_REVIEW_RULE_ID),
});
