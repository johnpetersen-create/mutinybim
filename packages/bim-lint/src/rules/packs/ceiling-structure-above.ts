// SPDX-License-Identifier: Apache-2.0
import {
  elementMarkText, elementsOfKind, isAnalyticalStandIn, lengthText, partHosting, partIsSlab, partTypeIsFabric,
  recordsOfKinds, surfaceFaceKinds, surfaceFaceRow, unitSystemOf,
  type BimElement, type PartInstance, type PartTypeElement, type Vec2,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { verticalSpan, type Aabb } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { clip, feet } from "../format";
import type { AvailabilityContext, LintElementKind, RuleContext, RuleDef } from "../registry";
import { isSiteSlabName } from "./footprint";

/**
 * A ceiling-mounted or suspended part with no structural surface or framing
 * member within vertical reach above it (slab, roof, beam, or structural
 * framing — native or linked).
 *
 * Distinct from `no-host`: `no-host` checks whether a `ceiling`-hosted device
 * sits in a ceiling, slab or roof plane within 150 mm, and passes as soon as a
 * drop-ceiling grid is drawn even if no structure exists above that ceiling to
 * tie hanger wires or rods to. This rule checks structural overhead support
 * for `ceiling`, `suspended` and `ceiling_space` parts (and parts with explicit
 * ceiling/hung/suspended/pendant `mounting`).
 */

export const CEILING_NO_STRUCTURE_ABOVE_RULE = "ceiling-no-structure-above";

const MM_PER_IN = 25.4;
/** Default maximum vertical reach up to overhead structure (12 ft). */
export const DEFAULT_MAX_STRUCTURE_REACH_MM = 3658;
const REACH_EPS_MM = 0.5;
const HOSTED_DEVICES: ReadonlySet<string> = new Set(["lighting_fixture", "electrical_device", "air_terminal"]);

function reads(): readonly LintElementKind[] {
  const set = activePackSet();
  return set.memo("lint.ceiling-no-structure-above.reads", () => {
    const faced = surfaceFaceKinds(set).filter((kind) => surfaceFaceRow(kind, set)?.role !== "ceiling");
    return [...new Set(["level", "organization", "slab", "beam", "component", "part_type", ...faced])] as LintElementKind[];
  });
}

const onWall = (part: PartInstance): boolean => part.host?.kind === "wall_face" || part.host?.kind === "linked_wall_face";

function isSite(part: PartInstance, type: PartTypeElement): boolean {
  const flag = (v: unknown) => v === true || (typeof v === "string" && /^(site|true|yes)$/i.test(v));
  const defaults = type.definition.typeValues;
  const location = part.values.location ?? defaults.location;
  return flag(part.values.site) || flag(defaults.site) || (typeof location === "string" && location.toLowerCase() === "site");
}

function explicitMountingText(part: PartInstance, type: PartTypeElement): string {
  const raw = part.values.mounting ?? type.definition.typeValues.mounting;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function needsStructureAbove(part: PartInstance, type: PartTypeElement): boolean {
  if (part.planned !== undefined || isAnalyticalStandIn(part) || partTypeIsFabric(type) || isSite(part, type) || onWall(part)) return false;
  const mode = partHosting(type.id, type.definition, part.mount)?.mode;
  if (mode === "ceiling" || mode === "suspended" || mode === "ceiling_space") return true;
  if (mode !== undefined) return false;
  const m = explicitMountingText(part, type);
  return m.length > 0 && /ceiling|hung|suspend|pendant/.test(m) && !/wall|floor|roof|grade|pad|curb|base|slab/.test(m);
}

function hasAnyStructure(ctx: AvailabilityContext): boolean {
  if (ctx.linked.some((m) => m.elements.some((e) => e.kind === "slab" || e.kind === "roof" || e.kind === "beam"))) return true;
  const elements = ctx.model.elements;
  for (const slab of elementsOfKind(elements, "slab")) {
    if (!isAnalyticalStandIn(slab) && !isSiteSlabName(elementMarkText(slab) || slab.id)) return true;
  }
  for (const beam of elementsOfKind(elements, "beam")) {
    if (!isAnalyticalStandIn(beam)) return true;
  }
  const faced = surfaceFaceKinds().filter((kind) => surfaceFaceRow(kind)?.role !== "ceiling");
  if (faced.length > 0) {
    for (const el of recordsOfKinds(elements, faced)) {
      if (!isAnalyticalStandIn(el)) return true;
    }
  }
  for (const part of elementsOfKind(elements, "part")) {
    if (!isAnalyticalStandIn(part) && partIsSlab(elements, part) && !isSiteSlabName(elementMarkText(part) || part.id)) return true;
  }
  for (const comp of elementsOfKind(elements, "component")) {
    if (!isAnalyticalStandIn(comp) && comp.partition?.discipline === "structural" && comp.category !== "column" && comp.category !== "footing" && comp.category !== "wall") return true;
  }
  return false;
}

function samplePoints(box: Aabb): Vec2[] {
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const pts: Vec2[] = [{ x: cx, y: cy }];
  const dx = (box.max.x - box.min.x) * 0.45;
  const dy = (box.max.y - box.min.y) * 0.45;
  if (dx > 1 || dy > 1) {
    pts.push(
      { x: cx - dx, y: cy - dy },
      { x: cx + dx, y: cy - dy },
      { x: cx + dx, y: cy + dy },
      { x: cx - dx, y: cy + dy },
    );
  }
  return pts;
}

function isOverheadStructuralBody(ctx: RuleContext, partId: string, body: BodyRecord): boolean {
  if (body.elementId === partId) return false;
  if (body.elementId === null) {
    return body.linkedKind === "beam" || body.linkedKind === "slab" || body.linkedKind === "roof";
  }
  if (!ctx.coexists(partId, body.elementId)) return false;
  const el = ctx.model.elements[body.elementId];
  if (!el || isAnalyticalStandIn(el)) return false;
  if (el.kind === "wall" || el.kind === "column") return false;
  if (el.kind === "slab" && isSiteSlabName(elementMarkText(el) || el.id)) return false;
  if (el.kind === "component" && (el.category === "column" || el.category === "footing" || el.category === "wall" || el.category === "ceiling")) return false;
  return el.kind === "beam" || el.kind === "slab" || body.kind === "structure" || body.kind === "roof";
}

function bodyLabel(ctx: RuleContext, body: BodyRecord): string {
  if (body.linked) return `${body.linked.name || body.linked.ifcClass} (linked)`;
  return body.elementId ? ctx.name(body.elementId) : "structure";
}

export const ceilingNoStructureAboveRule: RuleDef = {
  id: CEILING_NO_STRUCTURE_ABOVE_RULE,
  version: 1,
  pack: "constructability",
  constructability: "unsupported",
  severity: "warning",
  title: "A ceiling-mounted or suspended part with no slab, roof or structural member within reach above it",
  scope: "element",
  kinds: ["part"],
  get reads() {
    return reads();
  },
  params: {
    max_reach_mm: {
      type: "number",
      default: DEFAULT_MAX_STRUCTURE_REACH_MM,
      unit: "mm",
      min: 300,
      max: 30480,
      description: "Maximum vertical distance above a ceiling-mounted or suspended part to look for a slab, roof or structural member to hang from (default 3658 mm / 12 ft).",
    },
  },
  notChecked: {
    skips: (model, el) => {
      if (el.kind !== "part" || el.planned !== undefined || isAnalyticalStandIn(el) || onWall(el)) return false;
      const type = model.elements[el.typeId];
      if (type?.kind !== "part_type" || partTypeIsFabric(type) || isSite(el, type)) return false;
      if (!HOSTED_DEVICES.has(type.definition.category)) return false;
      if (partHosting(type.id, type.definition, el.mount) !== undefined) return false;
      return explicitMountingText(el, type) === "";
    },
    words: (n) => `not checked for structure above: ${n === 1 ? "1 light, electrical device or air terminal" : `${n} lights, electrical devices or air terminals`}, mounting unknown. Set type hosting to "ceiling", "suspended" or "ceiling_space" to check, or "wall_face", "floor" or "free".`,
  },
  available: (ctx) => (hasAnyStructure(ctx) ? null : "No slabs, roofs or structural members in this model or its linked models to hang from"),
  run(ctx: RuleContext, el: BimElement): void {
    if (el.kind !== "part") return;
    const type = ctx.model.elements[el.typeId];
    if (type?.kind !== "part_type" || !needsStructureAbove(el, type)) return;
    const body = ctx.body(el.id);
    if (!body) return;

    const rawReach = ctx.params.max_reach_mm;
    const reachMm = typeof rawReach === "number" && Number.isFinite(rawReach) && rawReach > 0 ? rawReach : DEFAULT_MAX_STRUCTURE_REACH_MM;
    const tolMm = ctx.config.tolerance_in * MM_PER_IN;
    const topZ = body.box.max.z;
    const pts = samplePoints(body.box);
    let nearestAbove: { readonly name: string; readonly gapMm: number } | null = null;

    // 1. Structural surfaces (slabs and roofs, native or linked) above the part footprint.
    for (const pt of pts) {
      for (const s of ctx.surfacesAt(pt.x, pt.y)) {
        if (s.kind !== "slab" && s.kind !== "roof") continue;
        if (!s.roof && isSiteSlabName(s.name)) continue;
        if (s.elementId !== null && !ctx.coexists(el.id, s.elementId)) continue;
        if (s.top < topZ - tolMm) continue;
        const gapMm = Math.max(0, s.bottom - topZ);
        if (gapMm <= reachMm + REACH_EPS_MM) return;
        if (!nearestAbove || gapMm < nearestAbove.gapMm) {
          nearestAbove = { name: `${s.name}${s.linked ? " (linked)" : ""}`, gapMm };
        }
      }
    }

    // 2. Structural members and bodies (beams, joists, trusses, linked beams/slabs/roofs) above the part footprint.
    const searchBox: Aabb = {
      min: { x: body.box.min.x, y: body.box.min.y, z: body.box.min.z - tolMm },
      max: { x: body.box.max.x, y: body.box.max.y, z: topZ + reachMm + REACH_EPS_MM },
    };
    for (const b of ctx.bodiesNear(searchBox)) {
      if (!isOverheadStructuralBody(ctx, el.id, b) || b.box.max.z < topZ - tolMm) continue;
      for (const piece of b.pieces()) {
        for (const pt of pts) {
          const span = verticalSpan(piece, pt.x, pt.y);
          if (!span || span.hi < topZ - tolMm) continue;
          const gapMm = Math.max(0, span.lo - topZ);
          if (gapMm <= reachMm + REACH_EPS_MM) return;
          if (!nearestAbove || gapMm < nearestAbove.gapMm) {
            nearestAbove = { name: bodyLabel(ctx, b), gapMm };
          }
        }
      }
    }

    const cx = (body.box.min.x + body.box.max.x) / 2;
    const cy = (body.box.min.y + body.box.max.y) / 2;
    const units = unitSystemOf(ctx.model);
    const reachText = lengthText(reachMm, units);
    const detail = nearestAbove
      ? ` (nearest is ${nearestAbove.name}, ${lengthText(nearestAbove.gapMm, units)} above)`
      : "";
    ctx.emit({
      rule: CEILING_NO_STRUCTURE_ABOVE_RULE,
      severity: "warning",
      elementIds: [el.id],
      at: { level: ctx.levelNameOf(el), x_ft: feet(cx), y_ft: feet(cy), z_ft: feet(topZ) },
      message: clip(`${ctx.name(el.id)} has no slab, roof or structural member within ${reachText} above it${detail}`),
      fix: { tool: "bim_run_script", hint: "add a slab, roof or structural member above it, raise the part within reach, or tune max_reach_mm with checks.configureRules" },
    });
  },
};
