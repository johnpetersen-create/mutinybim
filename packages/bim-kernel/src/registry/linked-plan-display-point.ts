import { defineExtensionPoint } from "../packs/contract";
import { activePackSet } from "../packs/scope";
import type { PackSet } from "../packs/set";

/**
 * How a linked model's categories show in plans and ceiling plans
 * (`kernel.linked_plan_display` v1). The kernel owns the one rule (which part
 * of the view range an element falls in: cut, below the cut, above it); each
 * add-on says, for the IFC entities its trade owns, what a plan draws in each
 * part. A category no row names is not drawn. Linked elements stay read-only:
 * this decides linework only.
 */

/**
 * Element-local 3D bounds in millimetres (the element's own object XY/Z frame),
 * derived from the linked element's body geometry when available.
 */
export interface LinkedPlanLocalBoundsMm {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Neutral metadata extracted from a linked IFC element for dynamic 2D plan
 * symbol synthesis when the file carries no native FootPrint/Plan curves.
 * Dimensions are in millimetres in the element's local object frame.
 */
export interface LinkedPlanSymbolInput {
  /** Upper-case IFC entity name (e.g. "IFCWALL", "IFCELEMENT"). */
  readonly ifcEntity: string;
  /** Resolved IFC operation or partitioning enum token (instance first, then assigned type/style), upper-case. */
  readonly operationType?: string;
  /** Resolved IFC PredefinedType enum token (instance first, then assigned type/style), upper-case. */
  readonly predefinedType?: string;
  /** Nominal overall span along local X (mm), from IFC OverallWidth or local body bounds. */
  readonly widthMm: number;
  /** Nominal depth along local Y (mm), from local body bounds. */
  readonly depthMm: number;
  /** Nominal overall height along local Z (mm), from IFC OverallHeight or local body bounds. */
  readonly heightMm: number;
  /** Element's 3D body bounds in its local object frame (mm). */
  readonly localBoundsMm: LinkedPlanLocalBoundsMm;
  /** Max chord error when tessellating curves, mm. */
  readonly chordErrorMm: number;
  /** Plain-data rule configuration (`rule.symbolConfig`) for pack or firm customization. */
  readonly config?: Readonly<Record<string, unknown>>;
}

/**
 * Dynamic 2D plan symbol generator for linked elements lacking native 2D curves.
 * Returns flat `[x1, y1, x2, y2, ...]` segments in the element's local XY frame
 * (mm), or `null` to fall back to the element's 3D body projection.
 */
export type LinkedPlanSymbolSynthesizer = (input: LinkedPlanSymbolInput) => readonly number[] | null;

export interface LinkedPlanDisplayRow {
  /** One row per category group (a pack's `zz.louvers`). */
  readonly id: string;
  readonly label: string;
  /** IFC entity names, upper case as the file spells them (IFCWALL). */
  readonly ifcEntities: readonly string[];
  /** body: cut where the plane passes through, the outline of its upper faces elsewhere. symbol: the exporter's 2D plan symbol, a pack's `synthesizeSymbol`, or its body when neither exists. */
  readonly drawAs: "body" | "symbol";
  /** Drawn where the cut plane passes through it. */
  readonly cut: boolean;
  /** Drawn wholly below the cut plane, down to the view's bottom less its depth. */
  readonly below: boolean;
  /** Floor plans: drawn wholly above the cut plane, up to the view's top. */
  readonly above: boolean;
  /** Ceiling plans (looking up from the cut): drawn where cut (when `cut`) and above the cut, up to the view's top. */
  readonly ceilingPlan: boolean;
  /**
   * Ceiling plans with floor underlay enabled: whether elements wholly below
   * the cut plane appear in the floor underlay. Defaults to `ceilingPlan && below`
   * when omitted so packs can explicitly opt categories in or out.
   */
  readonly floorUnderlay?: boolean;
  /** Its upward faces hide linework beneath it. Default true; false for what everything stands on. */
  readonly occludes?: boolean;
  /** Left out at Coarse detail. */
  readonly hideAtCoarse?: boolean;
  /**
   * Body-drawn elements (such as ceilings / IFCCOVERING) can also emit their
   * IFC FootPrint GeometricCurveSet as a secondary overlay layer (`${entity}:GRID`)
   * without replacing their body projection.
   */
  readonly footprintOverlay?: boolean;
  /**
   * Plain-data configuration passed to `synthesizeSymbol` and included in
   * `LinkedPlanDisplay.fingerprint` so custom pack or firm settings invalidate
   * cached background cuts automatically.
   */
  readonly symbolConfig?: Readonly<Record<string, unknown>>;
  /**
   * Dynamic 2D plan symbol generator invoked when `drawAs === "symbol"` and
   * the linked IFC element carries no native 2D FootPrint/Plan curves.
   */
  readonly synthesizeSymbol?: LinkedPlanSymbolSynthesizer;
}

export const LINKED_PLAN_DISPLAY_POINT = defineExtensionPoint<LinkedPlanDisplayRow>({
  id: "kernel.linked_plan_display",
  version: 1,
  label: "Linked model categories in plans",
  idOf: (row) => row.id,
});

const IFC_ENTITY = /^IFC[A-Z0-9]{2,60}$/;

/** Problems with linked plan display rows (pack conformance), in words. */
export function linkedPlanDisplayRowProblems(rows: readonly LinkedPlanDisplayRow[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) out.push(`linked plan display ${row.id} is declared twice`);
    seen.add(row.id);
    if (row.label.trim().length === 0) out.push(`linked plan display ${row.id} has no label`);
    if (row.ifcEntities.length === 0) out.push(`linked plan display ${row.id} names no IFC entity`);
    for (const e of row.ifcEntities) if (!IFC_ENTITY.test(e)) out.push(`linked plan display ${row.id}: "${e}" is not an upper-case IFC entity name such as IFCWALL`);
    if (row.synthesizeSymbol !== undefined && typeof row.synthesizeSymbol !== "function") {
      out.push(`linked plan display ${row.id}: synthesizeSymbol must be a function`);
    }
    if (row.symbolConfig !== undefined && (typeof row.symbolConfig !== "object" || row.symbolConfig === null || Array.isArray(row.symbolConfig))) {
      out.push(`linked plan display ${row.id}: symbolConfig must be a plain object`);
    }
  }
  return out;
}

/** One entity's resolved rule: plain data (plus optional pack symbol synthesizer), so a server can key a cache by it. */
export interface LinkedPlanRule {
  readonly drawAs: "body" | "symbol";
  readonly cut: boolean;
  readonly below: boolean;
  readonly above: boolean;
  readonly ceilingPlan: boolean;
  /** Ceiling plans with floor underlay: explicit opt-in/opt-out for below-cut elements (defaults to `ceilingPlan && below`). */
  readonly floorUnderlay?: boolean;
  readonly occludes: boolean;
  readonly hideAtCoarse: boolean;
  /** Body-drawn elements with `footprintOverlay: true` also emit their IFC FootPrint curves as a secondary overlay (`${entity}:GRID`). */
  readonly footprintOverlay?: boolean;
  /** Plain-data configuration for `synthesizeSymbol` (hashed into `fingerprint`). */
  readonly symbolConfig?: Readonly<Record<string, unknown>>;
  /** Dynamic 2D plan symbol generator when the IFC file has no native 2D curves. */
  readonly synthesizeSymbol?: LinkedPlanSymbolSynthesizer;
}

export interface LinkedPlanDisplay {
  /** By IFC entity name. The first row to name an entity wins (built-in order, then first-party order). */
  readonly rules: Readonly<Record<string, LinkedPlanRule>>;
  /** Changes whenever any rule does: part of every cached cut's key. */
  readonly fingerprint: string;
}

function ruleOf(row: LinkedPlanDisplayRow): LinkedPlanRule {
  return {
    drawAs: row.drawAs,
    cut: row.cut,
    below: row.below,
    above: row.above,
    ceilingPlan: row.ceilingPlan,
    ...(row.floorUnderlay !== undefined ? { floorUnderlay: row.floorUnderlay } : {}),
    occludes: row.occludes !== false,
    hideAtCoarse: row.hideAtCoarse === true,
    ...(row.footprintOverlay === true ? { footprintOverlay: true } : {}),
    ...(row.symbolConfig !== undefined ? { symbolConfig: row.symbolConfig } : {}),
    ...(row.synthesizeSymbol !== undefined ? { synthesizeSymbol: row.synthesizeSymbol } : {}),
  };
}

function canonicalData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalData);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalData((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

function canonicalRule(rule: LinkedPlanRule): Record<string, unknown> {
  return {
    drawAs: rule.drawAs,
    cut: rule.cut,
    below: rule.below,
    above: rule.above,
    ceilingPlan: rule.ceilingPlan,
    ...(rule.floorUnderlay !== undefined ? { floorUnderlay: rule.floorUnderlay } : {}),
    occludes: rule.occludes,
    hideAtCoarse: rule.hideAtCoarse,
    ...(rule.footprintOverlay === true ? { footprintOverlay: true } : {}),
    ...(rule.symbolConfig !== undefined ? { symbolConfig: canonicalData(rule.symbolConfig) } : {}),
    ...(rule.synthesizeSymbol !== undefined ? { hasSynthesizer: true } : {}),
  };
}

/** FNV-1a over the canonical rule text: short, stable, no crypto needed. */
function fingerprintOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function build(set: PackSet): LinkedPlanDisplay {
  return linkedPlanDisplayOf(set.items(LINKED_PLAN_DISPLAY_POINT));
}

/** The display these rows make, in order (the first row to name an entity wins). */
export function linkedPlanDisplayOf(rows: readonly LinkedPlanDisplayRow[]): LinkedPlanDisplay {
  const rules: Record<string, LinkedPlanRule> = {};
  for (const row of rows) {
    const rule = ruleOf(row);
    for (const e of row.ifcEntities) if (!(e in rules)) rules[e] = rule;
  }
  const canonical = Object.keys(rules)
    .sort()
    .map((e) => {
      const rule = rules[e];
      return `${e}=${JSON.stringify(rule ? canonicalRule(rule) : null)}`;
    })
    .join(";");
  return { rules, fingerprint: fingerprintOf(canonical) };
}

/** The linked plan display of the set in force (built once per set). */
export function linkedPlanDisplay(set: PackSet = activePackSet()): LinkedPlanDisplay {
  return set.memo("kernel.linked_plan_display#rules", build);
}

/** Where an element sits in a plan's view range, absolute heights in one frame (mm). */
export interface LinkedPlanRange {
  /** The cut plane. */
  readonly cutMm: number;
  /** The lowest height the view shows (its bottom less its depth). */
  readonly lowMm: number;
  /** The highest height the view shows (its top); Infinity when it sets none. */
  readonly highMm: number;
  /** A ceiling plan: looking up from the cut, so only what is cut or above it shows unless `underlayBelow` is set. */
  readonly lookingUp: boolean;
  /** Ceiling plans: also draw categories opted into floor underlay below the cut. */
  readonly underlayBelow?: boolean;
  /**
   * Ceiling plans with `underlayBelow`: lowest height (mm) for below-cut floor
   * underlay elements when the view's own `lowMm` sits above the floor datum.
   * Defaults to `lowMm`.
   */
  readonly underlayLowMm?: number;
  readonly detail: "coarse" | "medium" | "fine";
}

export type LinkedPlanPlacement = "cut" | "below" | "above" | "skip";

/**
 * The one view-range rule for a linked element: outside the range is skipped;
 * inside, the element is cut, below or above the cut, and its category's rule
 * says whether that part is drawn.
 */
export function linkedPlanPlacement(rule: LinkedPlanRule | undefined, minZ: number, maxZ: number, range: LinkedPlanRange): LinkedPlanPlacement {
  if (!rule) return "skip";
  if (range.detail === "coarse" && rule.hideAtCoarse) return "skip";
  if (minZ > range.highMm) return "skip";
  const cut = minZ < range.cutMm && maxZ > range.cutMm;
  const below = !cut && maxZ <= range.cutMm;
  if (range.lookingUp) {
    // Looking up, elements wholly below the cut show only when floor underlay is enabled and their rule permits it.
    if (below) {
      const inUnderlay = rule.floorUnderlay ?? (rule.ceilingPlan && rule.below);
      if (!range.underlayBelow || !inUnderlay) return "skip";
      const floorLow = range.underlayLowMm !== undefined ? Math.min(range.lowMm, range.underlayLowMm) : range.lowMm;
      return maxZ >= floorLow ? "below" : "skip";
    }
    if (maxZ < range.lowMm) return "skip";
    if (!rule.ceilingPlan) return "skip";
    return cut ? (rule.cut ? "cut" : "skip") : "above";
  }
  if (maxZ < range.lowMm) return "skip";
  if (cut) return rule.cut ? "cut" : "skip";
  if (below) return rule.below ? "below" : "skip";
  return rule.above ? "above" : "skip";
}
