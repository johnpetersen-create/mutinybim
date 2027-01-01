// SPDX-License-Identifier: Apache-2.0
/**
 * Constructability lint rule for fall hazards (`architecture.fall_hazard`):
 * flags unguarded slab and roof edges, low parapets and open floor/roof
 * openings above a supplied drop where no modelled guard reaches the supplied
 * guard height.
 *
 * Reuses `fallHazards()` directly so the lint rule, `checks.constructability`,
 * `checks.fallHazards`, and per-level plan sheets agree on every measurement.
 * No guard height or minimum drop is bundled or assumed: the rule stays
 * unavailable until `guard_height_in` and `min_drop_in` are set via
 * `checks.configureRules` or session `rule_overrides` / `ruleParams`.
 */
import { lengthText, recordsOfKinds, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { clip, emitNotChecked, feet, resolveRuleConfig, type LintConfig, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { lintScene } from "./building-code-geometry";
import { fallHazards, type FallHazardEdge, type FallHazardOpening, type FallHazardReport } from "./fall-hazards";
import { ROOF_KIND } from "./kinds";

export const FALL_HAZARD_RULE = "architecture.fall_hazard";

const MM_PER_IN = 25.4;
const MM_PER_FT = 304.8;
const PARTIAL_MSG = "Needs the whole model so nearby guards, walls, railings and surfaces below are not missed.";
const UNCONFIGURED_MSG = "Set guard_height_in and min_drop_in with checks.configureRules to run fall-hazard checks (no height is assumed).";

const PARAMS: NonNullable<RuleDef["params"]> = {
  guard_height_in: {
    type: "number",
    default: 0,
    unit: "in",
    min: 0,
    max: 120,
    description: "Lowest guard top that counts, above the walking surface (in.). 0 leaves the rule unconfigured: supply the project's height with checks.configureRules (no height is assumed).",
  },
  min_drop_in: {
    type: "number",
    default: 0,
    unit: "in",
    min: 0,
    max: 240,
    description: "Report an edge or opening only where the drop below exceeds this (in.). Set alongside guard_height_in with checks.configureRules (no drop is assumed).",
  },
  near_equipment_ft: {
    type: "number",
    default: 0,
    unit: "ft",
    min: 0,
    max: 100,
    description: "Distance from an unguarded edge within which nearby parts are noted (ft). 0 omits nearby parts.",
  },
  min_opening_in: {
    type: "number",
    default: 0,
    unit: "in",
    min: 0,
    max: 120,
    description: "Ignore floor and roof openings whose smaller plan dimension is under this (in.). 0 checks every opening.",
  },
  include_construction_only: {
    type: "boolean",
    default: false,
    description: "Also flag edges and openings guarded in the finished model but open during an earlier construction stage.",
  },
};

interface ResolvedFallHazardParams {
  readonly guardHeightMm: number;
  readonly minDropMm: number;
  readonly nearMm?: number;
  readonly minOpeningMm: number;
  readonly includeConstructionOnly: boolean;
}

function resolveParams(params: Readonly<Record<string, unknown>>, config?: LintConfig): ResolvedFallHazardParams | null {
  const guardHeightIn = typeof params.guard_height_in === "number" ? params.guard_height_in : 0;
  const minDropIn = typeof params.min_drop_in === "number" ? params.min_drop_in : 0;
  if (!(guardHeightIn > 0)) return null;
  const explicitMinDrop = config?.rule_overrides?.[FALL_HAZARD_RULE]?.params?.min_drop_in !== undefined;
  if (!(minDropIn > 0) && !explicitMinDrop) return null;
  const nearFt = typeof params.near_equipment_ft === "number" && params.near_equipment_ft > 0 ? params.near_equipment_ft : 0;
  const minOpeningIn = typeof params.min_opening_in === "number" && params.min_opening_in > 0 ? params.min_opening_in : 0;
  return {
    guardHeightMm: guardHeightIn * MM_PER_IN,
    minDropMm: Math.max(0, minDropIn) * MM_PER_IN,
    ...(nearFt > 0 ? { nearMm: nearFt * MM_PER_FT } : {}),
    minOpeningMm: minOpeningIn * MM_PER_IN,
    includeConstructionOnly: params.include_construction_only === true,
  };
}

interface IndexedFallReport {
  readonly report: FallHazardReport;
  readonly edgesBySurface: ReadonlyMap<string, readonly FallHazardEdge[]>;
  readonly openingsBySurface: ReadonlyMap<string, readonly FallHazardOpening[]>;
}

function hasWalkableSurface(model: ModelState): boolean {
  return recordsOfKinds(model.elements, ["slab", ROOF_KIND]).length > 0;
}

function cachedReport(ctx: RuleContext, resolved: ResolvedFallHazardParams): { readonly data: IndexedFallReport } | { readonly failed: unknown } {
  const key = `${FALL_HAZARD_RULE}:${resolved.guardHeightMm}:${resolved.minDropMm}:${resolved.nearMm ?? 0}:${resolved.minOpeningMm}:${resolved.includeConstructionOnly}`;
  return ctx.once(key, () => {
    try {
      const scene = ctx.once("architecture.code.scene", () => lintScene(ctx.model, ctx.obstaclesNear, ctx.unreadBodies));
      const report = fallHazards(ctx.model, {
        guardHeightMm: resolved.guardHeightMm,
        minDropMm: resolved.minDropMm,
        ...(resolved.nearMm !== undefined ? { nearMm: resolved.nearMm } : {}),
        minOpeningMm: resolved.minOpeningMm,
        stages: resolved.includeConstructionOnly,
        maxItems: 1000,
      }, scene);
      const edgesBySurface = new Map<string, FallHazardEdge[]>();
      for (const edge of report.edges) {
        const list = edgesBySurface.get(edge.surfaceId) ?? [];
        list.push(edge);
        edgesBySurface.set(edge.surfaceId, list);
      }
      const openingsBySurface = new Map<string, FallHazardOpening[]>();
      for (const opening of report.openings) {
        const list = openingsBySurface.get(opening.surfaceId) ?? [];
        list.push(opening);
        openingsBySurface.set(opening.surfaceId, list);
      }
      return { data: { report, edgesBySurface, openingsBySurface } };
    } catch (err) {
      // not skipped: caller emits a not-checked finding via emitNotChecked
      return { failed: err };
    }
  });
}

function levelName(ctx: RuleContext, el: BimElement, levelId: string | null): string {
  if (levelId) {
    const lv = ctx.model.elements[levelId];
    if (lv?.kind === "level") return lv.name;
  }
  return ctx.levelNameOf(el);
}

export const fallHazardRule: RuleDef = {
  id: FALL_HAZARD_RULE,
  title: "Unguarded slab or roof edge, low parapet or open floor/roof opening above the supplied drop",
  version: 1,
  pack: "architecture",
  constructability: "fall hazard",
  severity: "warning",
  scope: "element",
  kinds: ["slab", ROOF_KIND],
  reads: ["level", "wall", "architecture.railing", "slab", ROOF_KIND, "part", "construction_stage"],
  params: PARAMS,
  limits: "Design review of what is modelled, not a code compliance check or safety certification. No guard height or drop is assumed: set guard_height_in and min_drop_in with checks.configureRules (or ruleParams in checks.clashes). Reuses checks.fallHazards.",
  available(ctx) {
    if (ctx.partial) return PARTIAL_MSG;
    const resolved = ctx.config ? resolveParams(resolveRuleConfig(fallHazardRule, ctx.config).params, ctx.config) : null;
    if (!resolved) return UNCONFIGURED_MSG;
    if (!hasWalkableSurface(ctx.model)) return "No slabs or roofs in this model to check.";
    return null;
  },
  run(ctx, el) {
    const resolved = resolveParams(ctx.params, ctx.config);
    if (!resolved) return;
    const cached = cachedReport(ctx, resolved);
    if ("failed" in cached) {
      emitNotChecked(ctx, FALL_HAZARD_RULE, el.id, `${clip(ctx.name(el.id), 60)} not checked for fall hazards`, cached.failed);
      return;
    }
    const { edgesBySurface, openingsBySurface } = cached.data;
    const units = unitSystemOf(ctx.model);
    const fmt = (mm: number) => lengthText(mm, units);
    const surfaceLabel = clip(ctx.name(el.id), 36);
    const hint = "Add or raise a guard or parapet, cover the opening, or adjust architecture.fall_hazard parameters with checks.configureRules.";

    const surfaceEdges = edgesBySurface.get(el.id) ?? [];
    const seenEdgeRuns = new Map<string, number>();
    for (const e of surfaceEdges) {
      if (e.timing === "construction_only" && !resolved.includeConstructionOnly) continue;
      const runKey = `${e.edge}:${e.timing}`;
      const runNum = (seenEdgeRuns.get(runKey) ?? 0) + 1;
      seenEdgeRuns.set(runKey, runNum);
      const midX = (e.from.x + e.to.x) / 2;
      const midY = (e.from.y + e.to.y) / 2;
      const guardWords = e.guard === "low"
        ? `guard ${fmt(e.guardMm ?? 0)} < ${fmt(resolved.guardHeightMm)}`
        : `no guard (need ${fmt(resolved.guardHeightMm)})`;
      const timingWords = e.openWhile ? ` [construction: until ${e.openWhile.until.name}]` : "";
      const nearPart = e.nearby.find((n) => n.kind === "part");
      const nearWords = nearPart ? `, near ${nearPart.id}` : "";
      ctx.emit({
        rule: FALL_HAZARD_RULE,
        severity: "warning",
        elementIds: [el.id, ...e.guardIds],
        subject: `edge ${e.edge}${runNum > 1 ? ` run ${runNum}` : ""}${e.timing === "construction_only" ? " construction" : ""}`,
        at: { level: levelName(ctx, el, e.levelId), x_ft: feet(midX), y_ft: feet(midY), z_ft: feet(e.elevationMm), hasPoint: true },
        message: clip(`${surfaceLabel} edge ${e.edge}: ${fmt(e.lengthMm)} open, drop ${fmt(e.dropMm)}, ${guardWords}${nearWords}${timingWords}`),
        fix: { tool: "bim_run_script", hint },
      });
    }

    const surfaceOpenings = openingsBySurface.get(el.id) ?? [];
    for (const o of surfaceOpenings) {
      const permanentHazard = o.hazard;
      const temporaryHazard = !o.hazard && o.timing === "construction_only" && resolved.includeConstructionOnly;
      if (!permanentHazard && !temporaryHazard) continue;
      const timingWords = o.openWhile ? ` [construction: until ${o.openWhile.until.name}]` : "";
      const stateWords = temporaryHazard
        ? "uncovered and unguarded while built"
        : `uncovered, guard ${o.guarded.replace("_", " ")}`;
      const lv = levelName(ctx, el, o.levelId);
      const zMm = ctx.elevationOfLevel(lv) ?? 0;
      ctx.emit({
        rule: FALL_HAZARD_RULE,
        severity: "warning",
        elementIds: [el.id],
        subject: `opening ${o.opening}${temporaryHazard ? " construction" : ""}`,
        at: { level: lv, x_ft: feet(o.center.x), y_ft: feet(o.center.y), z_ft: feet(zMm), hasPoint: true },
        message: clip(`${surfaceLabel} opening ${o.opening} (${fmt(o.widthMm)} x ${fmt(o.depthMm)}): drop ${fmt(o.dropMm)}, ${stateWords}${timingWords}`),
        fix: { tool: "bim_run_script", hint },
      });
    }
  },
};
