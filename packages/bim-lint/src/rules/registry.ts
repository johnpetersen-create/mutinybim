import { recordsOfKinds, sha384Digest, type BimElement, type Component, type ADDON_HOSTED_ELEMENT_KINDS, type ElementKind, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { valueBasisProblem, type ValueBasis } from "@permitzip/bim-kernel/basis";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import type { PolicyContext, PolicyDependency } from "@permitzip/bim-kernel/policy";
import type { Aabb, PairMeasure } from "../geometry/convex";
import { isKnownRulePack, type ConstructabilityCategory, type Finding, type LintConfig, type LinkedGap, type LinkedModelIndex, type LinkedRef, type RulePack, type Ruleset, type Severity, type StageSeverityFloors } from "../types";
import type { BodyRecord, IndexState, Surface } from "../index-state";
import type { Steps } from "../turns";
import type { VerificationCoverageContext, VerificationCoverageItem } from "../coverage";

/**
 * Rules are data plus a small pure function. A new rule is one file (or a
 * few lines in its pack), one line in RULES, and a golden test that fires
 * and one near miss that doesn't. Rules never edit the model and never
 * rank: they report what a deterministic test found. A rule that catches an
 * error says so with `emitNotChecked`: finding nothing reads as a pass.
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

/** What `RuleDef.readersOf` may look elements up in: the index of the model being checked. */
export type ReaderIndex = Pick<IndexState, "wallsAttachedTo" | "elementsMeeting" | "floorBoxes" | "model">;

export interface RuleContext {
  readonly model: ModelState;
  readonly config: LintConfig;
  /** A scoped caller can flag dependencies it could not load for a subject (optionally per end). */
  readonly readIssue?: (element: BimElement, end?: string) => string | undefined;
  /** An absent record can be outside a partial read rather than deleted. */
  readonly mayBeUnread?: (id: string) => boolean;
  /** On a partial script read, whether every element of `kind` is loaded in scope. */
  readonly holdsAllKinds?: (kind: string) => boolean;
  /** True when the run is over an incomplete/partial model slice. */
  readonly partial?: boolean;
  /** Elements whose solid bodies could not be read when indexing this model. */
  readonly unreadBodies?: ReadonlyMap<string, unknown>;
  /** Linked inputs in scope for this run. Empty when include_linked is false. */
  readonly linked: readonly LinkedModelIndex[];
  /** Set when `linked` is known not to be all there is, so a rule that finds nothing there can say so. */
  readonly linkedGap: LinkedGap;
  /** Names of the linked models not read, or read in part. Can be empty with `linkedGap` "not_read": the host didn't say which. */
  readonly linkedUnread: readonly string[];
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
  /**
   * Optional read-only firm/project policy snapshot (lookup tables, design
   * limits, lifecycle stage). Absent when the host did not attach a library;
   * policy-dependent rules must treat absence as unavailable rather than
   * silently passing.
   */
  readonly policy?: PolicyContext;
  /**
   * This rule's parameters as they apply now: each declared default
   * (`RuleDef.params`), then the firm's, the project's and the session's
   * values over it. A stored value of the wrong type or out of range is
   * left out, so the default applies. Empty for a rule that declares none
   * and has none set.
   */
  readonly params: Readonly<Record<string, RuleParamValue>>;
  body(id: string): BodyRecord | undefined;
  /** Bodies whose boxes meet `box`. Body and surface reads respect include_linked. */
  bodiesNear(box: Aabb): BodyRecord[];
  /** Native components whose conservative plan bounds meet this rectangle, regardless of height. */
  componentsNear(min: Vec2, max: Vec2): Component[];
  /** Like bodiesNear, without linked bodies that are never clash obstacles (spaces, openings, furniture). */
  obstaclesNear(box: Aabb): BodyRecord[];
  /** Surfaces (slabs, roofs, spaces, rooms) whose plan footprint contains the point. */
  surfacesAt(x: number, y: number): Surface[];
  /** Surfaces whose box meets `box`. */
  surfacesNear(box: Aabb): Surface[];
  /** Run elements (segments, fittings) of a system, and the parts they connect. */
  systemMembers(systemId: string): readonly string[];
  /**
   * True when this run calls that system rule on that system: the rule is on and asked for, and the system is in
   * scope. A rule that leaves a finding to another rule asks first, so neither stays silent when only one runs.
   */
  runsOnSystem(ruleId: string, systemId: string): boolean;
  /** Clash measurements already made for this pair (to this far distance), kept until either element changes. */
  measured(a: string, b: string, far: number): PairMeasure | undefined;
  remember(a: string, b: string, far: number, m: PairMeasure): void;
  /** Our ceiling components (hosts for ceiling terminals). */
  nativeCeilings(): readonly string[];
  /** True when a rule in this check speaks for `el` meeting `obstacle` (`RuleDef.settles`), so the general clash rules leave the pair to it. */
  settled(obstacle: BimElement, el: BimElement, measure: PairMeasure): boolean;
  /** True when two of our elements are joined by a link, or both join the same fitting or segment (they meet by design). */
  joined(a: string, b: string): boolean;
  /**
   * False when two of our elements never stand at the same time by their phases (one is
   * demolished before the other is built): they can't clash. True for linked or unknown ids.
   */
  coexists(a: string, b: string): boolean;
  levelNameOf(el: BimElement): string;
  /** Floor elevation of one of our levels by name (exact or normalised), or null. */
  elevationOfLevel(name: string): number | null;
  name(id: string): string;
  /**
   * A value worked out once per check run and shared by every call of every rule in that run.
   * A rule that runs per system (or per element) but needs a read of the whole model asks for it
   * here, so the read is made once however many systems the run visits. `key` names the value;
   * start it with the rule's or the add-on's own name. Nothing is kept between runs.
   */
  once<T>(key: string, compute: () => T): T;
  /**
   * `group`: every element of a finding whose `elementIds` lists only the first few (`firstOf` makes both). The id
   * covers them all, so accepting a group accepts nothing that joins it later.
   */
  emit(f: Omit<Finding, "id" | "previousGroupId" | "elementIds"> & { readonly elementIds: readonly string[]; readonly group?: FindingGroup; readonly linked?: readonly LinkedRef[] }): void;
}

export interface AvailabilityContext {
  /** A script slice can omit records even inside the area being checked. */
  readonly partial?: boolean;
  /** A before/after comparison with explicit pair subjects, rather than a catalog or full scan. */
  readonly scopedEdit?: boolean;
  readonly model: ModelState;
  /** Effective lint configuration (firm, project and session overrides merged). */
  readonly config?: LintConfig;
  /** Linked inputs in scope for this run. Empty when include_linked is false. */
  readonly linked: readonly LinkedModelIndex[];
  readonly hasNativeCeilings: boolean;
}

/** Built-in kernel element kind or add-on-owned kind (`pack.kind`). */
export type LintElementKind = ElementKind | (typeof ADDON_HOSTED_ELEMENT_KINDS)[number] | `${string}.${string}`;

export interface RuleDef {
  readonly id: string;
  readonly version: number;
  readonly pack: RulePack;
  /**
   * Include this add-on rule in coordination checks and their named category
   * (`checks.clashReport({ types: ["junctions"] })`, `["structure"]`).
   */
  readonly coordinationGroup?: "junctions" | "structure" | "door_clearance";
  /**
   * The rule finds a detail that often turns into an RFI: the `constructability`
   * rule set runs it (and only rules that name a category), and
   * `checks.constructability` counts its findings under this category. Name it
   * only for a rule with few false findings.
   */
  readonly constructability?: ConstructabilityCategory;
  /** The rule reports solids that overlap, so a check for hard clashes (`types: ["hard"]`) runs it too. */
  readonly hardClash?: boolean;
  /**
   * True when this rule speaks for `el` meeting `obstacle` (an element of its
   * `kinds`): it reports the pair itself, or has read it and found nothing
   * wrong, as with a pipe in a hole the code allows. The general clash rules
   * then leave that pair alone, so it isn't reported twice. Asked only while
   * the rule runs: turned off, or left out of the check, its pairs go back to
   * the general rules. Answer false for a pair it can't read.
   */
  settles?(ctx: RuleContext, obstacle: BimElement, el: BimElement, measure: PairMeasure): boolean;
  /**
   * The rule whose softer claims these are. They have an id of their own, so accepting one never hides the harder claim
   * about the same elements. It runs whenever that rule does, or is named in `onlyRules`: a check for the harder claim
   * never reads as clear because only a softer one was found.
   */
  readonly softens?: string;
  /** A cheap element rule to run on touched parts during script preview, even without a requested clash report. */
  readonly previewOnPlacement?: boolean;
  readonly severity: Severity;
  /** Plain words: what it flags. */
  readonly title: string;
  readonly scope: RuleScope;
  readonly kinds?: readonly LintElementKind[];
  /** Narrow a document kind before dispatch, so coverage counts only documents this rule can check. */
  documentTarget?(model: ModelState, element: BimElement): boolean;
  /**
   * Other kinds the rule reads (a column rule that reads the footing under
   * it). When an edit changes one, the rule re-runs on every element it
   * lints, not only those near the edit, so a deleted footing re-flags its
   * column. Element-scope rules only.
   */
  readonly reads?: readonly LintElementKind[];
  /**
   * Policy topics this rule reads (`RuleContext.policy`), so hosts know which
   * rules to recheck when firm/project policy changes.
   */
  readonly policyDeps?: PolicyDependency;
  /** The records this subject uses, including missing named targets. Used to load scoped previews and match indirect edits without changing a finding's identity. */
  dependencyIds?(model: ModelState, subject: BimElement): readonly string[];
  /** Check the inputs of a named rule before finding its subjects. A missing system may itself be an incomplete read. */
  partialModelReadIssue?(model: ModelState, scope: PackReadScope): string | null;
  /** Check a partial script slice against a subject's named dependencies, when bringing every record of a kind is unnecessary. */
  partialReadIssue?(model: ModelState, subject: BimElement, scope: PackReadScope): string | null;
  /** Specific owners to recheck. Use the other side of an edit to identify added or deleted targets. */
  readersOf?(index: ReaderIndex, changedIds: readonly string[], otherElements?: ModelState["elements"]): Iterable<BimElement>;
  /**
   * Restrict the rule to pair subjects (see RuleContext.pairsFrom), except
   * for edits whose declared dependencies reach the whole edit scope.
   */
  readonly pairsOnly?: boolean;
  /** Obstacles whose edits must also recheck nearby pair subjects, even when
   * the obstacle runs pair rules itself. Supply the maximum search distance
   * beyond the normal clash tolerance, in millimetres. */
  readonly pairObstacles?: {
    readonly kinds: readonly LintElementKind[];
    readonly paddingMm?: number;
    /** Recheck this rule across the existing edit scope when any of these
     * kinds change. Use for associations that need no physical contact. */
    readonly fullScopeOn?: readonly LintElementKind[];
  };
  /**
   * Strictly off by default in every ruleset (`default`, `coordination`, `documents`,
   * `issue`, `constructability`) unless explicitly enabled via `rule_overrides[id].enabled = true`
   * (or requested by name in `onlyRules` from a script).
   */
  readonly offByDefault?: boolean;
  /**
   * Where the rule runs among the others, lower first (built-in groups are
   * 100–1200 in steps of 100). A rule without one runs after every ranked
   * rule, in the order it was contributed.
   */
  readonly rank?: number;
  /**
   * What a firm or a project can set on this rule, by name: each parameter's
   * type, default and what it does. Read in `run` from `ctx.params`. Listed
   * wherever rules are listed (the rules panel, `checks.rules`, the published
   * rule reference), so say the unit in `unit` and the meaning in plain words.
   */
  readonly params?: Readonly<Record<string, RuleParamDef>>;
  /**
   * Where the limits this rule checks against are set, when they are not its
   * own parameters: a script read or a settings record, in words a person can
   * follow ("plumbing.getCodeRules(ctx).venting"). Listed with the rule.
   */
  readonly limits?: string;
  /**
   * Elements of its kinds the rule can't judge, because the model doesn't say enough about them. They are counted
   * beside the findings (`ruleNotChecked`), so finding nothing on them isn't read as a pass.
   */
  readonly notChecked?: {
    skips(model: ModelState, el: BimElement): boolean;
    /** Plain words: how many it skipped, why, and what to set. */
    words(count: number): string;
  };
  /**
   * Elements the rule reads no solid for, whatever the model says about them, so it can't find anything against them.
   * Listed by a clash report (`ruleNoSolid`), apart from `notChecked`: nobody can clear these by filling in a value,
   * so they leave the rule's availability alone, and a finding ledger that reads it. A checkpoint names only the ones
   * a change runs through.
   */
  readonly noSolid?: {
    /** The kinds to look through. They need not be kinds the rule runs on. */
    readonly kinds: readonly LintElementKind[];
    /** What to call an element that has no solid ("stair"), or null for one that has a solid or isn't meant to have one. */
    noun(model: ModelState, el: BimElement): string | null;
  };
  /** Null when it can run on this model; else why it can't yet (shown as "not available"). */
  available?(ctx: AvailabilityContext): string | null;
  /** The slow reads `run` makes, in small steps that keep their answers for it. A run in turns pauses between them. */
  prepare?(ctx: RuleContext, el: BimElement): Steps<unknown>;
  /**
   * Enumerate expected per-target/per-end verification coverage rows for one
   * subject element before any finding or severity filtering.
   */
  coverage?(ctx: VerificationCoverageContext, el: BimElement): readonly VerificationCoverageItem[];
  run(ctx: RuleContext, el: BimElement): void;
  /** Runs once in a check of the whole model, for what no element of ours can speak for (a linked model's own elements). An edit's check skips it. */
  runOnModel?(ctx: RuleContext): void;
  /** Runs in every check, for each element whose body couldn't be read and so is in no pair. */
  onUnreadBody?(ctx: RuleContext, el: BimElement, err: unknown): void;
}

/** A rule that inherits metadata from its subject's named type only needs
 * that record. Untyped instances need none. Keep missing reads distinct
 * from a missing type in a complete catalogue. */
export function elementTypeReadIssue(rule: string, kind: LintElementKind): NonNullable<RuleDef["partialReadIssue"]> {
  return (model, subject, scope) => {
    if (subject.kind === kind && "typeId" in subject && typeof subject.typeId === "string"
      && subject.typeId && !model.elements[subject.typeId] && !scope.holdsAll("element_type")) {
      return `To run ${rule}, include ${kind} type "${subject.typeId}" in reads.ids or add element_type to reads.kinds.`;
    }
    return null;
  };
}

/** What a rule skipped because the model doesn't say enough. */
export interface RuleNotChecked {
  readonly rule: string;
  readonly count: number;
  readonly message: string;
  /** Up to 20 of them. */
  readonly elementIds: readonly string[];
}

/** What `rule` can't judge on this model (of the elements `within` accepts), or null when it skips nothing. */
export function ruleNotChecked(rule: RuleDef, model: ModelState, within: (el: BimElement) => boolean = () => true): RuleNotChecked | null {
  const { notChecked } = rule;
  if (!notChecked) return null;
  const ids: string[] = [];
  for (const el of recordsOfKinds(model.elements, rule.kinds ?? [])) if (within(el) && notChecked.skips(model, el)) ids.push(el.id);
  return ids.length === 0 ? null : { rule: rule.id, count: ids.length, message: notChecked.words(ids.length), elementIds: ids.slice(0, 20) };
}

/** The elements `rule` has no solid for (of those `within` accepts), counted by what they are, or null when there are none. */
export function ruleNoSolid(rule: RuleDef, model: ModelState, within: (el: BimElement) => boolean = () => true): RuleNotChecked | null {
  const { noSolid } = rule;
  if (!noSolid) return null;
  const byNoun = new Map<string, string[]>();
  for (const kind of noSolid.kinds) {
    for (const el of recordsOfKinds(model.elements, [kind])) {
      // The kind can include thousands of unrelated components. Only query the
      // subject grid for actual obstacles without a solid.
      const noun = noSolid.noun(model, el);
      if (noun === null || !within(el)) continue;
      const ids = byNoun.get(noun);
      if (ids) ids.push(el.id);
      else byNoun.set(noun, [el.id]);
    }
  }
  const ids = [...byNoun.values()].flat();
  if (ids.length === 0) return null;
  const counts = [...byNoun].map(([noun, of]) => `${of.length} ${noun}${of.length === 1 ? "" : "s"}`).join(", ");
  return {
    rule: rule.id, count: ids.length, elementIds: ids.slice(0, 20),
    message: `not checked: ${counts}. ${ids.length === 1 ? "It has" : "They have"} no clash solid, so nothing that runs through ${ids.length === 1 ? "it" : "them"} is found. Look at ${ids.length === 1 ? "it" : "them"} in 3D or a section.`,
  };
}

/** Which packs each ruleset runs. `constructability` runs no whole pack: only the rules that name a category (`RuleDef.constructability`). */
export const RULESET_PACKS: Readonly<Record<Ruleset, readonly RulePack[]>> = {
  default: ["coordination", "placement", "clearance", "systems", "documents", "electrical"],
  coordination: ["coordination", "placement", "clearance"],
  documents: ["documents"],
  issue: ["coordination", "placement", "clearance", "systems", "documents", "electrical", "process"],
  constructability: [],
};

/** Rulesets that also run every add-on pack's rules (a pack's `pack` is its namespace, never a built-in pack). */
const RULESETS_WITH_PACK_RULES: ReadonlySet<Ruleset> = new Set<Ruleset>(["default", "issue"]);

/** How a ruleset picks its rules: by pack, or (`constructability`) by the category a rule names. */
interface RulesetMembership {
  readonly packs: ReadonlySet<string>;
  readonly withPackRules: boolean;
  readonly byCategory: boolean;
}

function membershipOf(ruleset: Ruleset): RulesetMembership {
  return { packs: new Set<string>(RULESET_PACKS[ruleset]), withPackRules: RULESETS_WITH_PACK_RULES.has(ruleset), byCategory: ruleset === "constructability" };
}

export function ruleInRuleset(rule: RuleDef, ruleset: Ruleset): boolean {
  return !rule.offByDefault && includedInRuleset(rule, membershipOf(ruleset));
}

function includedInRuleset(rule: RuleDef, { packs, withPackRules, byCategory }: RulesetMembership): boolean {
  if (byCategory) return rule.constructability !== undefined;
  return packs.has(rule.pack) || (withPackRules && !isKnownRulePack(rule.pack)) ||
    (rule.coordinationGroup !== undefined && packs.has("coordination"));
}

/** Scalar or string-list parameter value passed as a rule override from project or firm settings. */
export type RuleParamValue = number | string | boolean | readonly string[];

export type RuleParamType = "number" | "string" | "boolean" | "string_list";

/** One parameter a rule declares: plain data, so it can be listed, published and checked without running the rule. */
export interface RuleParamDef {
  readonly type: RuleParamType;
  /** The value the rule uses when nobody has set one. */
  readonly default: RuleParamValue;
  /** Plain words: what the value changes. */
  readonly description: string;
  /** The unit a number is in ("in", "ft", "%", "ratio"). */
  readonly unit?: string;
  /** Smallest and largest number accepted. */
  readonly min?: number;
  readonly max?: number;
  /** The only words accepted (a `string`, or each item of a `string_list`). */
  readonly options?: readonly string[];
}

/** Per-rule override supplied by project or firm settings (enable/disable, severity, stage floors, availability requirement, or parameter thresholds). */
export interface RuleOverride {
  readonly enabled?: boolean;
  readonly severity?: Severity;
  readonly stages?: StageSeverityFloors;
  readonly requireAvailable?: boolean;
  readonly params?: Readonly<Record<string, RuleParamValue>>;
  /** Per-parameter value basis (shared `ValueBasis` schema, #2315). */
  readonly paramBasis?: Readonly<Record<string, ValueBasis>>;
  /** Why the rule departs from how it ships. */
  readonly note?: string;
}

/** Map of rule id → override from project or firm settings. */
export type RuleOverrideMap = Readonly<Record<string, RuleOverride>>;

/** Extended configuration view that optionally carries per-rule overrides and an active check stage alongside standard LintConfig fields. */
export interface ExtensibleRuleConfig extends Pick<LintConfig, "ruleset" | "disabled_rules" | "stage"> {
  readonly rule_overrides?: RuleOverrideMap;
}

/** Where a rule's setting comes from: the model's firm record, its project record, or this session's own settings. */
export type RuleSettingSource = "firm" | "project" | "session";

/** One declared parameter with the value in force. */
export interface RuleParamEntry extends RuleParamDef {
  readonly name: string;
  readonly value: RuleParamValue;
  /** True when a setting replaced the default. */
  readonly overridden: boolean;
  /** Recorded `ValueBasis` for this parameter when supplied in firm, project, or session settings. */
  readonly basis?: ValueBasis;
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
  /** Effective per-stage severity floors (`author`, `review`, `issue`) when configured. */
  readonly stages?: StageSeverityFloors;
  /** True when the rule must be available to run (failing with an error finding when unavailable). */
  readonly requireAvailable?: boolean;
  readonly inRuleset: boolean;
  readonly enabled: boolean;
  readonly hasOverride: boolean;
  /** Parameter values in force: declared defaults with any settings over them. */
  readonly params: Readonly<Record<string, RuleParamValue>>;
  /** The parameters the rule declares, each with its default and the value in force. */
  readonly parameters: readonly RuleParamEntry[];
  /** Where the limits it checks against are set, when they are not its parameters (`RuleDef.limits`). */
  readonly limits?: string;
  /** The layers that set something on this rule, lowest first. Present when the caller says where settings came from (`inspectLintRules` with layers). */
  readonly setBy?: readonly RuleSettingSource[];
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
      let paramBasis: Record<string, ValueBasis> | undefined;
      if (prev.paramBasis || next.paramBasis) {
        paramBasis = { ...(prev.paramBasis ?? {}) };
        // Honesty invariant: a higher layer overriding a parameter's value without supplying
        // a new basis must not silently inherit the lower layer's provenance.
        for (const name of Object.keys(next.params ?? {})) {
          if (!next.paramBasis || !Object.hasOwn(next.paramBasis, name)) delete paramBasis[name];
        }
        for (const [name, basis] of Object.entries(next.paramBasis ?? {})) {
          paramBasis[name] = basis;
        }
        if (Object.keys(paramBasis).length === 0) paramBasis = undefined;
      }
      const stages = prev.stages || next.stages ? { ...(prev.stages ?? {}), ...(next.stages ?? {}) } : undefined;
      const { paramBasis: _prevBasis, ...prevRest } = prev;
      const { paramBasis: _nextBasis, ...nextRest } = next;
      merged[ruleId] = {
        ...prevRest,
        ...nextRest,
        ...(stages ? { stages } : {}),
        ...(params ? { params } : {}),
        ...(paramBasis ? { paramBasis } : {}),
      };
    }
  }
  return merged;
}

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((v) => typeof v === "string");

/** Why `value` can't be this parameter's value, in words; null when it can. */
export function ruleParamProblem(name: string, def: RuleParamDef, value: unknown): string | null {
  const unit = def.unit ? ` ${def.unit}` : "";
  if (def.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${name} is a number${def.unit ? ` in ${def.unit}` : ""}`;
    if (def.min !== undefined && value < def.min) return `${name} can't be less than ${def.min}${unit}; ${value} was given`;
    if (def.max !== undefined && value > def.max) return `${name} can't be more than ${def.max}${unit}; ${value} was given`;
    return null;
  }
  if (def.type === "boolean") return typeof value === "boolean" ? null : `${name} is true or false`;
  if (def.type === "string") {
    if (typeof value !== "string") return `${name} is text`;
    return def.options && !def.options.includes(value) ? `${name} is one of ${def.options.join(", ")}; "${value}" was given` : null;
  }
  if (!isStringList(value)) return `${name} is a list of words`;
  const unknown = def.options ? value.find((v) => !def.options?.includes(v)) : undefined;
  return unknown !== undefined ? `${name} takes ${def.options?.join(", ")}; "${unknown}" was given` : null;
}

/**
 * Why these settings can't be saved for `rule`, in words (a strict writer's
 * check; readers skip a bad value instead). A rule that declares no
 * parameters takes none.
 */
export function ruleOverrideProblems(rule: Pick<RuleDef, "id" | "params">, override: RuleOverride): string[] {
  const out: string[] = [];
  const declared = rule.params ?? {};
  for (const [name, value] of Object.entries(override.params ?? {})) {
    const def = declared[name];
    if (!def) {
      const names = Object.keys(declared);
      out.push(`${rule.id} has no parameter "${name}"${names.length > 0 ? ` (it takes ${names.join(", ")})` : " (it takes none)"}`);
      continue;
    }
    const problem = ruleParamProblem(name, def, value);
    if (problem) out.push(`${rule.id}: ${problem}`);
  }
  for (const [name, basis] of Object.entries(override.paramBasis ?? {})) {
    if (!declared[name]) {
      const names = Object.keys(declared);
      out.push(`${rule.id} has no parameter "${name}" for paramBasis${names.length > 0 ? ` (it takes ${names.join(", ")})` : " (it takes none)"}`);
      continue;
    }
    const problem = valueBasisProblem(basis);
    if (problem) out.push(`${rule.id} paramBasis.${name}: ${problem}`);
  }
  return out;
}

/** A rule's declared defaults by parameter name. */
export function ruleParamDefaults(rule: Pick<RuleDef, "params">): Readonly<Record<string, RuleParamValue>> {
  const out: Record<string, RuleParamValue> = {};
  for (const [name, def] of Object.entries(rule.params ?? {})) out[name] = def.default;
  return out;
}

/**
 * A rule's parameter values in force: declared defaults, then the settings
 * over them. A setting for a declared parameter that is the wrong type or
 * out of range is skipped (the default applies); a setting for a name the
 * rule doesn't declare is passed through as given, as rules without a
 * declaration have always read them.
 */
export function effectiveRuleParams(rule: Pick<RuleDef, "params">, set?: Readonly<Record<string, RuleParamValue>>): Readonly<Record<string, RuleParamValue>> {
  const out: Record<string, RuleParamValue> = { ...ruleParamDefaults(rule) };
  if (!set) return out;
  const declared = rule.params ?? {};
  for (const [name, value] of Object.entries(set)) {
    const def = declared[name];
    if (def && ruleParamProblem(name, def, value) !== null) continue;
    out[name] = value;
  }
  return out;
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

const sameValue = (a: RuleParamValue, b: RuleParamValue): boolean =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));

/** Resolve one rule's effective state (enabled, severity, source, params) under `config`. */
export function resolveRuleConfig(
  rule: RuleDef,
  config: ExtensibleRuleConfig,
  builtinIds?: ReadonlySet<string>,
  setBy?: readonly RuleSettingSource[],
): RuleConfigEntry {
  const off = new Set(config.disabled_rules);
  const inRuleset = !rule.offByDefault && includedInRuleset(rule, membershipOf(config.ruleset));
  const override = config.rule_overrides?.[rule.id];
  const enabled =
    override?.enabled !== undefined ? override.enabled : !rule.offByDefault && inRuleset && !off.has(rule.id);
  const stageFloor = config.stage ? override?.stages?.[config.stage] : undefined;
  const severity = raiseSeverity(override?.severity ?? rule.severity, stageFloor);
  const params = effectiveRuleParams(rule, override?.params);
  const parameters = Object.entries(rule.params ?? {}).map(([name, def]): RuleParamEntry => {
    const value = params[name] ?? def.default;
    const basis = override?.paramBasis?.[name];
    return { name, ...def, value, overridden: !sameValue(value, def.default), ...(basis ? { basis } : {}) };
  });
  const hasStages = override?.stages !== undefined && Object.keys(override.stages).length > 0;
  const hasOverride =
    override !== undefined &&
    (override.enabled !== undefined ||
      override.severity !== undefined ||
      hasStages ||
      override.requireAvailable !== undefined ||
      (override.params !== undefined && Object.keys(override.params).length > 0) ||
      (override.paramBasis !== undefined && Object.keys(override.paramBasis).length > 0));
  return {
    id: rule.id,
    version: rule.version,
    pack: rule.pack,
    source: ruleSourceOf(rule, builtinIds),
    scope: rule.scope,
    title: rule.title,
    defaultSeverity: rule.severity,
    severity,
    ...(hasStages ? { stages: override.stages } : {}),
    ...(override?.requireAvailable !== undefined ? { requireAvailable: override.requireAvailable } : {}),
    inRuleset,
    enabled,
    hasOverride,
    params,
    parameters,
    ...(rule.limits ? { limits: rule.limits } : {}),
    ...(setBy && setBy.length > 0 ? { setBy } : {}),
  };
}

/** Inspect every rule in `rules` with its resolved configuration, source, severity, and active overrides. */
export function inspectLintRules(
  rules: readonly RuleDef[],
  config: ExtensibleRuleConfig,
  builtinIds?: ReadonlySet<string>,
  setBy?: Readonly<Record<string, readonly RuleSettingSource[]>>,
): RuleConfigEntry[] {
  return rules.map((r) => resolveRuleConfig(r, config, builtinIds, setBy?.[r.id]));
}

export function rulesFor(rules: readonly RuleDef[], config: ExtensibleRuleConfig, onlyRules?: ReadonlySet<string>): RuleDef[] {
  const membership = membershipOf(config.ruleset);
  const off = new Set(config.disabled_rules);
  const overrides = config.rule_overrides;
  const out: RuleDef[] = [];
  for (const r of rules) {
    const override = overrides?.[r.id];
    const inRuleset = includedInRuleset(r, membership);
    const optedIn = !r.offByDefault || Boolean(onlyRules?.has(r.id));
    const enabled = override?.enabled !== undefined ? override.enabled : optedIn && inRuleset && !off.has(r.id);
    if (!enabled) continue;
    // A rule can escalate a finding above its declared severity. An explicit setting covers those findings;
    // a stage floor only raises severity (never lowers a natural or configured severity).
    const severityOverride = override?.severity;
    const stageFloor = config.stage ? override?.stages?.[config.stage] : undefined;
    const adjustsSeverity = severityOverride !== undefined || stageFloor !== undefined;
    const withParams = r.params !== undefined || override?.params !== undefined;
    if (!adjustsSeverity && !withParams) {
      out.push(r);
      continue;
    }
    const effectiveRuleSeverity = raiseSeverity(severityOverride ?? r.severity, stageFloor);
    const params = withParams ? Object.freeze(effectiveRuleParams(r, override?.params)) : undefined;
    // One derived context per run: the engine builds a context once per run and calls the rule on every element with it.
    const derived = new WeakMap<RuleContext, RuleContext>();
    const contextFor = (ctx: RuleContext): RuleContext => {
      let own = derived.get(ctx);
      if (!own) {
        own = {
          ...ctx,
          ...(params ? { params } : {}),
          ...(adjustsSeverity
            ? {
                emit: (f) => {
                  const nextSeverity = raiseSeverity(severityOverride ?? f.severity, stageFloor);
                  ctx.emit({ ...f, severity: nextSeverity, ...(nextSeverity !== f.severity ? { severityFrom: f.severity } : {}) });
                },
              }
            : {}),
        };
        derived.set(ctx, own);
      }
      return own;
    };
    out.push({
      ...r,
      ...(adjustsSeverity ? { severity: effectiveRuleSeverity } : {}),
      run: (ctx, el) => r.run(contextFor(ctx), el),
      ...(r.settles ? { settles: (ctx, obstacle, el, measure) => r.settles?.(contextFor(ctx), obstacle, el, measure) ?? false } : {}),
      ...(r.runOnModel ? { runOnModel: (ctx: RuleContext) => r.runOnModel?.(contextFor(ctx)) } : {}),
      ...(r.onUnreadBody ? { onUnreadBody: (ctx: RuleContext, el: BimElement, err: unknown) => r.onUnreadBody?.(contextFor(ctx), el, err) } : {}),
    });
  }
  return out;
}

const SEVERITY_ORDER: Readonly<Record<Severity, number>> = { error: 2, warning: 1, info: 0 };

/** Raise `base` to at least `floor` (`info` → `warning` → `error`); never lowers `base`. */
export function raiseSeverity(base: Severity, floor: Severity | undefined): Severity {
  if (!floor) return base;
  return SEVERITY_ORDER[floor] > SEVERITY_ORDER[base] ? floor : base;
}

/** True when `to` is less serious than `from`. */
export function severityLowered(from: Severity, to: Severity | undefined): boolean {
  return to !== undefined && SEVERITY_ORDER[to] < SEVERITY_ORDER[from];
}

/**
 * True when a rule's title cites a code clause: a code's letters followed by a
 * section number ("IPC 903.5", "IPC Table 909.1", "NEC 210.8", "NFPA 13"), or "§".
 * Turning such a rule off or making it less serious is a departure from that
 * code, so a stored setting that does it has to say why.
 */
export function citesCodeClause(title: string): boolean {
  return /\b[A-Z]{2,}[A-Z0-9-]*\s+(?:\d{4}\s+)?(?:Table\s+)?\d+(?:\.\d+)*\b|§\s*\d/.test(title);
}

/** Every element of a group too long to list: `lead`, what the finding is about (a sheet, a valve), and the rest. */
export interface FindingGroup {
  readonly lead: readonly string[];
  readonly ids: readonly string[];
}

/** A grouped finding's elements: any `lead`, then the first `max` of `ids` to show, and all of them for its id when that leaves some out. */
export function firstOf(ids: readonly string[], max: number, lead: readonly string[] = []): { readonly elementIds: readonly string[]; readonly group?: FindingGroup } {
  if (ids.length <= max) return { elementIds: [...lead, ...ids] };
  return { elementIds: [...lead, ...ids.slice(0, max)], group: { lead, ids } };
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

/** The longest id a group too long to list gets: what the accept and retract tools take. */
const MAX_GROUP_ID = 200;
/** How such an id ends: how many elements, and 64 hex digits of the SHA-384 of them all. */
const GROUP_TAIL = /#group:\d+:[0-9a-f]{64}$/;

/**
 * The id of a finding on a group too long to list: `<rule>:<a>|<b>|#group:<count>:<digest>`. The digest is of the
 * members as JSON, so ids that hold a `|` can't read as other ids. An element id may be any text, so what keeps this
 * apart from every `findingId` is its length: always over `MAX_ID`. The ids in front are whole ones, `lead` first, so a
 * lookup can check the finding from its sheet or valve instead of reading the whole model. A lead too long to go in
 * leaves an empty first place (`<rule>:|<a>|…`): what follows is only some of the group, and the finding's own
 * `elementIds` say what it is about.
 */
export function groupFindingKeys(rule: string, group: FindingGroup, linked: readonly LinkedRef[] = [], subject?: string): Pick<Finding, "id" | "previousGroupId"> {
  const ids = [...new Set([...group.lead, ...group.ids])].sort();
  const members = JSON.stringify([ids, linked.map((l) => l.globalId).sort(), (subject ?? "").trim()]);
  const tail = `#group:${ids.length}:${sha384Digest(new TextEncoder().encode(members)).slice("sha384:".length).slice(0, 64)}`;
  const finish = (prefix: string) => prefix.padEnd(MAX_ID + 1 - tail.length, "|") + tail;
  let head = `${rule}:`;
  let previousGroupId: string | undefined;
  const fits = (id: string) => !id.includes("|") && head.length + id.length + 1 + tail.length <= MAX_GROUP_ID;
  for (const id of new Set(group.lead)) {
    if (fits(id)) head += `${id}|`;
    else {
      // Replay the previous encoder with the full membership and the same digest.
      // Neither the visible prefix nor the member count alone identifies a decision.
      head = `${rule}:`;
      for (const part of new Set([...group.lead, ...ids])) if (fits(part)) head += `${part}|`;
      previousGroupId = finish(head);
      head = `${rule}:|`;
      break;
    }
  }
  for (const id of ids) if (!group.lead.includes(id) && fits(id)) head += `${id}|`;
  return { id: finish(head), ...(previousGroupId ? { previousGroupId } : {}) };
}

export function groupFindingId(rule: string, group: FindingGroup, linked: readonly LinkedRef[] = [], subject?: string): string {
  return groupFindingKeys(rule, group, linked, subject).id;
}

export function findingAccepted(f: Finding, accepted: ReadonlySet<string> | undefined): boolean {
  return !!accepted && (accepted.has(f.id) || (f.previousGroupId !== undefined && accepted.has(f.previousGroupId)));
}

/**
 * Our element ids a finding id names (`rule:a|b|linked:G|subject:S`, see `findingId`), or the first few of a group too
 * long to list. A shortened id (`…#hash`) loses its tail, so its last, cut part is dropped.
 */
export function findingIdElementIds(id: string): string[] {
  const colon = id.indexOf(":");
  if (colon <= 0) return [];
  const group = id.length > MAX_ID && GROUP_TAIL.test(id);
  const shortened = !group && /#[0-9a-f]{1,8}$/.test(id);
  const parts = (group || shortened ? id.slice(colon + 1, id.lastIndexOf("#")) : id.slice(colon + 1)).split("|");
  if (shortened) parts.pop();
  return parts.filter((p) => p.length > 0 && !p.startsWith("linked:") && !p.startsWith("subject:"));
}

/**
 * Compare clashes without changing the public finding id used by saved references.
 * A GlobalId can occur in multiple files. Sort model/GlobalId pairs together so a
 * different link order is harmless but a swap between the files remains visible.
 */
export function clashComparisonKey(f: Pick<Finding, "id" | "ruleVersion" | "linked">): string {
  if (!f.linked?.length) return f.id;
  const sources = f.linked.map(({ modelId, globalId }) => [modelId, globalId] as const);
  if (sources.length > 1) sources.sort(([a, b], [c, d]) => a < c ? -1 : a > c ? 1 : b < d ? -1 : b > d ? 1 : 0);
  return JSON.stringify([f.id, f.ruleVersion ?? "1", sources]);
}
