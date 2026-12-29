// SPDX-License-Identifier: Apache-2.0
import { fallHazards, type FallHazardReport } from "@permitzip/bim-pack-architecture";
import { recordsOfKinds, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { ScriptBuildError } from "./working";

export interface FallHazardsSpec {
  /** Lowest guard top that counts, above the walking surface (`units.in(42)`). Required: no height is bundled. */
  readonly guardHeight: Measure;
  /** Report an edge only where the surface below is further down than this (`units.in(30)`). Required. */
  readonly minDrop: Measure;
  /** Only slabs and roofs on these levels (ids or names). */
  readonly levels?: readonly string[];
  /** Only these slabs and roofs (ids). */
  readonly ids?: readonly string[];
  /** List parts and other openings of the same surface within this distance of an unguarded run (`units.ft(10)`). */
  readonly nearEquipment?: Measure;
  /** Openings whose smaller plan side is under this are counted, not listed (`units.in(12)`). */
  readonly minOpening?: Measure;
  /** How far out from the edge the drop is measured. Default 1 m. */
  readonly reach?: Measure;
  /** How far either side of the edge a guard may stand. Default 300 mm. */
  readonly band?: Measure;
  /** Largest vertical gap below or between pieces that still reads as one guard. Default 150 mm. */
  readonly maxGap?: Measure;
  /** Most edge runs and openings to list each (default 200, at most 1000). */
  readonly maxItems?: number;
  /**
   * Read the construction stages (default true): an edge or opening the finished model guards, but only with a
   * piece in a later stage than the surface's own, is listed with `timing: "construction_only"`. No effect without stages.
   */
  readonly stages?: boolean;
}

const KEYS = knownOptionKeys<FallHazardsSpec>({
  guardHeight: true, minDrop: true, levels: true, ids: true, nearEquipment: true, minOpening: true, reach: true, band: true, maxGap: true, maxItems: true, stages: true,
});

const mm = (m: Measure | undefined, label: string): number | undefined => {
  if (m === undefined) return undefined;
  refuseExtraUnit(m, `checks.fallHazards: ${label}`);
  try {
    return measureIn(m, "mm");
  } catch {
    throw new ScriptBuildError(`checks.fallHazards: ${label} must be a length, such as units.in(42) or units.mm(1070).`);
  }
};

/** Resolve level ids or names to ids; a level the model lacks is an error, so a typo can't hide every edge. */
function levelIds(model: ModelState, wanted: readonly string[]): string[] {
  const levels = recordsOfKinds(model.elements, ["level"]) as readonly { readonly id: string; readonly name?: string }[];
  return wanted.map((w) => {
    const hit = levels.find((l) => l.id === w) ?? levels.find((l) => (l.name ?? "").toLowerCase() === w.toLowerCase());
    if (!hit) throw new ScriptBuildError(`checks.fallHazards: no level is called "${w}". The levels are ${levels.map((l) => l.name ?? l.id).join(", ")}.`);
    return hit.id;
  });
}

/** Refuses a missing spec or an option nobody reads. */
export function assertFallHazardsSpec(spec: FallHazardsSpec): void {
  if (!spec || typeof spec !== "object") throw new ScriptBuildError("checks.fallHazards: pass { guardHeight, minDrop }, such as { guardHeight: units.in(42), minDrop: units.in(30) }.");
  assertKnownOptions(spec, KEYS, "checks.fallHazards");
}

/** `checks.fallHazards` on a whole model. */
export function readFallHazards(model: ModelState, spec: FallHazardsSpec): FallHazardReport {
  assertFallHazardsSpec(spec);
  const guardHeightMm = mm(spec.guardHeight, "guardHeight");
  const minDropMm = mm(spec.minDrop, "minDrop");
  if (guardHeightMm === undefined || !(guardHeightMm > 0)) throw new ScriptBuildError("checks.fallHazards: supply guardHeight above zero, such as units.in(42). No height is assumed.");
  if (minDropMm === undefined || !(minDropMm >= 0)) throw new ScriptBuildError("checks.fallHazards: supply minDrop, such as units.in(30). No drop is assumed.");
  const nearMm = mm(spec.nearEquipment, "nearEquipment");
  const minOpeningMm = mm(spec.minOpening, "minOpening");
  const reachMm = mm(spec.reach, "reach");
  const bandMm = mm(spec.band, "band");
  const maxGapMm = mm(spec.maxGap, "maxGap");
  return fallHazards(model, {
    guardHeightMm, minDropMm,
    ...(spec.levels ? { levelIds: levelIds(model, spec.levels) } : {}),
    ...(spec.ids ? { ids: spec.ids } : {}),
    ...(nearMm !== undefined ? { nearMm } : {}),
    ...(minOpeningMm !== undefined ? { minOpeningMm } : {}),
    ...(reachMm !== undefined ? { reachMm } : {}),
    ...(bandMm !== undefined ? { bandMm } : {}),
    ...(maxGapMm !== undefined ? { maxGapMm } : {}),
    ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
    ...(spec.stages !== undefined ? { stages: spec.stages !== false } : {}),
  });
}
