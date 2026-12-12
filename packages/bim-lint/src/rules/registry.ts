import type { BimElement, Component, ElementKind, ModelState, Vec2 } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import type { Aabb, PairMeasure } from "../geometry/convex";
import { isKnownRulePack, type Finding, type LintConfig, type LinkedModelIndex, type LinkedRef, type RulePack, type Ruleset, type Severity } from "../types";
import type { BodyRecord, IndexState, Surface } from "../index-state";

/**
 * Rules are data plus a small pure function. A new rule is one file (or a
 * few lines in its pack), one line in RULES, and a golden test that fires
 * and one near miss that doesn't. Rules never edit the model and never
 * rank: they report what a deterministic test found.
 */

export type RuleScope =
  /** Runs for each of our elements in scope whose kind it lists. */
  | "element"
  /** Runs for views, sheets, viewports and diagram views the edit touched (all of them in a full check). */
  | "document"
  /** Runs for systems with an element in scope. */
  | "system"
  /** Runs only on the elements this edit changed, comparing them with how they were. */
  | "edit";

export interface RuleContext {
  readonly model: ModelState;
  readonly config: LintConfig;
  /** A scoped caller can flag dependencies it could not load for a subject. */
  readonly readIssue?: (element: BimElement) => string | undefined;
  readonly linked: readonly LinkedModelIndex[];
  /** The model before the edit (edit-scope rules only). */
  readonly previous: ModelState | null;
  /** Elements the edit changed (empty in a full check): pair findings are worded from their side. */
  readonly changed: ReadonlySet<string>;
  /** Kinds changed across both sides of a committed edit, when known. */
  readonly changedKinds?: ReadonlySet<string>;
  /** When set, clash pairs are measured only from these elements (see LintScope.pairsFrom). */
  readonly pairsFrom: ReadonlySet<string> | null;
  /** True when an agent made the edit being linted. */
  readonly editedByAgent: boolean;
  /** Project name the title block should print, when the caller knows it. */
  readonly projectName: string | null;
  body(id: string): BodyRecord | undefined;
  /** Bodies (ours and linked) whose boxes meet `box`. */
  bodiesNear(box: Aabb): BodyRecord[];
  /** Native components whose conservative plan bounds meet this rectangle, regardless of height. */
  componentsNear(min: Vec2, max: Vec2): Component[];
  /** Like bodiesNear, without linked bodies that are never clash obstacles (spaces, openings, ceilings, furniture). */
  obstaclesNear(box: Aabb): BodyRecord[];
  /** Surfaces (slabs, roofs, spaces, rooms) whose plan footprint contains the point. */
  surfacesAt(x: number, y: number): Surface[];
  /** Surfaces whose box meets `box`. */
  surfacesNear(box: Aabb): Surface[];
  /** Run elements (segments, fittings) of a system, and the parts they connect. */
  systemMembers(systemId: string): readonly string[];
  /** Clash measurements already made for this pair (to this far distance), kept until either element changes. */
  measured(a: string, b: string, far: number): PairMeasure | undefined;
  remember(a: string, b: string, far: number, m: PairMeasure): void;
  /** Our ceiling components (hosts for ceiling terminals). */
  nativeCeilings(): readonly string[];
  /** True when two of our elements are joined by a link, or both join the same fitting or segment (they meet by design). */
  joined(a: string, b: string): boolean;
  levelNameOf(el: BimElement): string;
  /** Floor elevation of one of our levels by name (exact or normalised), or null. */
  elevationOfLevel(name: string): number | null;
  name(id: string): string;
  emit(f: Omit<Finding, "id" | "elementIds"> & { readonly elementIds: readonly string[]; readonly linked?: readonly LinkedRef[] }): void;
}

export interface AvailabilityContext {
  readonly model: ModelState;
  readonly linked: readonly LinkedModelIndex[];
  readonly hasNativeCeilings: boolean;
}

/** Built-in kernel element kind or add-on-owned kind (`pack.kind`). */
export type LintElementKind = ElementKind | `${string}.${string}`;

export interface RuleDef {
  readonly id: string;
  readonly version: number;
  readonly pack: RulePack;
  /** Include this add-on rule in coordination checks and their named category. */
  readonly coordinationGroup?: "junctions";
  readonly severity: Severity;
  /** Plain words: what it flags. */
  readonly title: string;
  readonly scope: RuleScope;
  readonly kinds?: readonly LintElementKind[];
  /**
   * Other kinds the rule reads (a column rule that reads the footing under
   * it). When an edit changes one, the rule re-runs on every element it
   * lints, not only those near the edit, so a deleted footing re-flags its
   * column. Element-scope rules only.
   */
  readonly reads?: readonly LintElementKind[];
  /** The records this subject uses, including missing named targets. Used to load scoped previews and match indirect edits without changing a finding's identity. */
  dependencyIds?(model: ModelState, subject: BimElement): readonly string[];
  /** Check a partial script slice against a subject's named dependencies, when bringing every record of a kind is unnecessary. */
  partialReadIssue?(model: ModelState, subject: BimElement, scope: PackReadScope): string | null;
  /** Specific owners to recheck when their named targets change, including deleted target ids. */
  readersOf?(index: Pick<IndexState, "wallsAttachedTo">, changedIds: readonly string[]): Iterable<BimElement>;
  /**
   * The rule only reports clash pairs measured from the element (see
   * RuleContext.pairsFrom), so when `pairsFrom` is set it has nothing to say
   * about an element outside it and the engine doesn't call it there.
   */
  readonly pairsOnly?: boolean;
  /**
   * Where the rule runs among the others, lower first (built-in groups are
   * 100–1200 in steps of 100). A rule without one runs after every ranked
   * rule, in the order it was contributed.
   */
  readonly rank?: number;
  /** Null when it can run on this model; else why it can't yet (shown as "not available"). */
  available?(ctx: AvailabilityContext): string | null;
  run(ctx: RuleContext, el: BimElement): void;
}

/** Which packs each ruleset runs. */
export const RULESET_PACKS: Readonly<Record<Ruleset, readonly RulePack[]>> = {
  default: ["coordination", "placement", "clearance", "systems", "documents", "electrical"],
  coordination: ["coordination", "placement", "clearance"],
  documents: ["documents"],
  issue: ["coordination", "placement", "clearance", "systems", "documents", "electrical", "process"],
};

/** Rulesets that also run every add-on pack's rules (a pack's `pack` is its namespace, never a built-in pack). */
const RULESETS_WITH_PACK_RULES: ReadonlySet<Ruleset> = new Set<Ruleset>(["default", "issue"]);

function includedInRuleset(rule: RuleDef, packs: ReadonlySet<string>, withPackRules: boolean): boolean {
  return packs.has(rule.pack) || (withPackRules && !isKnownRulePack(rule.pack)) ||
    (rule.coordinationGroup !== undefined && packs.has("coordination"));
}

/** Scalar or string-list parameter value passed as a rule override from project or firm settings. */
export type RuleParamValue = number | string | boolean | readonly string[];

/** Per-rule override supplied by project or firm settings (enable/disable, severity, or parameter thresholds). */
export interface RuleOverride {
  readonly enabled?: boolean;
  readonly severity?: Severity;
  readonly params?: Readonly<Record<string, RuleParamValue>>;
}

/** Map of rule id → override from project or firm settings. */
export type RuleOverrideMap = Readonly<Record<string, RuleOverride>>;

/** Extended configuration view that optionally carries per-rule overrides alongside standard LintConfig fields. */
export interface ExtensibleRuleConfig extends Pick<LintConfig, "ruleset" | "disabled_rules"> {
  readonly rule_overrides?: RuleOverrideMap;
}

/** Inspectable metadata for one lint rule under a given configuration. */
export interface RuleConfigEntry {
  readonly id: string;
  readonly version: number;
  readonly pack: RulePack;
  /** "kernel" for built-in rules, or "addon" for add-on contributed rules. */
  readonly source: "kernel" | "addon";
  readonly scope: RuleScope;
  readonly title: string;
  readonly defaultSeverity: Severity;
  readonly severity: Severity;
  readonly inRuleset: boolean;
  readonly enabled: boolean;
  readonly hasOverride: boolean;
  readonly params: Readonly<Record<string, RuleParamValue>>;
}

/** Whether a rule ships with the built-in kernel or comes from an add-on pack. */
export function ruleSourceOf(rule: Pick<RuleDef, "id" | "pack">, builtinIds?: ReadonlySet<string>): "kernel" | "addon" {
  if (builtinIds) return builtinIds.has(rule.id) ? "kernel" : "addon";
  return isKnownRulePack(rule.pack) ? "kernel" : "addon";
}

/** Merge layered rule overrides (e.g. firm defaults overridden by project settings) without mutating inputs. */
export function mergeRuleOverrides(base?: RuleOverrideMap, patch?: RuleOverrideMap): RuleOverrideMap {
  if (!base && !patch) return {};
  if (!base) return { ...patch };
  if (!patch) return { ...base };
  const merged: Record<string, RuleOverride> = { ...base };
  for (const [ruleId, next] of Object.entries(patch)) {
    const prev = merged[ruleId];
    if (!prev) {
      merged[ruleId] = next;
    } else {
      const params = prev.params || next.params ? { ...(prev.params ?? {}), ...(next.params ?? {}) } : undefined;
      merged[ruleId] = {
        ...prev,
        ...next,
        ...(params ? { params } : {}),
      };
    }
  }
  return merged;
}

/** Read effective parameter values for one rule by merging rule defaults with any configured overrides. */
export function resolveRuleParams<T extends Readonly<Record<string, RuleParamValue>> = Readonly<Record<string, RuleParamValue>>>(
  config: ExtensibleRuleConfig,
  ruleId: string,
  defaults?: T,
): Readonly<Record<string, RuleParamValue>> {
  const overrideParams = config.rule_overrides?.[ruleId]?.params;
  if (!overrideParams) return defaults ? { ...defaults } : {};
  return { ...(defaults ?? {}), ...overrideParams };
}

/** Resolve one rule's effective state (enabled, severity, source, params) under `config`. */
export function resolveRuleConfig(
  rule: RuleDef,
  config: ExtensibleRuleConfig,
  builtinIds?: ReadonlySet<string>,
): RuleConfigEntry {
  const packs = new Set<string>(RULESET_PACKS[config.ruleset]);
  const withPackRules = RULESETS_WITH_PACK_RULES.has(config.ruleset);
  const off = new Set(config.disabled_rules);
  const inRuleset = includedInRuleset(rule, packs, withPackRules);
  const override = config.rule_overrides?.[rule.id];
  const enabled =
    override?.enabled !== undefined ? override.enabled : inRuleset && !off.has(rule.id);
  const severity = override?.severity ?? rule.severity;
  const params = override?.params ? { ...override.params } : {};
  const hasOverride =
    override !== undefined &&
    (override.enabled !== undefined ||
      override.severity !== undefined ||
      (override.params !== undefined && Object.keys(override.params).length > 0));
  return {
    id: rule.id,
    version: rule.version,
    pack: rule.pack,
    source: ruleSourceOf(rule, builtinIds),
    scope: rule.scope,
    title: rule.title,
    defaultSeverity: rule.severity,
    severity,
    inRuleset,
    enabled,
    hasOverride,
    params,
  };
}

/** Inspect every rule in `rules` with its resolved configuration, source, severity, and active overrides. */
export function inspectLintRules(
  rules: readonly RuleDef[],
  config: ExtensibleRuleConfig,
  builtinIds?: ReadonlySet<string>,
): RuleConfigEntry[] {
  return rules.map((r) => resolveRuleConfig(r, config, builtinIds));
}

export function rulesFor(rules: readonly RuleDef[], config: ExtensibleRuleConfig): RuleDef[] {
  const packs = new Set<string>(RULESET_PACKS[config.ruleset]);
  const withPackRules = RULESETS_WITH_PACK_RULES.has(config.ruleset);
  const off = new Set(config.disabled_rules);
  const overrides = config.rule_overrides;
  const out: RuleDef[] = [];
  for (const r of rules) {
    const override = overrides?.[r.id];
    const inRuleset = includedInRuleset(r, packs, withPackRules);
    const enabled = override?.enabled !== undefined ? override.enabled : inRuleset && !off.has(r.id);
    if (!enabled) continue;
    const severityOverride = override?.severity;
    if (severityOverride && severityOverride !== r.severity) {
      out.push({
        ...r,
        severity: severityOverride,
        run: (ctx, el) =>
          r.run(
            {
              ...ctx,
              emit: (f) => ctx.emit({ ...f, severity: severityOverride }),
            },
            el,
          ),
      });
    } else {
      out.push(r);
    }
  }
  return out;
}

const MAX_ID = 160;

/** A finding's subject as it goes into the id: trimmed, with the id's own separator escaped so it can't read as another part. Empty: none. */
function findingSubject(subject: string | undefined): string {
  return (subject ?? "").trim().replace(/%/g, "%25").replace(/\|/g, "%7C");
}

/** Stable finding id: rule plus sorted ids (ours, then linked GlobalIds), then `subject:<what was reviewed>` when the finding has one; long ones are shortened deterministically. */
export function findingId(rule: string, elementIds: readonly string[], linked: readonly LinkedRef[] = [], subject?: string): string {
  const about = findingSubject(subject);
  const parts = [...[...elementIds].sort(), ...linked.map((l) => `linked:${l.globalId}`).sort(), ...(about ? [`subject:${about}`] : [])];
  const id = `${rule}:${parts.join("|")}`;
  if (id.length <= MAX_ID) return id;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${id.slice(0, MAX_ID - 10)}#${(h >>> 0).toString(16)}`;
}
