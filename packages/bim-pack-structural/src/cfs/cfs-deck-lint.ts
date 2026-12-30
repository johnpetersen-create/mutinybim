// SPDX-License-Identifier: Apache-2.0
import { lengthText, surfaceFaceKinds, surfaceFaceRow, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet, HOST_VOID_POINT, penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { cfsDeckOf } from "./cfs-deck-from-model";
import { pieceZ, type CfsPiece } from "./cfs-deck-members";
import { savedCfsDeckPartIds } from "./cfs-deck-save";
import { isCfsDeck } from "./cfs-deck-settings";

export const CFS_DECK_INPUTS_RULE_ID = "struct.cfs_deck_inputs";
export const CFS_DECK_REVIEW_RULE_ID = "struct.cfs_deck_review";
export const CFS_DECK_CLASH_RULE_ID = "struct.cfs_deck_clash";

const FT = 304.8;
const levelIdOf = (el: BimElement) => (el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "");

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isCfsDeck(el)) return;
  const read = cfsDeckOf(ctx.model.elements, el, unitSystemOf(ctx.model));
  if (!read) return;
  const host = read.hostId ? ctx.model.elements[read.hostId] : undefined;
  const p = el.kind === "component" && el.placement?.kind === "point" ? el.placement.position : { x: 0, y: 0 };
  for (const f of read.findings) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, subject: `${f.code}:${f.subject ?? f.openingId ?? f.message}`, message: f.message.slice(0, 160), elementIds: [el.id, ...(host ? [host.id] : [])],
      at: { level: levelIdOf(el), x_ft: p.x / FT, y_ft: p.y / FT, z_ft: 0 },
      fix: { tool: "bim_run_script", hint: read.kind === "floor" ? "Read it with structural.steelFloorOf, then change it with structural.steelFloor" : "Read it with structural.steelRoofOf, then change it with structural.steelRoof" },
    });
  }
};
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => cfsDeckOf(model.elements, el)?.dependsOn ?? [];

export const cfsDeckInputsRule = (pack: string): RuleDef => ({
  id: CFS_DECK_INPUTS_RULE_ID, version: 2, pack, severity: "error",
  title: "Steel floor or roof framing that can't be framed: a member over no support, a valley, an opening it can't frame, a floor or roof also framed in wood, or a member over its strength",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Only the floors, roofs, sizes, supports and loads an engineer states. Strength covers members to AISI S100-16, and connections against the strength stated for them.",
  run: run("error", CFS_DECK_INPUTS_RULE_ID),
});
export const cfsDeckReviewRule = (pack: string): RuleDef => ({
  id: CFS_DECK_REVIEW_RULE_ID, version: 2, pack, severity: "warning",
  title: "Steel floor or roof framing to review: a member or connection not checked, a support that does not bear, sizes accepted for other loads, a section the roll former can't make, or saved parts that no longer match",
  scope: "element", kinds: ["component"], dependencyIds,
  // The set need not have a body near a changed member. Named dependencies
  // identify the finding, but edit checks also need to revisit its owner.
  get reads() {
    const set = activePackSet();
    return set.memo("struct.cfsDeckReview.reads", () => {
      const hosts = surfaceFaceKinds(set).filter((kind) => kind === "slab" || surfaceFaceRow(kind, set)?.role === "roof");
      const cuts = set.items(HOST_VOID_POINT).filter((row) => hosts.some((kind) => row.hostKinds.includes(kind))).map((row) => row.kind);
      return ["part", "part_type", "level", "organization", "wall", "beam", "element_type", ...hosts, ...cuts] as NonNullable<RuleDef["reads"]>;
    });
  },
  limits: "Each open item stays open until its inputs are stated or the engineer says where it is settled. Nothing here approves a design.",
  run: run("warning", CFS_DECK_REVIEW_RULE_ID),
});

/** One flat of a member as a convex solid. */
export function cfsPieceConvex(p: CfsPiece): Convex {
  const points: P3[] = [p.z0, p.z1].flatMap((z) => p.outline.map((q) => ({ x: q.x, y: q.y, z: pieceZ(p, z, q) })));
  const [a, b, c, d] = p.outline;
  const u = (x: number, y: number, z: number): P3 => { const l = Math.hypot(x, y, z) || 1; return { x: x / l, y: y / l, z: z / l }; };
  const e1 = a && b ? u(b.x - a.x, b.y - a.y, 0) : { x: 1, y: 0, z: 0 };
  const e2 = a && d ? u(d.x - a.x, d.y - a.y, 0) : { x: 0, y: 1, z: 0 };
  const e3 = b && c ? u(c.x - b.x, c.y - b.y, 0) : e2;
  // The faces stand on these edges, and an end need not be cut square.
  const face = (e: P3): P3 => ({ x: e.y, y: -e.x, z: 0 });
  const rise = p.tilt?.rise ?? { x: 0, y: 0 };
  const lift = (e: P3) => u(e.x, e.y, rise.x * e.x + rise.y * e.y);
  return { points, normals: [face(e1), face(e2), ...(e3 === e2 ? [] : [face(e3)]), u(-rise.x, -rise.y, 1)], edges: [lift(e1), lift(e2), ...(e3 === e2 ? [] : [lift(e3)]), { x: 0, y: 0, z: 1 }] };
}

const CROSSING = ["run_segment", "part", "beam", "column", "wall", "slab", "component"] as const;

/**
 * Something through the steel, measured by how far it would have to move to clear it: the thin steel itself is under
 * the tolerance the shared rules use. Bearing walls, the framed floor or roof and the set's own parts are where they belong.
 */
function runClash(ctx: RuleContext, el: BimElement): void {
  if (!isCfsDeck(el)) return;
  const { elements } = ctx.model;
  const units = unitSystemOf(ctx.model);
  const read = cfsDeckOf(elements, el, units);
  if (!read?.members.length || read.saved) return;
  const tol = ctx.config.tolerance_in * 25.4;
  const own = new Set([el.id, read.hostId, ...((read.settings.floor ?? read.settings.roof)?.supports ?? []), ...savedCfsDeckPartIds(elements, el.id)]);
  const worst = new Map<string, { depth: number; key: string; at: P3 }>();
  for (const m of read.members) {
    const [xs, ys] = [m.outline.map((p) => p.x), m.outline.map((p) => p.y)];
    const box = { min: { x: Math.min(...xs), y: Math.min(...ys), z: m.zMin }, max: { x: Math.max(...xs), y: Math.max(...ys), z: m.zMax } };
    let pieces: Convex[] | null = null;
    for (const near of ctx.obstaclesNear(box)) {
      const other = near.elementId && !own.has(near.elementId) ? elements[near.elementId] : undefined;
      if (!other || !(CROSSING as readonly string[]).includes(other.kind) || !ctx.coexists(el.id, other.id) || (isCfsDeck(other) && other.id < el.id)) continue;
      pieces ??= m.pieces.map(cfsPieceConvex);
      for (const p of near.pieces()) for (const piece of pieces) {
        const depth = penetration(piece, p, "separation");
        if (!(depth > tol) || depth <= (worst.get(other.id)?.depth ?? 0)) continue;
        worst.set(other.id, { depth, key: m.key, at: { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 } });
      }
    }
  }
  for (const [id, w] of worst) ctx.emit({
    rule: CFS_DECK_CLASH_RULE_ID, severity: "error", elementIds: [el.id, id], at: { level: levelIdOf(el), x_ft: w.at.x / FT, y_ft: w.at.y / FT, z_ft: w.at.z / FT },
    message: `${ctx.name(id)} runs through steel framing member ${w.key}: it clears by moving ${lengthText(w.depth, units)}`.slice(0, 160),
    fix: { tool: "bim_run_script", hint: "Move it between members or to a clear punchout (structural.steelFloorOf lists them), or change the framing. Nothing is cut" },
  });
}
export const cfsDeckClashRule = (pack: string): RuleDef => ({
  id: CFS_DECK_CLASH_RULE_ID, version: 1, pack, severity: "error",
  coordinationGroup: "structure", hardClash: true, pairsOnly: true, pairObstacles: { kinds: CROSSING, paddingMm: 0 },
  title: "A pipe, duct, beam, column, wall, floor or other framing through a steel floor's or roof's members",
  scope: "element", kinds: ["component"], dependencyIds,
  limits: "Unsaved framing only: saved parts are checked as parts. One finding for each thing met. A joist's punchout counts as open only as the engineer states it, and insulation, grommets and separation of metals are not checked. Rafters, headers, trimmers and girders are taken without holes.",
  run: runClash,
});
