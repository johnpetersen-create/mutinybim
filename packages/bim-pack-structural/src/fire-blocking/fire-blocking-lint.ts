// SPDX-License-Identifier: Apache-2.0
import { areaConvexPieces, unitSystemOf, type BimElement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { penetration, type Convex, type P3, type RuleContext, type RuleDef } from "@permitzip/bim-pack/runtime";
import { floorFramingOf } from "../wood-floor/floor-framing-from-model";
import { fireBlockingOf } from "./fire-blocking-from-model";
import { isFireBlocking } from "./fire-blocking-settings";

export const FIRE_BLOCKING_INPUTS_RULE_ID = "struct.fire_blocking_inputs";
export const FIRE_BLOCKING_REVIEW_RULE_ID = "struct.fire_blocking_review";
export const FIRE_BLOCKING_SERVICES_RULE_ID = "struct.fire_blocking_services";
/** A wall's rating as architecture stores it. Read only to tell a rated penetration from a fireblocked one. */
const WALL_RATING_KEY = "arch.fire_resistance";
const FT = 304.8;
const levelIdOf = (el: BimElement) => (el.kind === "component" && el.placement?.kind === "point" ? el.placement.levelId : "");
const dependencyIds = (model: ModelState, el: BimElement): readonly string[] => fireBlockingOf(model.elements, el)?.dependsOn ?? [];
const READS = ["wall", "opening", "slab", "ceiling", "architecture.roof", "architecture.stair", "component", "part", "determination", "level"] as const;

const run = (severity: "error" | "warning", rule: string) => (ctx: RuleContext, el: BimElement): void => {
  if (!isFireBlocking(el)) return;
  for (const f of fireBlockingOf(ctx.model.elements, el)?.findings ?? []) {
    if (f.severity !== severity) continue;
    ctx.emit({
      rule, severity, elementIds: [...new Set(f.ids.filter((id) => ctx.model.elements[id]))], subject: `${f.code}:${f.message}`,
      at: { level: levelIdOf(el), x_ft: (f.at?.x ?? 0) / FT, y_ft: (f.at?.y ?? 0) / FT, z_ft: (f.z ?? 0) / FT }, message: f.message.slice(0, 160),
      fix: { tool: "bim_run_script", hint: "Read it with structural.fireBlockingOf, and state the engineer's decision with structural.fireBlocking" },
    });
  }
};

function prism(outline: readonly Vec2[], z0: number, z1: number): { readonly piece: Convex; readonly aabb: { readonly min: P3; readonly max: P3 } } {
  const points: P3[] = [z0, z1].flatMap((z) => outline.map((p) => ({ ...p, z })));
  const edges = outline.map((a, i): P3 => { const b = outline[(i + 1) % outline.length] ?? a; const l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, z: 0 }; });
  const up: P3 = { x: 0, y: 0, z: 1 };
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  return { piece: { points, normals: [...edges.map((e): P3 => ({ x: e.y, y: -e.x, z: 0 })), up], edges: [...edges, up] }, aabb: { min: { x: Math.min(...xs), y: Math.min(...ys), z: z0 }, max: { x: Math.max(...xs), y: Math.max(...ys), z: z1 } } };
}
const SERVICES = new Set(["mep", "equipment"]);

/** Services through the plates, blocks and framed floors that close the concealed spaces: R302.11 item 4. */
function runServices(ctx: RuleContext, el: BimElement): void {
  if (!isFireBlocking(el)) return;
  const { elements } = ctx.model;
  const read = fireBlockingOf(elements, el);
  if (!read?.record.ok) return;
  const done = new Set(read.settings.decisions.flatMap((d) => (d.do === "noted" && d.at.startsWith("service:") ? [d.at.slice(8)] : [])));
  const reported = new Set<string>();
  const through = (key: string, what: string, hostId: string, outline: readonly Vec2[], z0: number, z1: number) => {
    const { piece, aabb } = prism(outline, z0, z1);
    for (const near of ctx.obstaclesNear(aabb)) {
      const id = near.elementId;
      const k = `${id}|${key}`;
      if (!id || !SERVICES.has(near.kind) || done.has(id) || reported.has(k) || !ctx.coexists(el.id, id)) continue;
      if (!near.pieces().some((p) => penetration(piece, p) > 1)) continue;
      reported.add(k);
      const host = elements[hostId];
      const rating = host?.kind === "wall" ? (host.values as Readonly<Record<string, unknown>> | undefined)?.[WALL_RATING_KEY] : undefined;
      const at = { x: (aabb.min.x + aabb.max.x) / 2, y: (aabb.min.y + aabb.max.y) / 2 };
      ctx.emit({
        rule: FIRE_BLOCKING_SERVICES_RULE_ID, severity: "warning", elementIds: [el.id, id, ...(host ? [hostId] : [])], subject: k, at: { level: levelIdOf(el), x_ft: at.x / FT, y_ft: at.y / FT, z_ft: z0 / FT },
        message: (typeof rating === "string" && rating && !/^(0|none|non-rated|nr)\b/i.test(rating)
          ? `${ctx.name(id)} passes through ${what}, rated ${rating}: it needs a listed penetration firestop, not fireblocking`
          : `${ctx.name(id)} passes through ${what}: seal the opening around it with an approved material (IRC R302.11 item 4)`).slice(0, 160),
        fix: { tool: "bim_run_script", hint: `State how it is sealed: a decision at service:${id}. Nothing is moved`.slice(0, 120) },
      });
    }
  };
  for (const w of read.walls) for (const m of w.read.members) if (m.role === "bottom_plate" || m.role === "top_plate") through(`${w.set.id}/${m.role}`, `the ${m.role === "top_plate" ? "top" : "bottom"} plate of a stud wall`, w.read.wallId ?? "", m.outline, w.z + m.zBottom, w.z + m.zTop);
  for (const b of read.blocks) through(b.key, "a fire block in a stud wall", b.wallId, b.outline, b.z0, b.z1);
  for (const id of new Set(read.settings.scope?.framing ?? [])) {
    const set = elements[id];
    const slabId = set ? floorFramingOf(elements, set, unitSystemOf(ctx.model))?.floorId : null;
    const slab = slabId ? elements[slabId] : undefined;
    if (slab?.kind !== "slab") continue;
    const under = floorFramingOf(elements, set as BimElement, unitSystemOf(ctx.model))?.joistTopMm ?? 0;
    const holes = slab.placement?.kind === "area" ? slab.placement.holes ?? [] : [];
    for (const p of areaConvexPieces(slab.outline, holes) ?? []) through(slab.id, "a framed floor", slab.id, p, under, under + slab.thickness);
  }
}

export const fireBlockingInputsRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_INPUTS_RULE_ID, version: 1, pack, severity: "error", title: "Fire blocking that can't be worked out: no confirmed IRC 2021 Code of Record, or framing it names that is missing or has no members",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "IRC 2021 R302.11 and R302.12 only. Other editions are refused, not approximated.", run: run("error", FIRE_BLOCKING_INPUTS_RULE_ID),
});
export const fireBlockingReviewRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_REVIEW_RULE_ID, version: 1, pack, severity: "warning", title: "Fire blocking to decide: a dropped ceiling, parallel studs, stairs, a cornice or draftstopping the model can't settle, or saved blocks out of date",
  scope: "element", kinds: ["component"], reads: READS, dependencyIds, limits: "Listed framing sets only. Chimneys, chases and soffits with no framing are not found, and no fire-resistance rating is checked.", run: run("warning", FIRE_BLOCKING_REVIEW_RULE_ID),
});
export const fireBlockingServicesRule = (pack: string): RuleDef => ({
  id: FIRE_BLOCKING_SERVICES_RULE_ID, version: 1, pack, coordinationGroup: "structure", pairsOnly: true, pairObstacles: { kinds: ["part", "component", "riser_segment"], paddingMm: 0 }, severity: "warning",
  title: "A pipe, duct or conduit through a plate, fire block or framed floor, with no statement of how the opening around it is sealed",
  scope: "element", kinds: ["component"], dependencyIds, limits: "Plates and blocks of the listed walls and the decks of the listed floors. It does not judge a sealant or a listed firestop system, and nothing is moved.", run: runServices,
});
