// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { FOUNDATION_DEPTH_CATEGORY, FOUNDATION_DEPTH_CLASS, foundationDepthOf, foundationDepthSets, foundationDepthValues, isFoundationDepth, type AnchorItem, type FoundationDepthInput, type HoldDownLink, type InsulationItem, type SteppedItem } from "@permitzip/bim-pack-structural";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { elementsOf, unitsOf } from "./kit-wall-framing";

/**
 * structural.foundationDepth / foundationDepthOf / foundationDepthReviews: how
 * deep footings bear below the ground beside them, against depths the engineer
 * states with a source, the slopes beside them, and the bolts through sill plates
 * with their strength, and hold-downs followed to the footing. It moves nothing:
 * a footing that is too shallow is reported and left where it is.
 */
export interface FoundationDepthSpec extends FoundationDepthInput {
  /** Change this review; leave out to create one. */
  readonly id?: string;
}
export type DepthResult = { readonly status: "met" | "short" | "excepted" | "not_applicable" | "not_checked"; readonly required: Measure | null; readonly why: string };
export interface FoundationDepthInfo {
  readonly id: string;
  readonly codeOfRecord: { readonly ok: boolean; readonly text: string };
  /** Every depth and bolt listed was checked. Not that it passed: read each status. False while any sill bolt or hold-down has no strength check. A slope past the ground given shows in `slope.status`. */
  readonly complete: boolean;
  readonly footings: readonly { readonly id: string; readonly mark: string; readonly place: "exterior" | "interior"; readonly bottom: Measure; readonly lowestGrade: Measure | null; readonly depth: Measure | null; readonly frost: DepthResult; readonly minimum: DepthResult;
    /** Shortest way from the bottom edge out to the ground, any direction. */ readonly nearestGround: Measure | null;
    readonly slope: { readonly status: DepthResult["status"]; readonly kind: "descending" | "ascending" | null; readonly height: Measure | null; readonly required: Measure | null; readonly distance: Measure | null; readonly why: string } }[];
  /** Footings within 20 ft that nobody listed or left out. */
  readonly unreviewed: readonly string[];
  readonly plates: readonly { readonly wall: string; readonly length: Measure; readonly bolts: number; readonly widestGap: Measure; readonly why: string | null; /** Bolts in block, laid out and checked by that wall's masonry design. */ readonly byMasonry: { readonly id: string; readonly status: "ok" | "over" | "not_checked"; readonly why: string } | null }[];
  /** Where long plates are cut. */
  readonly plateJoints: readonly { readonly wall: string; readonly x: Measure; readonly y: Measure }[];
  readonly bolts: readonly { readonly wall: string; readonly x: Measure; readonly y: Measure; readonly into: string | null; /** Concrete, steel and plate checks. Empty without a design and loads. */ readonly checks: readonly AnchorItem[]; /** Over all its checks. A bolt placed by a spacing rule alone is "not_checked". */ readonly strength: "met" | "over" | "not_checked" }[];
  /** Each hold-down from the wall to its footing. `status` is "met" only with every link named and met. */
  readonly holdDowns: readonly { readonly id: string; readonly wall: string; readonly x: Measure | null; readonly y: Measure | null; readonly into: string | null; readonly status: "met" | "over" | "not_checked"; /** Pounds, at each load level that is known. */ readonly tension: { readonly strengthLb: number | null; readonly serviceLb: number | null; readonly from: string };
    readonly links: readonly HoldDownLink[]; readonly checks: readonly AnchorItem[]; /** What to give the foundation's own checks: its footing and the load that lifts it. */ readonly toFooting: { readonly footing: string | null; readonly strengthLb: number | null; readonly serviceLb: number | null } }[];
  /** Braced wall lines on a foundation that steps, IRC 2021 R602.11.2. */
  readonly stepped: readonly { readonly line: string; readonly status: "met" | "short" | "not_checked" | "not_applicable"; readonly varies: Measure; readonly items: readonly SteppedItem[]; readonly why: string }[];
  /** The frost insulation, item by item. Null where none is stated or needed. */
  readonly insulation: { readonly status: "met" | "short" | "not_checked"; readonly items: readonly InsulationItem[] } | null;
  /** The foundation's height over the gutter or inlet the site drains to. Null where none is stated. */
  readonly drainage: { readonly status: "met" | "short" | "excepted" | "not_checked"; readonly point: Measure | null; readonly footings: readonly { readonly id: string; readonly top: Measure | null; readonly needed: Measure }[]; readonly why: string } | null;
  readonly boltRule: string | null;
  readonly findings: readonly { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly message: string; readonly ids: readonly string[] }[];
}

const fail = (call: string, message: string): never => { throw new ScriptRunError(`${call}: ${message}`); };
const mm = (v: number): Measure => measure("length", Math.round(v * 10) / 10 + 0, "mm");
function reviewElement(ctx: ScriptContext, call: string, id: string): BimElement {
  const el = elementsOf(ctx)[id];
  return el && isFoundationDepth(el) ? el : fail(call, `there is no foundation depth review ${id}. Read components in the script's reads.`);
}
function info(ctx: ScriptContext, el: BimElement): FoundationDepthInfo {
  const r = foundationDepthOf(elementsOf(ctx), el, unitsOf(ctx)) ?? fail("structural.foundationDepthOf", `${el.id} is not a foundation depth review.`);
  const result = (c: { status: DepthResult["status"]; requiredMm: number | null; why: string }): DepthResult => ({ status: c.status, required: c.requiredMm === null ? null : mm(c.requiredMm), why: c.why });
  return {
    id: r.id, complete: r.complete, boltRule: r.criteria?.source ?? null,
    codeOfRecord: { ok: r.code.ok, text: r.code.ok ? `IRC ${r.code.record.edition} (${r.code.record.source})` : r.code.reason },
    footings: r.footings.map((f) => ({ id: f.id, mark: f.mark, place: f.place, bottom: mm(f.bottomMm), lowestGrade: f.lowestGradeMm === null ? null : mm(f.lowestGradeMm), depth: f.coverMm === null ? null : mm(f.coverMm), frost: result(f.frost), minimum: result(f.minimum), nearestGround: f.nearestGroundMm === null ? null : mm(f.nearestGroundMm),
      slope: { status: f.slope.status, kind: f.slope.worst?.kind ?? null, height: f.slope.worst ? mm(f.slope.worst.heightMm) : null, required: f.slope.worst ? mm(f.slope.worst.requiredMm) : null, distance: f.slope.worst ? mm(f.slope.worst.distanceMm) : null, why: f.slope.why } })),
    unreviewed: r.unreviewed,
    plates: r.plates.map((p) => ({ wall: p.wallId, length: mm(p.lengthMm), bolts: p.bolts, widestGap: mm(p.widestGapMm), why: p.why, byMasonry: p.byMasonry ?? null })),
    plateJoints: r.joints.map((j) => ({ wall: j.wallId, x: mm(j.at.x), y: mm(j.at.y) })),
    bolts: r.bolts.map((b) => ({ wall: b.wallId, x: mm(b.at.x), y: mm(b.at.y), into: b.intoId, checks: b.checks, strength: b.strength })),
    holdDowns: r.holdDowns.map((h) => ({ id: h.id, wall: h.wallId, x: h.at ? mm(h.at.x) : null, y: h.at ? mm(h.at.y) : null, into: h.intoId, status: h.status, tension: { strengthLb: h.forces.strengthLb, serviceLb: h.forces.serviceLb, from: h.forces.from }, links: h.links, checks: h.checks, toFooting: { footing: h.footingId, strengthLb: h.forces.strengthLb, serviceLb: h.forces.serviceLb } })),
    stepped: r.stepped.map((l) => ({ line: l.line, status: l.status, varies: mm(l.variesMm), items: l.items, why: l.why })),
    insulation: r.insulation ? { status: r.insulation.status, items: r.insulation.items } : null,
    drainage: r.drainage ? { status: r.drainage.status, point: r.drainage.pointMm === null ? null : mm(r.drainage.pointMm), footings: r.drainage.rows.map((d) => ({ id: d.footingId, top: d.topMm === null ? null : mm(d.topMm), needed: mm(d.neededMm) })), why: r.drainage.why } : null,
    findings: r.findings.map((f) => ({ severity: f.severity, code: f.code, message: f.message, ids: f.ids })),
  };
}

export const foundationDepth = {
  /** State a foundation depth review, or change one by its id. Returns its id. */
  foundationDepth(ctx: ScriptContext, spec: FoundationDepthSpec): string {
    const call = "structural.foundationDepth";
    const { id: given, ...input } = spec;
    const encoded = foundationDepthValues(input);
    if ("refused" in encoded) return fail(call, encoded.refused);
    const elements = elementsOf(ctx);
    const had = given === undefined ? undefined : elements[given];
    if (had) {
      if (!isFoundationDepth(had)) fail(call, `${had.id} is a ${had.kind}, not a foundation depth review.`);
      ctx.edit({ type: "set_element_values", elementIds: [had.id], values: encoded.values });
      return had.id;
    }
    const first = spec.footings.map((f) => elements[f.id]).find((e) => e?.kind === "component" && e.placement?.kind === "point");
    if (first?.kind !== "component" || first.placement?.kind !== "point") return fail(call, "footings names no footing in the model. Lay the foundation first, and read components.");
    const id = given ?? ctx.id("foundation-depth");
    ctx.edit({
      type: "create_element", elementId: id, levelId: first.placement.levelId, kind: "component", category: FOUNDATION_DEPTH_CATEGORY, classId: FOUNDATION_DEPTH_CLASS,
      placement: { kind: "point", position: first.placement.position, rotationDeg: 0 }, size: { widthMm: 300, depthMm: 300 }, values: Object.fromEntries(Object.entries(encoded.values).filter(([, v]) => v !== null)),
    } as Parameters<ScriptContext["edit"]>[0]);
    return id;
  },
  /** Read a review: each footing's depth and what it is held to, the sill bolts, and what is missing. */
  foundationDepthOf(ctx: ScriptContext, id: string): FoundationDepthInfo { return info(ctx, reviewElement(ctx, "structural.foundationDepthOf", id)); },
  /** Every foundation depth review in the model. */
  foundationDepthReviews(ctx: ScriptContext): FoundationDepthInfo[] { return foundationDepthSets(elementsOf(ctx)).map((el) => info(ctx, el)); },
};
