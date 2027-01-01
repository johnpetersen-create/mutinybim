// SPDX-License-Identifier: Apache-2.0
import { quantityText, unitSystemOf, type BimElement } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { TRANSFER_SUPPORT_KINDS } from "../gravity-transfer/transfer-checks";
import { gravityTransferOf, gravityTransferSets } from "../gravity-transfer/transfer-from-model";
import { cfsWallDemand } from "./cfs-takedown";
import { cfsWallOf, layWall } from "./cfs-wall-from-model";
import { isCfsWall, readCfsWallSettings } from "./cfs-wall-settings";

/**
 * A steel wall checked for loads typed by hand, on a gravity path that brings
 * it more. The path moved on (a floor was added over it, a wall was stacked on
 * it) and the wall still passes for what it was told. Both editions of ASCE 7
 * are tried and the lesser load is held against it, so nothing is reported for
 * a choice of edition alone.
 */

export const CFS_WALL_PATH_LOADS_RULE_ID = "struct.cfs_wall_path_loads";
const LBF = 4.4482216152605;
const PLF = 14.593902937;
/** Loads typed by hand are rounded, so one up to 2% short isn't reported. That is when to speak, not how far over its strength a wall may be: the wall's own checks allow nothing over. */
const MORE = 1.02;
const EDITIONS = ["2016", "2022"] as const;

function runPathLoads(ctx: RuleContext, el: BimElement): void {
  if (!isCfsWall(el)) return;
  const { design, wallId, layout } = readCfsWallSettings(el).settings;
  const elements = ctx.model.elements;
  const wall = elements[wallId ?? ""];
  if (!design || design.takedown || wall?.kind !== "wall") return;
  const laid = layWall(elements, el);
  if (!laid) return;
  const units = unitSystemOf(ctx.model);
  const force = (lb: number) => quantityText(units, "force", lb * LBF);
  const line = (plf: number) => quantityText(units, "line_load", plf * PLF);
  const commons = laid.members.filter((m) => m.role === "stud").map((m) => m.key);
  for (const path of gravityTransferSets(elements)) {
    if (!gravityTransferOf(elements, path, units)?.result.walls.some((w) => w.id === wall.id)) continue;
    const both = EDITIONS.flatMap((edition) => { const d = cfsWallDemand(elements, wall.id, laid, { path: path.id, edition, method: design.method, ownWeight: true, bearing: layout?.bearing === "bearing", leastDead: null }, layWall); return "refused" in d ? [] : [d]; });
    if (both.length < EDITIONS.length) continue;
    const least = (of: (d: (typeof both)[number]) => number) => Math.min(...both.map(of));
    const stud = least((d) => Math.max(0, ...commons.map((k) => d.members[k]?.downLb ?? 0)));
    const heads = Object.keys(both[0]?.headers ?? {}).flatMap((id) => { const [stated, plf] = [design.headerPlf[id] ?? design.headerPlf["*"], least((d) => d.headers[id]?.plf ?? 0)]; return stated !== undefined && plf > stated * MORE + 1 ? [{ id, stated, plf }] : []; });
    const says = [
      ...(stud > design.studAxialLb * MORE + 1 ? [`${force(stud)} on one stud, checked for ${force(design.studAxialLb)}`] : []),
      ...heads.slice(0, 1).map((h) => `${line(h.plf)} on the header at ${ctx.name(h.id)}, checked for ${line(h.stated)}`),
    ];
    if (!says.length) continue;
    ctx.emit({
      rule: CFS_WALL_PATH_LOADS_RULE_ID, severity: "warning", elementIds: [el.id, wall.id, path.id, ...heads.map((h) => h.id)],
      at: { level: el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "", x_ft: (wall.start.x + wall.end.x) / 609.6, y_ft: (wall.start.y + wall.end.y) / 609.6, z_ft: 0 },
      message: `The gravity path brings more than this wall is checked for: ${says.join("; ")}`.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Take its loads from the path with design.takedown in structural.steelWall, or state them again" },
    });
  }
}

export const cfsWallPathLoadsRule = (pack: string): RuleDef => ({
  id: CFS_WALL_PATH_LOADS_RULE_ID, version: 1, pack, severity: "warning",
  title: "A steel wall checked for less vertical load than a gravity path brings it",
  scope: "element", kinds: ["component"], reads: [...TRANSFER_SUPPORT_KINDS, "opening", "determination"],
  dependencyIds: (model, el) => (isCfsWall(el) ? [...new Set([...(cfsWallOf(model.elements, el)?.dependsOn ?? []), ...gravityTransferSets(model.elements).flatMap((p) => [p.id, ...(gravityTransferOf(model.elements, p)?.dependsOn ?? [])])])] : []),
  limits: "Common studs and headers of walls whose loads are typed by hand, against what the gravity path in the model says. A load on the path that isn't stated there isn't found. Loads by hand that are larger are left alone, and so is one short by 2% or less, since loads are rounded when typed. That 2% is only when this speaks up. It lets no member go over its strength, which the wall's own checks hold to with nothing over, on the loads stated.",
  run: runPathLoads,
});
