// SPDX-License-Identifier: Apache-2.0
import {
  lengthText, measureFloorContactCoverage, measureFloorJunctionClearance, measureWallTopSlabClearance, slabCutKinds,
  slabMaterialProblem, surfaceBoundPlacement, unitSystemOf,
  type BimElement, type FloorContactBindingKind, type FloorContactEnd, type FloorContactFace, type FloorContactIntent,
  type FloorContactSpanRange, type FloorContactStatus, type FloorJunctionWitness, type ModelState, type UnitSystem,
  type UnsupportedContactKind, type WallTopSlabWitness,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import type { VerificationCoverageItem } from "../../coverage";
import { clip, feet } from "../format";
import type { LintElementKind, RuleDef } from "../registry";
import { clearanceWitnesses, finePositiveLength, ROUND_OFF_MM } from "./junction-measurements";

type WallEnd = "base" | "top";
type Witness = FloorJunctionWitness | WallTopSlabWitness;

function distanceText(mm: number, units: UnitSystem, fine: boolean): string {
  const rounded = lengthText(mm, units);
  return fine || rounded === lengthText(0, units) ? finePositiveLength(mm, units) : rounded;
}

function relativeHeight(mm: number, units: UnitSystem, fine: boolean): string {
  if (Math.abs(mm) <= ROUND_OFF_MM) return lengthText(0, units);
  return `${distanceText(Math.abs(mm), units, fine)} ${mm < 0 ? "below" : "above"}`;
}

function clearanceMessage(end: WallEnd, marker: Witness, other: Witness | null, offsetMm: number, face: string, units: UnitSystem): string {
  const intended = relativeHeight(offsetMm, units, false);
  const needsFine = (w: Witness) => relativeHeight(offsetMm - w.deltaMm, units, false) === intended;
  const fine = needsFine(marker) || (other !== null && needsFine(other));
  const planned = relativeHeight(offsetMm, units, fine);
  const observed = (w: Witness) => {
    // Delta compares the wall to the bound height. Subtract it from the saved offset to report physical clearance.
    const relative = relativeHeight(offsetMm - w.deltaMm, units, fine);
    const surface = Math.abs(offsetMm - w.deltaMm) <= ROUND_OFF_MM ? `from the slab ${face}` : `the slab ${face}`;
    const location = w.offAxis ? " at its edge," : " at";
    return `${relative} ${surface}${location} station ${lengthText(w.stationMm, units)}`;
  };
  // A positive delta leaves the wall end short of its intended height.
  const direction = (w: Witness) => (w.deltaMm > 0 ? "low" : "high");
  const error = distanceText(Math.abs(marker.deltaMm), units, fine);
  const message = `Wall ${end} is ${observed(marker)} (${error} too ${direction(marker)}, planned ${planned}).`;
  if (!other) return message;
  const both = `${message} Also ${observed(other)}.`;
  return clip(both) === both ? both : `${message} Also too ${direction(other)} elsewhere.`;
}

function slabBindingInputs(model: ModelState, el: BimElement, end: WallEnd): string[] {
  if (el.kind !== "wall") return [];
  const placement = surfaceBoundPlacement(el);
  const binding = end === "base" ? placement?.baseSurface : placement?.topSurface;
  if (!binding?.elementId || binding.to !== (end === "base" ? "floor" : "structure")) return [];
  const slab = model.elements[binding.elementId];
  const ids: (string | undefined)[] = [binding.elementId, placement?.levelId, placement?.topLevelId];
  if (slab?.kind === "slab" && slab.placement?.kind === "area") ids.push(slab.placement.levelId);
  return [...new Set(ids.filter((id): id is string => !!id))];
}

function slabJunctionRule(end: WallEnd): RuleDef {
  const base = end === "base";
  const id = base ? "wall-floor-junction-clearance" : "wall-top-slab-clearance";
  return {
    id, title: `A wall ${end} differs from its intended slab height`, version: 1,
    pack: "coordination", severity: "warning", scope: "element", kinds: ["wall"], constructability: "gap at structure",
    get reads() {
      return activePackSet().memo("lint.wall-floor-junction.reads", () => ["slab", "level", ...slabCutKinds()] as LintElementKind[]);
    },
    dependencyIds: (model, el) => slabBindingInputs(model, el, end),
    coverage(ctx, wall): readonly VerificationCoverageItem[] {
      if (wall.kind !== "wall") return [];
      const placement = surfaceBoundPlacement(wall);
      const binding = base ? placement?.baseSurface : placement?.topSurface;
      if (!binding?.elementId || binding.to !== (base ? "floor" : "structure")) return [];
      const toleranceMm = ctx.config.tolerance_in * 25.4;
      const dependencyIds = slabBindingInputs(ctx.model, wall, end);
      const slab = ctx.model.elements[binding.elementId];
      if (!slab) {
        return [{
          rule: id, elementId: wall.id, targetId: binding.elementId, end,
          status: ctx.partial ? "unknown" : "fail",
          reason: ctx.partial ? "Bound slab was not loaded in this partial read." : "Bound slab is missing.",
          toleranceMm, dependencyIds,
        }];
      }
      if (slab.kind !== "slab") return [];
      const materialProblem = slabMaterialProblem(ctx.model.elements, slab);
      if (materialProblem) {
        return [{
          rule: id, elementId: wall.id, targetId: slab.id, end,
          status: "unknown", reason: materialProblem, toleranceMm, dependencyIds,
        }];
      }
      const measure = base ? measureFloorJunctionClearance : measureWallTopSlabClearance;
      const measured = measure(ctx.model.elements, wall, slab);
      if (measured.low === null && measured.high === null) {
        const contact = measureFloorContactCoverage(ctx.model.elements, wall, slab, { end, intent: "elevation_only", toleranceMm });
        const reason = contact.status === "not_required" && (contact.coverageRatio ?? 0) === 0
          ? "Wall has an ordinary elevation binding to this slab with no solid slab overlap along its length; clearance over solid material could not be measured."
          : contact.status === "not_verified" && contact.reason
            ? contact.reason
            : "Wall-to-slab clearance could not be measured (unsupported slab geometry, missing level, or no solid slab contact).";
        return [{
          rule: id, elementId: wall.id, targetId: slab.id, end,
          status: "unknown",
          reason,
          toleranceMm, dependencyIds,
        }];
      }
      const face = binding.face ?? (base ? "top" : "underside");
      const offsetMm = binding.offsetMm ?? 0;
      const witnesses = clearanceWitnesses<Witness>(measured, ctx.config.tolerance_in);
      if (witnesses) {
        const { marker } = witnesses;
        const zMm = "wallBaseMm" in marker ? marker.wallBaseMm : marker.wallTopMm;
        const other = witnesses.witnesses.find(w => w !== marker) ?? null;
        return [{
          rule: id, elementId: wall.id, targetId: slab.id, end,
          status: "fail",
          reason: clip(clearanceMessage(end, marker, other, offsetMm, face, unitSystemOf(ctx.model))),
          point: { x: marker.point.x, y: marker.point.y, zMm },
          measured: { deltaMm: marker.deltaMm, stationMm: marker.stationMm },
          requirement: { offsetMm, face },
          toleranceMm, dependencyIds,
        }];
      }
      const low: Witness | null = measured.low;
      const high: Witness | null = measured.high;
      const worst = low && high
        ? (Math.abs(low.deltaMm) >= Math.abs(high.deltaMm) ? low : high)
        : (low ?? high);
      return [{
        rule: id, elementId: wall.id, targetId: slab.id, end,
        status: "pass",
        ...(worst ? {
          point: { x: worst.point.x, y: worst.point.y, zMm: "wallBaseMm" in worst ? worst.wallBaseMm : worst.wallTopMm },
          measured: { deltaMm: worst.deltaMm, stationMm: worst.stationMm },
        } : {}),
        requirement: { offsetMm, face },
        toleranceMm, dependencyIds,
      }];
    },
    run(ctx, wall) {
      if (wall.kind !== "wall") return;
      const placement = surfaceBoundPlacement(wall);
      const binding = base ? placement?.baseSurface : placement?.topSurface;
      if (!binding?.elementId || binding.to !== (base ? "floor" : "structure")) return;
      const slab = ctx.model.elements[binding.elementId];
      if (slab?.kind !== "slab") return;

      const measure = base ? measureFloorJunctionClearance : measureWallTopSlabClearance;
      const result = clearanceWitnesses<Witness>(measure(ctx.model.elements, wall, slab), ctx.config.tolerance_in);
      if (!result) return;
      const { marker, witnesses } = result;
      const other = witnesses.find(w => w !== marker) ?? null;
      const face = binding.face ?? (base ? "top" : "underside");
      const message = clearanceMessage(end, marker, other, binding.offsetMm ?? 0, face, unitSystemOf(ctx.model));
      const zMm = "wallBaseMm" in marker ? marker.wallBaseMm : marker.wallTopMm;
      ctx.emit({
        rule: id, severity: "warning", elementIds: [wall.id, slab.id], message: clip(message),
        at: { level: ctx.levelNameOf(wall), x_ft: feet(marker.point.x, 5), y_ft: feet(marker.point.y, 5), z_ft: feet(zMm, 5) },
      });
    },
  };
}

export const wallFloorJunctionRules: readonly RuleDef[] = [slabJunctionRule("base"), slabJunctionRule("top")];

export interface WallSlabContactRequirement {
  readonly wallId: string;
  readonly slabId: string;
  readonly end?: FloorContactEnd;
  readonly face?: FloorContactFace;
  readonly offsetMm?: number;
  readonly span?: "full" | FloorContactSpanRange;
  readonly intent?: FloorContactIntent;
  readonly toleranceMm?: number;
}

export interface WallSlabContactUnsupportedSpan {
  readonly startMm: number;
  readonly endMm: number;
  readonly lengthMm: number;
  readonly kind: UnsupportedContactKind;
  readonly maxGapMm: number;
  readonly signedDeltaMm?: number;
  readonly summary: string;
}

export interface WallSlabContactWitness {
  readonly kind: UnsupportedContactKind;
  readonly stationMm: number;
  readonly point: { readonly x: number; readonly y: number };
  readonly wallElevationMm: number;
  readonly offAxis: boolean;
  readonly spanStartMm: number;
  readonly spanEndMm: number;
  readonly spanLengthMm: number;
  readonly gapMm: number;
  readonly signedDeltaMm?: number;
  readonly message: string;
}

export interface WallSlabContactItem {
  readonly wallId: string;
  readonly slabId: string;
  readonly end: FloorContactEnd;
  readonly face: FloorContactFace;
  readonly offsetMm: number;
  readonly intent: FloorContactIntent;
  readonly bindingKind: FloorContactBindingKind;
  readonly status: FloorContactStatus;
  readonly toleranceMm: number;
  readonly spanStartMm: number | null;
  readonly spanEndMm: number | null;
  readonly requiredLengthMm: number | null;
  readonly supportedLengthMm: number | null;
  readonly unsupportedLengthMm: number | null;
  readonly coverageRatio: number | null;
  readonly unsupportedSpans: readonly WallSlabContactUnsupportedSpan[];
  readonly witnesses: readonly WallSlabContactWitness[];
  readonly reason?: string;
  readonly note?: string;
  readonly message: string;
}

export interface WallSlabContactSummary {
  readonly total: number;
  readonly clear: number;
  readonly gap: number;
  readonly not_required: number;
  readonly not_verified: number;
  readonly complete: boolean;
  readonly allClear: boolean;
}

export interface WallSlabContactReport {
  readonly unitSystem: UnitSystem;
  readonly summary: WallSlabContactSummary;
  readonly items: readonly WallSlabContactItem[];
}

export interface EvaluateWallSlabContactOptions {
  readonly defaultToleranceMm?: number;
  readonly readIssue?: (req: WallSlabContactRequirement) => string | undefined;
}

function formatPositiveDistance(mm: number, units: UnitSystem): string {
  return distanceText(mm, units, false);
}

function formatSpanSummary(
  span: { readonly startMm: number; readonly endMm: number; readonly lengthMm: number; readonly kind: UnsupportedContactKind; readonly maxGapMm: number; readonly signedDeltaMm?: number },
  units: UnitSystem,
): string {
  const range = `station ${lengthText(span.startMm, units)} to ${lengthText(span.endMm, units)}`;
  const len = formatPositiveDistance(span.lengthMm, units);
  if (span.kind === "beyond_edge") return `Beyond slab edge for ${len} (${range})`;
  if (span.kind === "over_opening") return `Over slab opening for ${len} (${range})`;
  const direction = (span.signedDeltaMm ?? 0) > 0 ? "wall too low" : "wall too high";
  return `Vertical clearance gap up to ${formatPositiveDistance(span.maxGapMm, units)} (${direction}) over ${len} (${range})`;
}

function formatWitnessMessage(
  end: FloorContactEnd,
  w: {
    readonly kind: UnsupportedContactKind;
    readonly stationMm: number;
    readonly offAxis: boolean;
    readonly spanStartMm: number;
    readonly spanEndMm: number;
    readonly spanLengthMm: number;
    readonly gapMm: number;
    readonly signedDeltaMm?: number;
  },
  units: UnitSystem,
): string {
  const range = `station ${lengthText(w.spanStartMm, units)} to ${lengthText(w.spanEndMm, units)}`;
  const spanLen = formatPositiveDistance(w.spanLengthMm, units);
  if (w.kind === "beyond_edge") return `Wall ${end} extends beyond slab edge for ${spanLen} (${range}).`;
  if (w.kind === "over_opening") return `Wall ${end} crosses a slab opening for ${spanLen} (${range}).`;
  const direction = (w.signedDeltaMm ?? 0) > 0 ? "too low" : "too high";
  const where = w.offAxis ? " at its edge," : "";
  return `Wall ${end} has a ${formatPositiveDistance(w.gapMm, units)} vertical gap (${direction})${where} station ${lengthText(w.stationMm, units)} over ${spanLen}.`;
}

/**
 * Evaluate explicit wall-slab support/contact spans (or ordinary elevation bindings)
 * against horizontal slab outlines, authored openings, and vertical clearance tolerance.
 * Formats span and witness descriptions in the model's display units.
 */
export function evaluateWallSlabContact(
  model: ModelState,
  requirements: readonly WallSlabContactRequirement[],
  options: EvaluateWallSlabContactOptions = {},
): WallSlabContactReport {
  const units = unitSystemOf(model);
  const defaultToleranceMm = options.defaultToleranceMm ?? 12.7;
  const items: WallSlabContactItem[] = [];
  let clear = 0;
  let gap = 0;
  let notRequired = 0;
  let notVerified = 0;

  for (const req of requirements) {
    const end: FloorContactEnd = req.end ?? "base";
    const intent: FloorContactIntent = req.intent ?? "contact_required";
    const toleranceMm = req.toleranceMm ?? defaultToleranceMm;
    const wall = model.elements[req.wallId];
    const slab = model.elements[req.slabId];
    const issue = options.readIssue?.(req);
    if (issue) {
      notVerified++;
      const fallbackFace: FloorContactFace = req.face ?? (end === "base" ? "top" : "underside");
      items.push({
        wallId: req.wallId,
        slabId: req.slabId,
        end,
        face: fallbackFace,
        offsetMm: req.offsetMm ?? 0,
        intent,
        bindingKind: "unbound",
        status: "not_verified",
        toleranceMm,
        spanStartMm: null,
        spanEndMm: null,
        requiredLengthMm: null,
        supportedLengthMm: null,
        unsupportedLengthMm: null,
        coverageRatio: null,
        unsupportedSpans: [],
        witnesses: [],
        reason: issue,
        message: `Wall-slab contact could not be verified: ${issue}`,
      });
      continue;
    }

    const measured = measureFloorContactCoverage(model.elements, wall, slab, {
      end,
      ...(req.face !== undefined ? { face: req.face } : {}),
      ...(req.offsetMm !== undefined ? { offsetMm: req.offsetMm } : {}),
      ...(req.span !== undefined ? { span: req.span } : {}),
      intent,
      toleranceMm,
    });

    const unsupportedSpans: WallSlabContactUnsupportedSpan[] = measured.unsupportedSpans.map(s => ({
      ...s,
      summary: formatSpanSummary(s, units),
    }));
    const witnesses: WallSlabContactWitness[] = measured.witnesses.map(w => ({
      kind: w.kind,
      stationMm: w.stationMm,
      point: w.point,
      wallElevationMm: w.lineElevationMm,
      offAxis: w.offAxis,
      spanStartMm: w.spanStartMm,
      spanEndMm: w.spanEndMm,
      spanLengthMm: w.spanLengthMm,
      gapMm: w.gapMm,
      ...(w.signedDeltaMm !== undefined ? { signedDeltaMm: w.signedDeltaMm } : {}),
      message: formatWitnessMessage(measured.end, w, units),
    }));

    let message: string;
    if (measured.status === "not_verified") {
      notVerified++;
      message = `Wall-slab contact could not be verified: ${measured.reason ?? "Geometry could not be verified."}`;
    } else if (measured.status === "clear") {
      clear++;
      const reqLen = lengthText(measured.requiredLengthMm ?? 0, units);
      const fromText = lengthText(measured.spanStartMm ?? 0, units);
      const toText = lengthText(measured.spanEndMm ?? 0, units);
      message = `Wall ${measured.end} has continuous contact with slab ${req.slabId} across ${reqLen} (station ${fromText} to ${toText}).`;
    } else if (measured.status === "gap") {
      gap++;
      const pct = Math.round((measured.coverageRatio ?? 0) * 100);
      const unLen = formatPositiveDistance(measured.unsupportedLengthMm ?? 0, units);
      const reqLen = lengthText(measured.requiredLengthMm ?? 0, units);
      const lead = witnesses[0]?.message ?? "";
      message = `Wall ${measured.end} lacks required contact with slab ${req.slabId} over ${unLen} of ${reqLen} (${pct}% covered). ${lead}`.trim();
    } else {
      notRequired++;
      const reqLen = lengthText(measured.requiredLengthMm ?? 0, units);
      if (unsupportedSpans.length === 0) {
        message = `Ordinary elevation binding (no required contact span declared): wall ${measured.end} is backed by slab ${req.slabId} across ${reqLen}.`;
      } else {
        const pct = Math.round((measured.coverageRatio ?? 0) * 100);
        const unLen = formatPositiveDistance(measured.unsupportedLengthMm ?? 0, units);
        const lead = witnesses[0]?.message ?? "";
        message = `Ordinary elevation binding (no required contact span declared): ${unLen} of ${reqLen} (${pct}% covered) is unbacked. ${lead}`.trim();
      }
    }

    items.push({
      wallId: req.wallId,
      slabId: req.slabId,
      end: measured.end,
      face: measured.face,
      offsetMm: measured.offsetMm,
      intent: measured.intent,
      bindingKind: measured.bindingKind,
      status: measured.status,
      toleranceMm: measured.toleranceMm,
      spanStartMm: measured.spanStartMm,
      spanEndMm: measured.spanEndMm,
      requiredLengthMm: measured.requiredLengthMm,
      supportedLengthMm: measured.supportedLengthMm,
      unsupportedLengthMm: measured.unsupportedLengthMm,
      coverageRatio: measured.coverageRatio,
      unsupportedSpans,
      witnesses,
      ...(measured.reason !== undefined ? { reason: measured.reason } : {}),
      ...(measured.note !== undefined ? { note: measured.note } : {}),
      message,
    });
  }

  const complete = notVerified === 0;
  return {
    unitSystem: units,
    summary: {
      total: items.length,
      clear,
      gap,
      not_required: notRequired,
      not_verified: notVerified,
      complete,
      allClear: complete && gap === 0,
    },
    items,
  };
}
