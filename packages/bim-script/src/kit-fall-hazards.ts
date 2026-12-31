// SPDX-License-Identifier: Apache-2.0
import {
  fallHazardPlanSheetCommands,
  fallHazards,
  levelsWithWalkableSurfaces,
  type FallHazardReport,
  type FallHazardSheetTitleBlock,
} from "@permitzip/bim-pack-architecture";
import { constructionStages, recordsOfKinds, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { refuseExtraUnit } from "./length-option";
import { onCompleteWorking, ScriptBuildError } from "./working";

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
  /**
   * Evaluate every construction stage in chronological order, returning a per-stage timeline in `stages` showing
   * which edges and openings are open at each stage before later guards or walls are built. Mutually exclusive with `atStage`.
   */
  readonly byStage?: boolean;
  /**
   * Evaluate the model as built up through one construction stage (id or name): only surfaces, guards, covers
   * and parts in stages at or before it (plus unstaged elements) are present. Mutually exclusive with `byStage`.
   */
  readonly atStage?: string;
}

export interface FallHazardSheetSpec {
  /** Sheet number (e.g. `"A-1082"` for one level, or prefix `"FH"` -> `"FH-1"`, `"FH-2"` when creating multiple level sheets). */
  readonly number: string;
  /** Sheet name/title. Default: `"FALL HAZARD PLAN — <level>"`. */
  readonly name?: string;
  /** Single level (id or name) to create a plan sheet for. Omit both `level` and `levels` to create one sheet per level with walkable slabs or roofs. */
  readonly level?: string;
  /** Multiple levels (ids or names) to generate one sheet per level for. Mutually exclusive with `level`. */
  readonly levels?: readonly string[];
  /** Only these slabs and roofs (ids). */
  readonly ids?: readonly string[];
  /** Lowest guard top that counts, above the walking surface (`units.in(42)`). Required: no height is assumed. */
  readonly guardHeight: Measure;
  /** Report an edge only where the surface below is further down than this (`units.in(30)`). Required. */
  readonly minDrop: Measure;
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
  /** Include the 4D per-stage exposure summary on each sheet when the model has construction stages (default true). */
  readonly byStage?: boolean;
  /** Floor plan scale denominator (e.g. 96 or 128). Default chosen automatically to fit the ANSI B sheet. */
  readonly scale?: number;
  /** Sheet discipline (default `"architecture"`). */
  readonly discipline?: string;
  /** Sheet group (default `"Architectural"`). */
  readonly group?: string;
  /** Title block preset (default `"ansi_b_mutinybim"`). */
  readonly titleBlock?: FallHazardSheetTitleBlock;
}

export interface FallHazardSheetItem {
  readonly levelId: string;
  readonly levelName: string;
  readonly sheetId: string;
  readonly number: string;
  readonly name: string;
  readonly viewId: string;
  readonly viewportId: string;
  readonly report: FallHazardReport;
}

export interface FallHazardSheetsResult {
  readonly sheets: readonly FallHazardSheetItem[];
  readonly skippedLevels: readonly { readonly levelId: string; readonly levelName: string; readonly reason: string }[];
}

const KEYS = knownOptionKeys<FallHazardsSpec>({
  guardHeight: true, minDrop: true, levels: true, ids: true, nearEquipment: true, minOpening: true, reach: true, band: true, maxGap: true, maxItems: true, stages: true, byStage: true, atStage: true,
});

const SHEET_KEYS = knownOptionKeys<FallHazardSheetSpec>({
  number: true, name: true, level: true, levels: true, ids: true, guardHeight: true, minDrop: true, nearEquipment: true, minOpening: true, reach: true, band: true, maxGap: true, byStage: true, scale: true, discipline: true, group: true, titleBlock: true,
});

const mm = (m: Measure | undefined, label: string, caller = "checks.fallHazards"): number | undefined => {
  if (m === undefined) return undefined;
  refuseExtraUnit(m, `${caller}: ${label}`);
  try {
    return measureIn(m, "mm");
  } catch {
    throw new ScriptBuildError(`${caller}: ${label} must be a length, such as units.in(42) or units.mm(1070).`);
  }
};

/** Resolve level ids or names to `{ id, name }`; a level the model lacks is an error, so a typo can't hide every edge. */
function resolveLevels(model: ModelState, wanted: readonly string[], caller: string): readonly { readonly id: string; readonly name: string }[] {
  const levels = recordsOfKinds(model.elements, ["level"]) as readonly { readonly id: string; readonly name?: string }[];
  return wanted.map((w) => {
    const hit = levels.find((l) => l.id === w) ?? levels.find((l) => (l.name ?? "").toLowerCase() === w.toLowerCase());
    if (!hit) throw new ScriptBuildError(`${caller}: no level is called "${w}". The levels are ${levels.map((l) => l.name ?? l.id).join(", ")}.`);
    return { id: hit.id, name: hit.name ?? hit.id };
  });
}

function resolveStageId(model: ModelState, wanted: string, caller: string): string {
  const q = wanted.trim();
  if (!q) throw new ScriptBuildError(`${caller}: atStage must be a construction stage id or name.`);
  const stages = constructionStages(model.elements);
  if (stages.length === 0) throw new ScriptBuildError(`${caller}: the model has no construction stages (requested "${wanted}").`);
  const hit = stages.find((s) => String(s.id) === q)
    ?? stages.find((s) => s.stage.name.toLowerCase() === q.toLowerCase());
  if (!hit) {
    throw new ScriptBuildError(`${caller}: no construction stage is called "${wanted}". The stages are ${stages.map((s) => `${s.stage.name} (${s.id})`).join(", ")}.`);
  }
  return String(hit.id);
}

/** Refuses a missing spec or an option nobody reads. */
export function assertFallHazardsSpec(spec: FallHazardsSpec): void {
  if (!spec || typeof spec !== "object") throw new ScriptBuildError("checks.fallHazards: pass { guardHeight, minDrop }, such as { guardHeight: units.in(42), minDrop: units.in(30) }.");
  assertKnownOptions(spec, KEYS, "checks.fallHazards");
  if (spec.byStage !== undefined && typeof spec.byStage !== "boolean") throw new ScriptBuildError("checks.fallHazards: byStage is true or false.");
  if (spec.atStage !== undefined && typeof spec.atStage !== "string") throw new ScriptBuildError("checks.fallHazards: atStage is a construction stage id or name.");
  if (spec.byStage && spec.atStage !== undefined) throw new ScriptBuildError("checks.fallHazards: pass either byStage or atStage, not both.");
  if (spec.stages === false && (spec.byStage || spec.atStage !== undefined)) throw new ScriptBuildError("checks.fallHazards: byStage and atStage require construction stages (do not set stages: false).");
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
  const atStage = spec.atStage !== undefined ? resolveStageId(model, spec.atStage, "checks.fallHazards") : undefined;
  return fallHazards(model, {
    guardHeightMm, minDropMm,
    ...(spec.levels ? { levelIds: resolveLevels(model, spec.levels, "checks.fallHazards").map((l) => l.id) } : {}),
    ...(spec.ids ? { ids: spec.ids } : {}),
    ...(nearMm !== undefined ? { nearMm } : {}),
    ...(minOpeningMm !== undefined ? { minOpeningMm } : {}),
    ...(reachMm !== undefined ? { reachMm } : {}),
    ...(bandMm !== undefined ? { bandMm } : {}),
    ...(maxGapMm !== undefined ? { maxGapMm } : {}),
    ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
    ...(spec.stages !== undefined ? { stages: spec.stages !== false } : {}),
    ...(spec.byStage ? { byStage: true } : {}),
    ...(atStage !== undefined ? { atStage } : {}),
  });
}

/** `documents.fallHazardSheet`: create a tagged fall-hazard plan sheet per level (with optional 4D stage exposure). */
export function buildFallHazardSheet(ctx: ScriptContext, spec: FallHazardSheetSpec): FallHazardSheetsResult {
  const caller = "documents.fallHazardSheet";
  if (!spec || typeof spec !== "object") {
    throw new ScriptBuildError(`${caller}: pass { number, guardHeight, minDrop, level? }, such as { number: "A-1082", level: "Level 2", guardHeight: units.in(42), minDrop: units.in(30) }.`);
  }
  assertKnownOptions(spec, SHEET_KEYS, caller);
  const number = typeof spec.number === "string" ? spec.number.trim() : "";
  if (!number) throw new ScriptBuildError(`${caller}: supply a sheet number, such as "A-1082".`);
  if (spec.level !== undefined && spec.levels !== undefined) {
    throw new ScriptBuildError(`${caller}: pass either level or levels, not both.`);
  }
  if (spec.levels !== undefined && (!Array.isArray(spec.levels) || spec.levels.length === 0)) {
    throw new ScriptBuildError(`${caller}: levels must be a non-empty list of level names or ids (omit it to generate one sheet per level).`);
  }
  if (spec.byStage !== undefined && typeof spec.byStage !== "boolean") {
    throw new ScriptBuildError(`${caller}: byStage is true or false.`);
  }
  if (spec.scale !== undefined && (typeof spec.scale !== "number" || !Number.isFinite(spec.scale) || spec.scale <= 0)) {
    throw new ScriptBuildError(`${caller}: scale must be a positive number, such as 96 or 128.`);
  }
  const guardHeightMm = mm(spec.guardHeight, "guardHeight", caller);
  const minDropMm = mm(spec.minDrop, "minDrop", caller);
  if (guardHeightMm === undefined || !(guardHeightMm > 0)) throw new ScriptBuildError(`${caller}: supply guardHeight above zero, such as units.in(42). No height is assumed.`);
  if (minDropMm === undefined || !(minDropMm >= 0)) throw new ScriptBuildError(`${caller}: supply minDrop, such as units.in(30). No drop is assumed.`);
  const nearMm = mm(spec.nearEquipment, "nearEquipment", caller);
  const minOpeningMm = mm(spec.minOpening, "minOpening", caller);
  const reachMm = mm(spec.reach, "reach", caller);
  const bandMm = mm(spec.band, "band", caller);
  const maxGapMm = mm(spec.maxGap, "maxGap", caller);

  const built = onCompleteWorking(
    ctx,
    caller,
    (model) => {
      const targetLevels = spec.level !== undefined
        ? resolveLevels(model, [spec.level], caller)
        : spec.levels !== undefined
          ? resolveLevels(model, spec.levels, caller)
          : levelsWithWalkableSurfaces(model, spec.ids);

      const skippedLevels: { readonly levelId: string; readonly levelName: string; readonly reason: string }[] = [];
      const activeLevels: { readonly id: string; readonly name: string }[] = [];
      const walkable = new Set(levelsWithWalkableSurfaces(model, spec.ids).map((l) => l.id));
      for (const lv of targetLevels) {
        if (!walkable.has(lv.id)) {
          skippedLevels.push({ levelId: lv.id, levelName: lv.name, reason: "No slabs or roofs to walk on this level." });
          continue;
        }
        activeLevels.push(lv);
      }

      const items: { readonly meta: FallHazardSheetItem; readonly commands: ReturnType<typeof fallHazardPlanSheetCommands>["commands"] }[] = [];
      const multi = activeLevels.length > 1;
      activeLevels.forEach((lv, i) => {
        const sheetNumber = multi ? `${number}-${i + 1}` : number;
        const sheetName = spec.name
          ? (multi ? `${spec.name} — ${lv.name.toUpperCase()}` : spec.name)
          : `FALL HAZARD PLAN — ${lv.name.toUpperCase()}`;
        const sheetId = ctx.id("sheet");
        const viewId = ctx.id("view");
        const viewportId = ctx.id("viewport");
        const noteId = ctx.id("note");
        const markPrefix = ctx.id("fhmark");
        const builtSheet = fallHazardPlanSheetCommands(model, {
          sheetId,
          viewId,
          viewportId,
          noteId,
          markPrefix,
          number: sheetNumber,
          name: sheetName,
          levelId: lv.id,
          levelName: lv.name,
          ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
          ...(spec.group !== undefined ? { group: spec.group } : {}),
          ...(spec.titleBlock !== undefined ? { titleBlock: spec.titleBlock } : {}),
          ...(spec.scale !== undefined ? { scale: spec.scale } : {}),
          ...(spec.byStage !== undefined ? { byStage: spec.byStage } : {}),
          spec: {
            guardHeightMm,
            minDropMm,
            ...(spec.ids ? { ids: spec.ids } : {}),
            ...(nearMm !== undefined ? { nearMm } : {}),
            ...(minOpeningMm !== undefined ? { minOpeningMm } : {}),
            ...(reachMm !== undefined ? { reachMm } : {}),
            ...(bandMm !== undefined ? { bandMm } : {}),
            ...(maxGapMm !== undefined ? { maxGapMm } : {}),
          },
        });
        items.push({
          meta: {
            levelId: lv.id,
            levelName: lv.name,
            sheetId,
            number: sheetNumber,
            name: sheetName,
            viewId,
            viewportId,
            report: builtSheet.report,
          },
          commands: builtSheet.commands,
        });
      });
      return { items, skippedLevels };
    },
    `${caller} reads every slab, roof, wall, railing and stage: set reads: { all: true } and run the script again.`,
  );

  for (const item of built.items) {
    for (const command of item.commands) ctx.edit(command);
  }
  return {
    sheets: built.items.map((item) => item.meta),
    skippedLevels: built.skippedLevels,
  };
}
