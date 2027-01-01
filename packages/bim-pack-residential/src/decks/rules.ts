// SPDX-License-Identifier: Apache-2.0
import { levelOf, pointSegmentDistanceMm, wallSpan, wallBodyProfile, lengthText, unitSystemOf, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { asStair } from "@permitzip/bim-pack-architecture";
import { readBooleanValue, readNumberValue, readStringValue, retained, ringCenter, subtractIntervals, wallLengthMm, type Elements, type Interval } from "../geometry";
import { ARCH_RAILING_KIND, ARCH_STAIR_KIND, RESIDENTIAL_PACK_ID } from "../ids";
import { type ScreeningRule, emitFinding, IN_MM } from "../shared";
import { resolveResidentialThresholds } from "../provisions/thresholds";
import { DECK_PARAM } from "./parameters";
import { deckIndexOf, resolveStairMetrics, slabElevationMm, stairContacts } from "./takeoff";

export const DECK_LINT = {
  guardRequired: "residential.deck_guard_required",
  ledgerFlashing: "residential.deck_ledger_flashing",
  stairStringers: "residential.deck_stair_stringers",
} as const;

const GUARD_DROP_THRESHOLD_MM = 30 * IN_MM; // 762 mm
const MAX_RISER_MM = 7.75 * IN_MM; // 196.85 mm
const MIN_TREAD_MM = 10 * IN_MM; // 254 mm
const DEFAULT_COMPOSITE_SPAN_MM = 12 * IN_MM; // 304.8 mm
const DEFAULT_WOOD_SPAN_MM = 16 * IN_MM; // 406.4 mm
const EDGE_TOL_MM = 300;
const STAIR_GAP_PAD_MM = 50;
const UNGUARDED_GAP_TOL_MM = 100;
/** A ledger deck may step down below the house floor (rim/band joist behind the step, e.g. up to 15 in.). */
const LEDGER_WALL_BASE_GAP_MM = 15 * IN_MM;
const PARALLEL_COS_MIN = 0.96;

const VERIFY_NOTICE = "Default IRC screening values; verify local amendments for permit work.";

function levelElevationOf(elements: Elements, levelId: string): number | null {
  const el = elements[levelId];
  return el?.kind === "level" ? el.elevationMm : null;
}

/** The stretch of a deck edge that a wall or rail beside it runs along. It may carry on past either end of the edge. */
function projectCollinearSegment(edgeA: Vec2, edgeU: Vec2, edgeLen: number, segA: Vec2, segB: Vec2): Interval | null {
  const along = (p: Vec2): number => (p.x - edgeA.x) * edgeU.x + (p.y - edgeA.y) * edgeU.y;
  const across = (p: Vec2): number => (p.y - edgeA.y) * edgeU.x - (p.x - edgeA.x) * edgeU.y;
  const segLen = Math.hypot(segB.x - segA.x, segB.y - segA.y);
  const [t0, t1] = [along(segA), along(segB)];
  if (segLen <= 1 || Math.abs(t1 - t0) < PARALLEL_COS_MIN * segLen) return null;
  const start = Math.max(0, Math.min(t0, t1));
  const end = Math.min(edgeLen, Math.max(t0, t1));
  if (end - start <= 1) return null;
  // Slightly out of parallel, a long wall's own ends can be far from an edge it touches.
  const offsetAt = (t: number): number => Math.abs(across(segA) + ((across(segB) - across(segA)) * (t - t0)) / (t1 - t0));
  return Math.max(offsetAt(start), offsetAt(end)) <= EDGE_TOL_MM ? { start, end } : null;
}

function slabAttachment(elements: Elements, slab: Slab): "ledger" | "freestanding" {
  return readStringValue(elements, slab, DECK_PARAM.deckAttachment) === "freestanding" ? "freestanding" : "ledger";
}

export const DECK_GUARD_REQUIRED_RULE: ScreeningRule = {
  id: DECK_LINT.guardRequired,
  version: 2,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Wood deck over 30 in. above grade lacks compliant perimeter guardrails (IRC R312.1 screening)",
  scope: "element",
  kinds: ["slab"],
  reads: [ARCH_RAILING_KIND, ARCH_STAIR_KIND, "slab", "wall", "level", "element_type", "determination"],
  run(ctx, el, screened) {
    if (el.kind !== "slab" || !retained(el)) return;
    const elements = ctx.model.elements;
    if (readBooleanValue(elements, el, DECK_PARAM.isWoodDeck) !== true) return;
    const heightMm = readNumberValue(elements, el, DECK_PARAM.deckHeightAboveGradeMm);
    if (heightMm === undefined || heightMm < 0) {
      emitFinding(ctx, el, {
        rule: DECK_LINT.guardRequired, severity: "warning", elementIds: [el.id], at: ringCenter(el.outline),
        message: `Deck ${el.id} guard not checked. Enter the greatest drop to grade or floor within 36 in. of the open edge (IRC R312.1.1).`,
      });
      return;
    }
    if (el.outline.length < 3) return;
    screened?.();
    if (heightMm <= GUARD_DROP_THRESHOLD_MM + 1e-6) return;

    const guardMinHeightMm = resolveResidentialThresholds(ctx.model).guard.levelIn * IN_MM;
    const index = deckIndexOf(elements);
    const units = unitSystemOf(ctx.model);
    const attachment = slabAttachment(elements, el);
    const contacts = index.stairs.flatMap((st) => stairContacts(elements, st, el).map((point) => ({ point, width: st.widthMm })));

    let missingLenMm = 0;
    const shortRailingIds = new Set<string>();
    const badEdges: number[] = [];

    for (let i = 0; i < el.outline.length; i++) {
      const a = el.outline[i];
      const b = el.outline[(i + 1) % el.outline.length];
      if (!a || !b) continue;
      const edgeLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (edgeLen <= UNGUARDED_GAP_TOL_MM) continue;
      const u: Vec2 = { x: (b.x - a.x) / edgeLen, y: (b.y - a.y) / edgeLen };
      const covered: Interval[] = [];

      const pointAt = (t: number) => ({ x: a.x + t * u.x, y: a.y + t * u.y });
      const protects = (at: Vec2, base: number, top: number, maxBaseGap = UNGUARDED_GAP_TOL_MM) => {
        const z = slabElevationMm(elements, el, at);
        return z !== null && base <= z + maxBaseGap && top + 0.5 >= z + guardMinHeightMm;
      };
      for (const r of index.railings) {
        const level = levelElevationOf(elements, r.levelId);
        if (level === null) continue;
        const base = level + r.baseOffsetMm;
        for (let k = 0; k < r.path.length - 1; k++) {
          const p0 = r.path[k];
          const p1 = r.path[k + 1];
          if (!p0 || !p1) continue;
          const proj = projectCollinearSegment(a, u, edgeLen, p0, p1);
          if (!proj) continue;
          if ([proj.start, proj.end].every((t) => protects(pointAt(t), base, base + r.heightMm))) {
            covered.push(proj);
          } else {
            shortRailingIds.add(r.id);
          }
        }
      }

      if (attachment === "ledger") {
        for (const w of index.walls) {
          const level = levelOf(elements, w);
          const proj = projectCollinearSegment(a, u, edgeLen, w.start, w.end);
          if (!level || !proj) continue;
          const eps = Math.min(1, (proj.end - proj.start) / 4);
          const lo = proj.start + eps;
          const hi = proj.end - eps;
          const stations = [lo, hi];
          const len = wallLengthMm(w);
          for (const p of wallBodyProfile(w) ?? []) {
            const t = (w.start.x - a.x + (w.end.x - w.start.x) * p.atMm / len) * u.x
              + (w.start.y - a.y + (w.end.y - w.start.y) * p.atMm / len) * u.y;
            for (const s of [t - 0.5, t + 0.5]) {
              if (s > lo && s < hi) stations.push(s);
            }
          }
          if (stations.every((t) => {
            const point = pointAt(t);
            const span = wallSpan(w, point);
            return protects(point, level.elevationMm + span.base, level.elevationMm + span.top, LEDGER_WALL_BASE_GAP_MM);
          })) covered.push(proj);
        }
      }

      for (const { point: contactPt, width } of contacts) {
        if (pointSegmentDistanceMm(contactPt, a, b) > 500) continue;
        const t = (contactPt.x - a.x) * u.x + (contactPt.y - a.y) * u.y;
        const half = width / 2 + STAIR_GAP_PAD_MM;
        covered.push({ start: Math.max(0, t - half), end: Math.min(edgeLen, t + half) });
      }

      const unguarded = subtractIntervals([{ start: 0, end: edgeLen }], covered).filter((g) => g.end - g.start > UNGUARDED_GAP_TOL_MM);
      if (unguarded.length > 0) {
        badEdges.push(i + 1);
        missingLenMm += unguarded.reduce((sum, g) => sum + (g.end - g.start), 0);
      }
    }

    if (missingLenMm <= UNGUARDED_GAP_TOL_MM) return;
    const shortNote = shortRailingIds.size > 0
      ? ` Undersized railings (< ${lengthText(guardMinHeightMm, units)}): ${[...shortRailingIds].sort().join(", ")}.`
      : "";
    emitFinding(ctx, el, {
      rule: DECK_LINT.guardRequired,
      severity: "error",
      elementIds: [el.id, ...[...shortRailingIds].sort()],
      at: ringCenter(el.outline),
      message: `Deck ${el.id} is ${lengthText(heightMm, units)} above grade (> ${lengthText(GUARD_DROP_THRESHOLD_MM, units)}) and lacks ${lengthText(guardMinHeightMm, units)} minimum guard coverage along ${lengthText(missingLenMm, units)} (edge ${badEdges.join(", ")}).${shortNote} ${VERIFY_NOTICE}`,
    });
  },
};

export const DECK_LEDGER_FLASHING_RULE: ScreeningRule = {
  id: DECK_LINT.ledgerFlashing,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Ledger-attached wood deck is missing ledger flashing specification (IRC R703.4 / R507.9 screening)",
  scope: "element",
  kinds: ["slab"],
  reads: ["level", "element_type"],
  run(ctx, el, screened) {
    if (el.kind !== "slab" || !retained(el)) return;
    const elements = ctx.model.elements;
    if (readBooleanValue(elements, el, DECK_PARAM.isWoodDeck) !== true) return;
    if (slabAttachment(elements, el) !== "ledger") return;
    screened?.();
    if (readBooleanValue(elements, el, DECK_PARAM.ledgerFlashingSpecified) === true) return;

    emitFinding(ctx, el, {
      rule: DECK_LINT.ledgerFlashing,
      severity: "warning",
      elementIds: [el.id],
      at: ringCenter(el.outline),
      message: `Ledger-attached deck ${el.id} has no ledger flashing specified (${DECK_PARAM.ledgerFlashingSpecified} = true). Specify corrosion-resistant flashing and drainage membrane per IRC R703.4 / R507.9 screening. ${VERIFY_NOTICE}`,
    });
  },
};

export const DECK_STAIR_STRINGERS_RULE: ScreeningRule = {
  id: DECK_LINT.stairStringers,
  version: 1,
  pack: RESIDENTIAL_PACK_ID,
  severity: "error",
  title: "Exterior deck stair fails riser, tread, or stringer spacing screening (IRC R311.7.5)",
  scope: "element",
  kinds: [ARCH_STAIR_KIND],
  reads: ["slab", "level", "element_type"],
  run(ctx, el, screened) {
    if (!retained(el)) return;
    const stair = asStair(el);
    if (!stair) return;
    const elements = ctx.model.elements;

    const explicitDeckStair = readBooleanValue(elements, el, DECK_PARAM.isWoodDeck) === true;
    const metrics = resolveStairMetrics(elements, stair);
    if (!metrics || (!explicitDeckStair && !metrics.attachedDeckSlabId)) return;
    screened?.();

    const units = unitSystemOf(ctx.model);
    const attachedDeck = metrics.attachedDeckSlabId ? elements[metrics.attachedDeckSlabId] : undefined;
    const material =
      readStringValue(elements, el, DECK_PARAM.deckingMaterial) ??
      (attachedDeck ? readStringValue(elements, attachedDeck, DECK_PARAM.deckingMaterial) : undefined) ??
      "wood";
    const isComposite = material === "composite";
    const maxSpanMm =
      readNumberValue(elements, el, DECK_PARAM.stairMaxTreadSpanMm) ??
      (isComposite ? DEFAULT_COMPOSITE_SPAN_MM : DEFAULT_WOOD_SPAN_MM);
    const spacingMm = readNumberValue(elements, el, DECK_PARAM.stairStringerSpacingMm);

    const issues: string[] = [];
    if (metrics.riserMm > MAX_RISER_MM + 0.5) {
      issues.push(`riser ${lengthText(metrics.riserMm, units)} exceeds ${lengthText(MAX_RISER_MM, units)} max (IRC R311.7.5.1)`);
    }
    if (metrics.treadMm < MIN_TREAD_MM - 0.5) {
      issues.push(`tread depth ${lengthText(metrics.treadMm, units)} is below ${lengthText(MIN_TREAD_MM, units)} min (IRC R311.7.5.2)`);
    }
    if (spacingMm !== undefined && spacingMm > maxSpanMm + 0.5) {
      const basis = isComposite ? "composite decking tread span" : "stated/default wood tread span";
      issues.push(`stringer spacing ${lengthText(spacingMm, units)} exceeds ${lengthText(maxSpanMm, units)} ${basis} screening limit`);
    }

    if (issues.length === 0) return;
    emitFinding(ctx, el, {
      rule: DECK_LINT.stairStringers,
      severity: "error",
      elementIds: [el.id, ...(metrics.attachedDeckSlabId ? [metrics.attachedDeckSlabId] : [])],
      at: { x: (stair.start.x + stair.end.x) / 2, y: (stair.start.y + stair.end.y) / 2 },
      aboveLevelMm: metrics.totalRiseMm / 2,
      message: `Exterior deck stair ${el.id} failed screening: ${issues.join("; ")}. ${VERIFY_NOTICE}`,
    });
  },
};

export const DECK_RULES: readonly ScreeningRule[] = [
  DECK_GUARD_REQUIRED_RULE,
  DECK_LEDGER_FLASHING_RULE,
  DECK_STAIR_STRINGERS_RULE,
];
