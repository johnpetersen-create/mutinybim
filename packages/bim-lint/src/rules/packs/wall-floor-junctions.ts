// SPDX-License-Identifier: Apache-2.0
import {
  lengthText, measureFloorJunctionClearance, measureWallTopSlabClearance, slabCutKinds, slabMaterialProblem,
  surfaceBoundPlacement, unitSystemOf, type BimElement, type FloorJunctionWitness, type ModelState, type UnitSystem,
  type WallTopSlabWitness,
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
        return [{
          rule: id, elementId: wall.id, targetId: slab.id, end,
          status: "unknown",
          reason: "Wall-to-slab clearance could not be measured (unsupported slab geometry, missing level, or no solid slab contact).",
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
