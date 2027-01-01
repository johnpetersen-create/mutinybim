import { bodyJoint, coexist } from "./body-pairs";
import { documentIndex, elementCount, elementValues, evaluateDiagram, lengthText, levelElevationOf, loadPointPosition, recordsOfKinds, studSpaceChanges, timedSteps, timedWork, unitSystemOf, wallsOfMaterials, type BimElement, type ModelState, partGeometryEpoch } from "@permitzip/bim-kernel";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { modelPolicyFor, policyForModel, type PolicyContext } from "@permitzip/bim-kernel/policy";
import { scheduleRowsOf, scheduleV1ToV2 } from "@permitzip/bim-kernel/schedules";
import { REACH_ZONE_RULES } from "./clearance-reach";
import { aabbOverlap, growAabb, p3, unionAabb, type Aabb } from "./geometry/convex";
import { IndexState, pointInPolygon, surfaceHoldsUp, type BodyRecord, type Surface } from "./index-state";
import { clashComparisonKey, effectiveRuleParams, findingAccepted, findingId, groupFindingKeys, ruleInRuleset, ruleNotChecked, rulesFor, type RuleContext, type RuleDef, type RuleNotChecked } from "./rules/registry";
import { summarizeVerificationCoverage, type LintCoverageOptions, type VerificationCoverageItem, type VerificationCoverageReport } from "./coverage";
import { effectiveLintConfig, ruleSettingSources, severitySetBy } from "./settings";
import { activeLintRules } from "./rules";
import { elementName, elementShape, openingVoidBox } from "./shapes";
import { finish, inPacksOf, packsOf, type Steps } from "./turns";
import { lintStageProblem, type Finding, type LintConfig, type LintStage, type LinkedGap, type LinkedModelIndex, type LinkedRef } from "./types";

/** The `subject` of an error finding emitted when a rule with `requireAvailable: true` cannot run on the model. */
export const RULE_UNAVAILABLE_SUBJECT = "rule_unavailable";

const NO_PARAMS: RuleContext["params"] = Object.freeze({});

/**
 * The lint engine: a derived read over one model revision. It never edits
 * and never blocks a save. Like the aggregation engine it is told what an
 * edit changed (`advance(model, changedIds)`) and updates only those
 * elements' bodies; findings are computed on demand for a region, so a
 * 250k-element model with thousands of old clashes costs only the region
 * the edit touched.
 */

const MM_PER_FT = 304.8;
const SEVERITY_RANK = { error: 0, warning: 1, info: 2 } as const;
/** How far below a body "what's here" looks first for the surface it stands on (two storeys). */
const HOST_WINDOW_MM = 2 * 14 * MM_PER_FT;

export class LintDeadline extends Error {
  constructor() {
    super("The lint ran past its time budget");
    this.name = "LintDeadline";
  }
}

export interface LintRunOptions {
  /** The model itself is incomplete, independently of the requested check scope. */
  readonly partial?: boolean;
  /** A limited check can confirm deletion of a target it read or edited. */
  readonly readOrEdited?: (id: string) => boolean;
  /** On a partial script read, whether every element of `kind` is loaded in scope. */
  readonly holdsAllKinds?: (kind: string) => boolean;
  readonly config: LintConfig;
  /** What the host knows of linked models it didn't give `build`: it couldn't read them whole, or the caller left them out. */
  readonly linkedGap?: LinkedGap;
  /** Names of linked models the host couldn't read, where it knows them. */
  readonly linkedUnread?: readonly string[];
  /** A scoped caller can flag dependencies it could not load for a subject (optionally per end). */
  readonly readIssue?: (element: BimElement, end?: string) => string | undefined;
  /** The model before the edit, for edit-scope rules (crop jumps, a person's view changed). */
  readonly previous?: ModelState | null;
  readonly editedByAgent?: boolean;
  readonly projectName?: string | null;
  /** Optional read-only firm/project policy snapshot for policy-aware rules. */
  readonly policy?: PolicyContext;
  /** performance.now() past which the run stops with LintDeadline. */
  readonly deadline?: number;
  /** Finding ids a person accepted; left out unless `includeAccepted`. */
  readonly accepted?: ReadonlySet<string>;
  readonly includeAccepted?: boolean;
  /**
   * Run these rules and no others (their ids). The named rules still have to be in the
   * configuration's ruleset and not turned off; a name that matches no rule the engine
   * holds is refused, so a misspelt id is never read as "no findings".
   */
  readonly onlyRules?: readonly string[];
  /** Optional check stage (`author`, `review`, `issue`) to apply per-stage severity floors (raise-only). */
  readonly stage?: LintStage;
}

export interface LintScope {
  /** Bodies whose boxes meet this box are in scope. Null: no spatial scope (documents only). */
  readonly box: Aabb | null;
  /**
   * When set, only bodies meeting one of these boxes are in scope, and `box` is just their
   * bounds. A check on scattered elements looks around each one, not across the span between them.
   */
  readonly regions?: readonly Aabb[];
  /** Views, sheets, viewports and drawing items to run document rules on (expanded to related ones). */
  readonly documents: readonly string[];
  /** Elements the edit changed (edit-scope rules), and our elements with no body to test anyway (a view's crop). */
  readonly changed: readonly string[];
  /** Known kinds of the changed elements across both sides of a committed edit. Used only to schedule readers. */
  readonly changedKinds?: ReadonlySet<string>;
  /** For scheduling readers on the before pass, where a newly added target does not exist yet. */
  readonly nextElements?: ModelState["elements"];
  /** Native obstacle boxes at both ends of an edit, individually and without scope-radius padding. */
  readonly obstacleEditBoxes?: readonly Aabb[];
  /** Run every system and document rule on everything (a full check). */
  readonly all?: boolean;
  /**
   * Clash pairs are measured only from these elements (an edit's changed
   * ones). A pair of two untouched elements is the same before and after, so
   * it can't be new or resolved; the lint block skips it. Absent: every
   * element in scope (bim_lint_check).
   */
  readonly pairsFrom?: readonly string[];
}

export interface RuleAvailability {
  readonly rule: string;
  readonly pack: string;
  readonly title: string;
  readonly available: boolean;
  readonly reason: string | null;
  /** What it runs but can't judge, because the model doesn't say enough. Absent: nothing. */
  readonly notChecked?: RuleNotChecked;
}

const DOC_KINDS = new Set(["view", "sheet", "viewport", "drawing_item"]);

/** A standalone scoped run can lack the kind of a deleted record. In that case run every declared reader. */
function kindsChangedIn(changed: readonly string[], model: ModelState, previous: ModelState | null | undefined): ReadonlySet<string> | null {
  const kinds = new Set<string>();
  for (const id of changed) {
    const kind = (model.elements[id] ?? previous?.elements[id])?.kind;
    if (kind !== undefined) kinds.add(kind);
    else if (previous !== null) return null;
  }
  return kinds;
}

/** Include the levels a cross-storey junction depends on as well as its marker's level. */
export function findingOnLevel(f: Finding, model: ModelState, level: string): boolean {
  const key = level.trim().toLowerCase();
  if (f.at.level.toLowerCase() === key) return true;
  return f.dependencyIds?.some(id => {
    const el = model.elements[id];
    return el?.kind === "level" && (id.toLowerCase() === key || el.name.toLowerCase() === key);
  }) ?? false;
}

/** The parts' shapes as `model` reads them: a mesh file can be loaded for one model and not another. */
const geometryOf = (model: ModelState): string => withDefaultModelStatePacks(model, partGeometryEpoch);

/** Whether two sets of linked models are the same links with the same bodies. Another version of a link that moved nothing is. */
function sameLinked(a: readonly LinkedModelIndex[], b: readonly LinkedModelIndex[]): boolean {
  if (a === b) return true;
  const same = (x: unknown, y: unknown): boolean => x === y || JSON.stringify(x) === JSON.stringify(y);
  return a.length === b.length && a.every((was, i) => {
    const now = b[i];
    return now !== undefined && was.linkId === now.linkId && was.discipline === now.discipline && was.partlyRead === now.partlyRead && same(was.storeys, now.storeys) &&
      (was.elements === now.elements || (was.elements.length === now.elements.length && was.elements.every((el, k) => same(el, now.elements[k]))));
  });
}

export class LintEngine {
  private state: IndexState | null = null;
  /** The parts' shapes the index last read (`partGeometryEpoch`). */
  private heldGeometry: string | null = null;
  private current: ModelState | null = null;

  /**
   * Where a check starts: read again the parts whose shapes changed since the index last read them (the geometry engine
   * or a mesh file arrived), as an edit does (`readNewShapes`). This covers a check with no edit in between. A check
   * already running keeps what it has to its last step; whoever runs it checks again when shapes arrive.
   */
  private catchUp(): void {
    const { state, current } = this;
    if (!state || !current) return;
    const epoch = geometryOf(current);
    if (this.heldGeometry === epoch) return;
    this.heldGeometry = epoch;
    withDefaultModelStatePacks(current, () => state.readNewShapes());
  }
  /** The add-ons in force when it was indexed. */
  private packs: unknown = null;
  private linkedModels: readonly LinkedModelIndex[] = [];
  private linkUpdates = 0;
  private linkedRead = false;
  private linkedChanged = false;

  /** `rules`: a fixed list (tests, a panel). Absent: the built-in rules plus the pack set in force's, read on every run. */
  constructor(private readonly fixedRules: readonly RuleDef[] | null = null) {}

  private inModelPacks<R>(fn: () => R): R {
    return this.current ? withDefaultModelStatePacks(this.current, fn) : fn();
  }

  private get rules(): readonly RuleDef[] {
    return this.fixedRules ?? this.inModelPacks(activeLintRules);
  }

  /** Our elements whose solid could not be read on the last build or advance, with why. No check measures them. */
  unreadBodies(): ReadonlyMap<string, unknown> {
    return this.state?.unread ?? new Map();
  }

  /** The revision the engine has read, or null before `build`. */
  get revision(): number | null {
    return this.current?.revision ?? null;
  }

  get model(): ModelState | null {
    return this.current;
  }

  /** Read the same local solid the clash rules see, without resolving its geometry a second time. */
  localBody(id: string): BodyRecord | undefined {
    const body = this.state?.body(id);
    return body?.elementId === id ? body : undefined;
  }

  /** Local solid bounds intersecting the box. Do not instantiate a body for every model element. */
  localBodyBounds(box: Aabb): Aabb[] {
    const state = this.state;
    if (!state) throw new Error("Build the lint index before querying local solids.");
    const boxes: Aabb[] = [];
    for (const slot of state.grid.query(box)) {
      const body = state.bodyAt(slot, false);
      if (body) boxes.push(body.box);
    }
    return boxes;
  }

  get linked(): readonly LinkedModelIndex[] {
    return this.linkedModels;
  }

  // Two checks on the same warm index may have different linked-model scopes.
  // Filter each read without mutating or rebuilding the shared index.
  private linkedFor(config: LintConfig): readonly LinkedModelIndex[] {
    return config.include_linked ? this.linkedModels : [];
  }

  private linkedReadFor({ config, linkedGap, linkedUnread }: LintRunOptions): Pick<RuleContext, "linkedGap" | "linkedUnread"> {
    if (!config.include_linked && this.linkedModels.length > 0) return { linkedGap: "left_out", linkedUnread: [] };
    const names = [...(linkedUnread ?? []), ...this.linkedModels.filter((m) => m.partlyRead).map((m) => m.label)];
    return { linkedGap: linkedGap ?? (names.length > 0 ? "not_read" : null), linkedUnread: names };
  }

  /** Index every element (cold). */
  build(model: ModelState, linked: readonly LinkedModelIndex[] = this.linkedModels): void {
    finish(this.buildSteps(model, linked));
  }

  /**
   * `build` in small steps. The engine keeps what it had read until the last one.
   * `before`: an engine just built on another state of this model, and the id of every record that differs between the
   * two. Parts it doesn't touch keep the bodies read there. The index and its findings are the same as without it.
   */
  *buildSteps(model: ModelState, linked: readonly LinkedModelIndex[] = [], before?: { readonly engine: LintEngine; readonly changedIds: ReadonlySet<string> }): Steps<void> {
    const linkUpdates = this.linkUpdates;
    const geometry = geometryOf(model);
    const state = new IndexState(model.elements);
    const read = before?.engine.state ? { state: before.engine.state, changedIds: before.changedIds } : undefined;
    yield* timedSteps("index a model for checks", elementCount(model.elements), inPacksOf(model, state.buildSteps(linked, read)));
    // A replacement received during a pause is newer than the links this build started with.
    const latest = this.linkUpdates === linkUpdates ? linked : this.linkedModels;
    if (latest !== linked) state.setLinked(latest);
    this.current = model;
    this.state = state;
    // Shapes that arrived while it was being built are read when the next check starts.
    this.heldGeometry = geometry;
    this.packs = packsOf(model);
    this.holdLinked(latest);
  }

  /** Read again the parts whose shape files loaded since. The model says nothing of it. */
  readNewShapes(): void {
    const { state, current } = this;
    if (!state || !current) return;
    this.heldGeometry = geometryOf(current);
    withDefaultModelStatePacks(current, () => state.readNewShapes());
  }

  /** Replace the linked models' read-only elements. */
  setLinked(linked: readonly LinkedModelIndex[]): void {
    this.linkUpdates++;
    this.holdLinked(linked);
    this.state?.setLinked(linked);
  }

  private holdLinked(linked: readonly LinkedModelIndex[]): void {
    if (this.linkedRead && !sameLinked(this.linkedModels, linked)) this.linkedChanged = true;
    this.linkedRead = true;
    this.linkedModels = linked;
  }

  /** Whether the linked models changed since this was last asked. A changed link is not an edit, so no edit's ids name it. */
  takeLinkedChange(): boolean {
    const changed = this.linkedChanged;
    this.linkedChanged = false;
    return changed;
  }

  /** For a caller with other work to do: takes most of the first `advance`'s work ahead of it, in small steps. */
  *readyToMoveSteps(): Steps<void> {
    const { state, current } = this;
    if (state && current) yield* inPacksOf(current, state.readyToMoveSteps());
  }

  /**
   * The elements whose bodies an add-on draws from one of `ids`, such as the framing of a wall. `withTypedInstances` finds
   * the ones that really moved, but needs the model before the edit.
   */
  *drawnFromSteps(ids: ReadonlySet<string>): Steps<ReadonlySet<string>> {
    const { state, current } = this;
    return state && current ? yield* inPacksOf(current, state.drawnFromSteps(ids)) : new Set<string>();
  }

  /**
   * Tell the engine `model` is the last model it read with only `changedIds`
   * changed or removed (a committed changeset's changed and removed ids).
   * A model with other add-ons in force is indexed again: they can draw any body, and the ids don't say which.
   */
  advance(model: ModelState, changedIds: Iterable<string>): void {
    if (!this.state || !this.current || this.packs !== packsOf(model)) {
      this.build(model);
      return;
    }
    const state = this.state;
    // Applying an edit reads the parts whose shapes changed too.
    const geometry = geometryOf(model);
    withDefaultModelStatePacks(model, () => state.apply(model.elements, changedIds));
    this.heldGeometry = geometry;
    this.current = model;
  }

  /**
   * `ids`, plus every indexed instance of any `part_type` or `element_type`
   * among them. Type records have no body: their placed instances are what an
   * edit to the type moves or resizes, in O(instances of that type). Walls whose stud space a material or layer
   * set decides are in it too, once that answer changes: it moves no body, but what stands in the studs can clash.
   * With one model for both sides nobody can say what changed, so every wall such a record decides for is in it.
   */
  withTypedInstances(ids: readonly string[], before: ModelState, after: ModelState): readonly string[] {
    const reached = this.withMovedBodies(ids, before, after);
    // Added last: what `advance` moves is worked out from the ids of the edit alone.
    const changed = before === after ? ids : withDefaultModelStatePacks(after, () => studSpaceChanges(before.elements, after.elements, ids));
    const walls = [...new Set([before, after])].flatMap((model) => withDefaultModelStatePacks(model, () => wallsOfMaterials(model.elements, changed)));
    return walls.length > 0 ? [...new Set([...reached, ...walls.map((wall) => wall.id)])] : reached;
  }

  private withMovedBodies(ids: readonly string[], before: ModelState, after: ModelState): readonly string[] {
    const types = ids.filter((id) => {
      const k = before.elements[id]?.kind ?? after.elements[id]?.kind;
      return k === "part_type" || k === "element_type";
    });
    const levelChange = ids.some(id => before.elements[id]?.kind === "level" || after.elements[id]?.kind === "level");
    if (!this.state) return ids;
    const withDependents = (all: readonly string[]) => withDefaultModelStatePacks(before, () => this.state?.withBodyDependents(all, before.elements, after.elements) ?? all);
    if (!types.length && !levelChange) return withDependents(ids);
    const out = new Set(ids);
    if (levelChange) {
      for (const el of this.state.levelDependents(before.elements, after.elements, ids)) out.add(el.id);
    }
    for (const typeId of types) {
      for (const instId of this.state.instancesOfType(typeId)) out.add(instId);
    }
    return withDependents([...out]);
  }

  /**
   * Pair-speaking elements (kinds targeted by any `pairsOnly` rule) whose
   * indexed bodies lie within `padMm` of any box in `boxes`. Used when an
   * obstacle (beam, column, wall, slab, or its `element_type`) moves or
   * resizes so `lintEdit` reports clashes against nearby runs/parts as new
   * or resolved without scanning the whole model.
   */
  nearbyPairSpeakers(boxes: readonly Aabb[], padMm: number): readonly string[] {
    const state = this.state;
    if (!state || boxes.length === 0) return [];
    const speakerKinds = new Set<string>();
    for (const r of this.rules) {
      if (!r.pairsOnly || !r.kinds) continue;
      for (const k of r.kinds) speakerKinds.add(k);
    }
    if (speakerKinds.size === 0) return [];
    const out = new Set<string>();
    for (const box of boxes) {
      const queryBox = padMm > 0 ? growAabb(box, padMm) : box;
      for (const slot of state.grid.query(queryBox)) {
        const id = state.elementIdAt(slot);
        const kind = state.elementKindAt(slot);
        if (id && kind && speakerKinds.has(kind)) out.add(id);
      }
    }
    return [...out];
  }

  /** Both roles can belong to one kind. Resolve once per edit from the active rules. */
  pairObstacleScope(): { kinds: ReadonlySet<string>; paddingMm: number } {
    const kinds = new Set<string>();
    let paddingMm = 0;
    for (const rule of this.rules) {
      if (!rule.pairsOnly || !rule.pairObstacles) continue;
      for (const kind of rule.pairObstacles.kinds) kinds.add(kind);
      paddingMm = Math.max(paddingMm, rule.pairObstacles.paddingMm ?? 0);
    }
    return { kinds, paddingMm };
  }

  /** True when any registered `pairsOnly` rule targets `kind` directly. */
  isPairSpeakerKind(kind: string): boolean {
    for (const r of this.rules) {
      if (r.pairsOnly && r.kinds?.some((k) => k === kind)) return true;
    }
    return false;
  }

  /** Boxes `ids` have in `model` (before the engine reads it): the scope of an edit on both sides. */
  boxesIn(model: ModelState, ids: readonly string[], obstacles?: Aabb[]): Aabb[] {
    return withDefaultModelStatePacks(model, () => this.boxesInModel(model, ids, obstacles));
  }

  private boxesInModel(model: ModelState, ids: readonly string[], obstacles?: Aabb[]): Aabb[] {
    const out: Aabb[] = [];
    const levelElevation = (name: string) => this.state?.elevationOfLevel(name) ?? null;
    for (const id of ids) {
      const el = model.elements[id];
      if (!el) continue;
      // Loads at run ends have no solid but can change the finding at their host's port.
      if (el.kind === "load_point") {
        const at = loadPointPosition(model.elements, el);
        if (at) {
          const point = p3(at.point.x, at.point.y, at.point.z + levelElevationOf(model.elements, at.levelId));
          out.push({ min: point, max: point });
        }
        continue;
      }
      const s = elementShape(model.elements, el, levelElevation);
      if (s) {
        out.push(s.box);
        if (el.kind !== "room") obstacles?.push(s.box);
      }
      // An opening's void changes what passes its wall there (a duct, a girder through a pocket), solid or not.
      const cut = openingVoidBox(model.elements, el, levelElevation);
      if (cut) {
        out.push(cut);
        obstacles?.push(cut);
      }
    }
    return out;
  }

  /** The scope of an edit: the changed elements' boxes before and after, grown by the scope radius. */
  scopeFor(changedIds: readonly string[], before: readonly Aabb[], after: readonly Aabb[], radiusMm: number): LintScope {
    let box: Aabb | null = null;
    for (const b of [...before, ...after]) box = box ? unionAabb(box, b) : b;
    return { box: box ? growAabb(box, radiusMm) : null, documents: changedIds.filter((id) => DOC_KINDS.has(this.current?.elements[id]?.kind ?? "")), changed: changedIds };
  }

  /** Findings for one scope, at the revision the engine holds. Sorted: errors first, then by id. */
  run(scope: LintScope, given: LintRunOptions): Finding[] {
    return finish(this.runSteps(scope, given));
  }

  /** `run` in small steps, for a caller that must let other work in between. Don't move the engine to another model before the last one. */
  *runSteps(scope: LintScope, given: LintRunOptions): Steps<Finding[]> {
    this.catchUp();
    const state = this.state;
    const model = this.current;
    if (!state || !model) throw new Error("The lint engine has not read a model yet");
    return yield* inPacksOf(model, this.runModel(model, state, scope, given));
  }

  private *runModel(model: ModelState, state: IndexState, scope: LintScope, given: LintRunOptions): Steps<Finding[]> {
    const stage = given.stage ?? given.config.stage;
    const stageProblem = lintStageProblem(stage);
    if (stageProblem) throw new Error(stageProblem);
    // The firm's and the project's rule settings travel with the model: merged here, under the caller's own, so every caller checks alike.
    const config = effectiveLintConfig(model, given.config, stage);
    const opts = config === given.config ? given : { ...given, config };
    const avail = { model, config, partial: opts.partial, scopedEdit: scope.pairsFrom !== undefined, linked: this.linkedFor(config), hasNativeCeilings: state.hasNativeCeilings() };
    const only = opts.onlyRules ? new Set(opts.onlyRules) : null;
    if (only) {
      const known = new Set(this.rules.map((r) => r.id));
      const unknown = [...only].filter((id) => !known.has(id)).sort();
      if (unknown.length > 0) throw new Error(`No lint rule is named ${unknown.map((id) => `"${id}"`).join(", ")}. Check the rule id.`);
    }
    const on = rulesFor(this.rules, opts.config, only ?? undefined);
    const softened = new Set(on.map((r) => r.id).filter((id) => !only || only.has(id)));
    const selected = on.filter((r) => (r.softens ? softened.has(r.softens) || only?.has(r.id) : !only || only.has(r.id)));
    const rules: RuleDef[] = [];
    const requiredUnavailable: Array<{ readonly rule: RuleDef; readonly reason: string }> = [];
    for (const r of selected) {
      const reason = r.available ? r.available(avail) : null;
      if (reason === null) {
        rules.push(r);
      } else if (config.rule_overrides?.[r.id]?.requireAvailable === true) {
        requiredUnavailable.push({ rule: r, reason });
      }
    }
    const found = new Map<string, Finding>();
    // Who speaks for a pair: only a rule that this run will really call on that obstacle.
    const subjects = new Set<string>();
    const settling = rules.filter((r) => r.settles && r.scope === "element");
    const settlers = (obstacle: BimElement) => !subjects.has(obstacle.id) ? [] : settling.filter((r) => (!r.kinds || r.kinds.some((k) => k === obstacle.kind)) && (!r.pairsOnly || !scope.pairsFrom || scope.pairsFrom.includes(obstacle.id)));
    // The systems whose rules this run calls, filled before the first of them runs.
    const systems = new Set<string>();
    const ctx: RuleContext = this.context(model, state, opts, rules, settlers, systems, found, new Set(scope.all ? [] : scope.changed), scope.pairsFrom ? new Set(scope.pairsFrom) : null, scope.changedKinds);
    for (const { rule: r, reason } of requiredUnavailable) {
      ctx.emit({
        rule: r.id,
        severity: "error",
        elementIds: [],
        subject: RULE_UNAVAILABLE_SUBJECT,
        at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0, hasPoint: false },
        message: `Required rule "${r.id}" could not run: ${reason}`.slice(0, 160),
      });
    }
    const tick = () => {
      if (opts.deadline !== undefined && performance.now() > opts.deadline) throw new LintDeadline();
    };

    if (scope.all) {
      for (const r of rules) r.runOnModel?.(ctx);
      tick();
    }
    // An unread body has no box, so it can't be shown to be outside an edit's scope: every run reports it.
    if (state.unread.size) {
      const readers = rules.filter((r) => r.onUnreadBody);
      for (const [id, err] of state.unread) {
        const el = model.elements[id];
        if (el) for (const r of readers) r.onUnreadBody?.(ctx, el, err);
        tick();
        yield;
      }
    }
    const elementRules = rules.filter((r) => r.scope === "element");
    const systemRules = rules.filter((r) => r.scope === "system");
    const pairsFrom = ctx.pairsFrom;
    // Per kind: every element rule, and the ones still worth calling on an element outside pairsFrom.
    const byKind = new Map<string, { readonly all: readonly RuleDef[]; readonly outside: readonly RuleDef[] }>();
    const rulesOf = (kind: string) => {
      let entry = byKind.get(kind);
      if (!entry) {
        const all = elementRules.filter((r) => !r.kinds || r.kinds.some((k) => k === kind));
        // A non-contact association can change outside the geometric pair
        // search. Only the rule declaring that dependency gets a wider read.
        const outside = all.filter((r) => !r.pairsOnly || r.pairObstacles?.fullScopeOn?.some((k) => scope.changedKinds?.has(k)));
        entry = { all, outside };
        byKind.set(kind, entry);
      }
      return entry;
    };
    const rulesHere = (id: string, kind: string) => {
      const entry = rulesOf(kind);
      return pairsFrom === null || pairsFrom.has(id) ? entry.all : entry.outside;
    };
    const opensSystem = (kind: string) => systemRules.length > 0 && (kind === "run_segment" || kind === "run_fitting" || kind === "mep_system");

    // Our elements in scope: every body whose box meets the scope box, plus changed elements with no body.
    // A body whose kind has no rule to run here and opens no system is skipped without reading its element.
    const inScope = new Map<string, BimElement>();
    if (scope.all) {
      for (const el of elementValues(model.elements)) inScope.set(el.id, el);
    } else {
      for (const region of scope.regions ?? (scope.box ? [scope.box] : [])) {
        tick();
        for (const slot of state.grid.query(region)) {
          const id = state.elementIdAt(slot);
          const kind = state.elementKindAt(slot);
          if (!id || kind === null || inScope.has(id) || (rulesHere(id, kind).length === 0 && !opensSystem(kind))) continue;
          inScope.set(id, model.elements[id] as BimElement);
        }
      }
      for (const id of scope.changed) {
        const el = model.elements[id];
        if (el && !inScope.has(id) && !DOC_KINDS.has(el.kind)) inScope.set(id, el);
      }
    }
    const ids: string[] = [];
    for (const [id, el] of inScope) if (rulesHere(id, el.kind).length > 0) ids.push(id);
    ids.sort();
    for (const id of ids) subjects.add(id);
    for (const id of ids) {
      const el = inScope.get(id);
      if (!el) continue;
      for (const r of rulesHere(id, el.kind)) {
        if (r.prepare) yield* r.prepare(ctx, el);
        timedWork(`rule ${r.id}`, undefined, () => r.run(ctx, el));
      }
      tick();
      yield;
    }
    if (inScope.size > 0) tick();

    // A clearance zone can reach far past its owner's parked body (a deep service zone, a dedicated space, a
    // travel's sweep), so a changed obstacle outside the scope box can still enter or leave it. Owners whose zones can
    // reach a changed obstacle's box, before or after the edit, rerun every rule that tests those zones, as
    // configured, exactly as a full check runs them; so do owners whose travel has no proven reach, which the
    // clearance rule warns about on every run.
    const obstacleBoxes = scope.obstacleEditBoxes;
    const zoneRules = obstacleBoxes?.length ? elementRules.filter((r) => REACH_ZONE_RULES.has(r.id)) : [];
    if (zoneRules.length > 0 && obstacleBoxes) {
      for (const id of state.clearanceOwnersReaching(obstacleBoxes)) {
        if (inScope.has(id)) continue;
        const owner = model.elements[id];
        if (owner) for (const r of zoneRules) if (r.kinds?.some(kind => kind === owner.kind)) r.run(ctx, owner);
        tick();
        yield;
      }
    }

        // Recheck readers outside the edit scope: all subjects for a changed kind, or just those referencing a changed id.
    const readers = scope.all ? [] : elementRules.filter((r) => r.readersOf || (r.reads?.length ?? 0) > 0);
    if (readers.length > 0 && scope.changed.length > 0) {
      const changedKinds = scope.changedKinds ?? kindsChangedIn(scope.changed, model, opts.previous);
      const ran = new Set(ids);
      for (const r of readers) {
        let targets: Iterable<BimElement>;
        if (r.reads?.some(k => changedKinds === null || changedKinds.has(k))) {
          targets = r.kinds ? recordsOfKinds(model.elements, r.kinds) : elementValues(model.elements);
        } else if (r.readersOf) {
          targets = r.readersOf(state, scope.changed, scope.nextElements ?? opts.previous?.elements);
        } else continue;
        for (const el of targets) {
          if (ran.has(el.id) || !rulesHere(el.id, el.kind).includes(r)) continue;
          r.run(ctx, el);
          yield;
        }
        tick();
      }
    }

    // Systems with a run in scope (or every system).
    if (systemRules.length > 0) {
      for (const el of inScope.values()) {
        if (el.kind === "run_segment" || el.kind === "run_fitting") systems.add(el.systemId);
        if (el.kind === "mep_system") systems.add(el.id);
      }
      for (const id of scope.changed) if (model.elements[id]?.kind === "mep_system") systems.add(id);
      for (const id of [...systems].sort()) {
        const sys = model.elements[id];
        if (!sys) continue;
        for (const r of systemRules) {
          r.run(ctx, sys);
          yield;
        }
        tick();
      }
    }

    // Documents the edit touched, and the ones related to them.
    const docRules = rules.filter((r) => r.scope === "document");
    if (docRules.length > 0) {
      for (const id of this.documentTargets(model, scope, opts.previous, ctx.policy)) {
        const el = model.elements[id];
        if (!el) continue;
        for (const r of docRules) {
          if (r.kinds && !r.kinds.includes(el.kind)) continue;
          if (r.documentTarget && !r.documentTarget(model, el)) continue;
          r.run(ctx, el);
          yield;
        }
        tick();
      }
    }

    const editRules = rules.filter((r) => r.scope === "edit");
    if (editRules.length > 0) {
      for (const id of scope.changed) {
        const el = model.elements[id];
        if (!el) continue;
        for (const r of editRules) {
          if (r.kinds && !r.kinds.includes(el.kind)) continue;
          r.run(ctx, el);
          yield;
        }
      }
    }

    let out = [...found.values()].filter((f) => opts.includeAccepted || !findingAccepted(f, opts.accepted));
    // A finding whose severity a setting changed says so, and by whom: a departure from the shipped rule is never silent.
    if (out.some((f) => f.severityFrom !== undefined)) {
      const sources = ruleSettingSources(model, given.config);
      out = out.map((f) => (f.severityFrom === undefined ? f : { ...f, setBy: (sources[f.rule] ?? []).filter((s) => severitySetBy(s, f.rule, model, given.config, stage)) }));
    }
    out.sort((a, b) => {
      const order = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      if (order) return order;
      const left = clashComparisonKey(a), right = clashComparisonKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
    return out;
  }

  /**
   * Every finding on the model (or one level), for bim_lint_check and the Coordination panel.
   * With `ids`: the findings within the scope radius of each of those elements (and the
   * readers that depend on them), never the span between scattered ids.
   */
  check(opts: LintRunOptions & { readonly level?: string; readonly ids?: readonly string[] }): Finding[] {
    return finish(this.checkSteps(opts));
  }

  /** `check` in small steps, on the same terms as `runSteps`. */
  *checkSteps(opts: LintRunOptions & { readonly level?: string; readonly ids?: readonly string[] }): Steps<Finding[]> {
    const model = this.current;
    if (!model) throw new Error("The lint engine has not read a model yet");
    this.catchUp();
    return yield* inPacksOf(model, this.checkModel(model, opts));
  }

  private *checkModel(model: ModelState, opts: LintRunOptions & { readonly level?: string; readonly ids?: readonly string[] }): Steps<Finding[]> {
    if (opts.ids && opts.ids.length > 0) {
      // Each element's own neighbourhood: one box around scattered ids would scope the span between them.
      const radiusMm = opts.config.scope_radius_ft * MM_PER_FT;
      const ids = [...new Set(opts.ids)];
      const boxes = this.boxesIn(model, ids);
      const regions = boxes.map((b) => growAabb(b, radiusMm));
      return yield* this.runSteps({ ...this.scopeFor(ids, boxes, [], radiusMm), regions }, opts);
    }
    const all = yield* this.runSteps({ box: null, documents: [], changed: [], all: true }, opts);
    if (!opts.level) return all;
    const level = opts.level;
    return all.filter((f) => f.subject === RULE_UNAVAILABLE_SUBJECT || findingOnLevel(f, model, level));
  }

  /** Which rules this configuration runs, and which can't run on this model yet (and why). */
  availability(given: LintConfig, { partial, stage }: Pick<LintRunOptions, "partial" | "stage"> = {}): RuleAvailability[] {
    const model = this.current;
    return this.inModelPacks(() => {
      const config = model ? effectiveLintConfig(model, given, stage) : given;
      return rulesFor(this.rules, config).map((r) => {
        const reason = model && r.available ? r.available({ model, config, partial, linked: this.linkedFor(config), hasNativeCeilings: this.state?.hasNativeCeilings() ?? false }) : null;
        const skipped = model && reason === null ? ruleNotChecked(r, model) : null;
        return { rule: r.id, pack: r.pack, title: r.title, available: reason === null, reason, ...(skipped ? { notChecked: skipped } : {}) };
      });
    });
  }

  /**
   * Enumerate per-target/per-connection verification coverage before any finding
   * or severity filtering, so zero findings never silently certifies an unmeasured,
   * unbound, disabled, or unsupported connection.
   */
  coverage(opts: LintCoverageOptions): VerificationCoverageReport {
    const model = this.current;
    if (!model) throw new Error("The lint engine has not read a model yet");
    this.catchUp();
    return this.inModelPacks(() => {
      const config = effectiveLintConfig(model, opts.config);
      const only = opts.onlyRules ? new Set(opts.onlyRules) : null;
      const named = new Set(opts.namedRules ?? opts.onlyRules);
      if (only) {
        const known = new Set(this.rules.map((r) => r.id));
        const unknown = [...new Set([...only, ...named])].filter((id) => !known.has(id)).sort();
        if (unknown.length > 0) throw new Error(`No lint rule is named ${unknown.map((id) => `"${id}"`).join(", ")}. Check the rule id.`);
      }
      const disabledSet = new Set(config.disabled_rules);
      const avail = { model, partial: opts.partial, linked: this.linkedFor(config), hasNativeCeilings: this.state?.hasNativeCeilings() ?? false };
      const idSet = opts.ids ? new Set(opts.ids) : null;
      const levelKey = opts.level ? opts.level.trim().toLowerCase() : null;
      const matchesLevel = (el: BimElement, depIds?: readonly string[]): boolean => {
        if (levelKey === null) return true;
        if (this.levelNameOf(model, el).toLowerCase() === levelKey) return true;
        if ("levelId" in el && typeof el.levelId === "string" && el.levelId.toLowerCase() === levelKey) return true;
        return depIds?.some((id) => {
          const dep = model.elements[id];
          return dep?.kind === "level" && (id.toLowerCase() === levelKey || dep.name.toLowerCase() === levelKey);
        }) ?? false;
      };
      const items: VerificationCoverageItem[] = [];
      const disabledRules: string[] = [];
      const covered = new Set<string>();
      for (const rule of this.rules) {
        if (!rule.coverage) continue;
        if (only ? !only.has(rule.id) : !ruleInRuleset(rule, config.ruleset)) continue;
        covered.add(rule.id);
        const override = config.rule_overrides?.[rule.id];
        const disabled = override?.enabled === false || (override?.enabled !== true && (disabledSet.has(rule.id) || (Boolean(rule.offByDefault) && !only?.has(rule.id))));
        if (disabled) disabledRules.push(rule.id);
        if (idSet?.size === 0) continue;
        const availReason = !disabled && rule.available ? rule.available(avail) : null;
        const params = Object.freeze(effectiveRuleParams(rule, override?.params));
        const candidates = rule.kinds ? recordsOfKinds(model.elements, rule.kinds) : elementValues(model.elements);
        for (const el of candidates) {
          if (idSet) {
            const deps = rule.dependencyIds?.(model, el) ?? [];
            const prevDeps = opts.previous && rule.dependencyIds ? rule.dependencyIds(opts.previous, opts.previous.elements[el.id] ?? el) : [];
            if (!idSet.has(el.id) && !deps.some((id) => idSet.has(id)) && !prevDeps.some((id) => idSet.has(id))) continue;
          }
          const rows = rule.coverage({ model, config, params, readIssue: opts.readIssue, partial: opts.partial }, el);
          for (const row of rows) {
            if (!matchesLevel(el, row.dependencyIds)) continue;
            if (disabled && row.status !== "not_applicable") {
              items.push({ ...row, status: "unknown", reason: `Rule ${rule.id} is disabled.` });
            } else if (availReason !== null && row.status !== "not_applicable") {
              items.push({ ...row, status: "unknown", reason: availReason });
            } else {
              items.push(row);
            }
          }
        }
      }
      return summarizeVerificationCoverage(items, disabledRules, !!opts.partial, {
        named: [...named].filter((id) => !covered.has(id)),
        filtered: [...(only ?? [])].filter((id) => !covered.has(id) && !named.has(id)).length,
      });
    });
  }

  /** "What's here": the level, room and surface under the first changed element, and the nearest named things. */
  near(ids: readonly string[], radiusMm: number, limit = 6, includeLinked = true): { level: string | null; room: string | null; host: string | null; within: Array<{ name: string; distanceFt: number; direction: string }> } {
    const state = this.state;
    const model = this.current;
    if (!state || !model) return { level: null, room: null, host: null, within: [] };
    return withDefaultModelStatePacks(model, () => this.nearModel(model, state, ids, radiusMm, limit, includeLinked));
  }

  private nearModel(model: ModelState, state: IndexState, ids: readonly string[], radiusMm: number, limit: number, includeLinked: boolean): ReturnType<LintEngine["near"]> {
    const ordered = [...ids].sort((a, b) => rank(model.elements[a]) - rank(model.elements[b]));
    const primaryId = ordered.find((id) => state.hasBody(id));
    if (!primaryId) {
      const el = ordered.map((id) => model.elements[id]).find((e) => e !== undefined);
      return { level: el ? this.levelNameOf(model, el) || null : null, room: null, host: null, within: [] };
    }
    const body = state.body(primaryId) as BodyRecord;
    const el = model.elements[primaryId] as BimElement;
    const cx = (body.box.min.x + body.box.max.x) / 2;
    const cy = (body.box.min.y + body.box.max.y) / 2;
    const bottom = body.box.min.z;
    const { room, host } = this.roomAndHost(model, primaryId, state, cx, cy, bottom, includeLinked);
    const changed = new Set(ids);
    // Every body within the radius, in grid order, with no record or name built yet.
    const slots: number[] = [];
    const dists: number[] = [];
    for (const slot of state.grid.query(growAabb(body.box, radiusMm))) {
      if (slot === body.slot) continue;
      const elementId = state.elementIdAt(slot);
      if (elementId !== null && changed.has(elementId)) continue;
      if (elementId === null && (!includeLinked || state.linkedKindAt(slot) === "space")) continue;
      const d = state.grid.distanceTo(slot, body.box);
      if (d > radiusMm) continue;
      slots.push(slot);
      dists.push(d);
    }
    // Only the nearest `limit` can be listed: name those (and any tied with the last), then sort them by distance and name.
    // The sort is stable, so this is the head of the same sort over every body in reach.
    let cutoff = Infinity;
    if (limit > 0 && dists.length > limit) cutoff = [...dists].sort((a, b) => a - b)[limit - 1] as number;
    const items: Array<{ name: string; d: number; dx: number; dy: number }> = [];
    for (let i = 0; i < slots.length; i++) {
      const d = dists[i] as number;
      if (d > cutoff) continue;
      const slot = slots[i] as number;
      items.push({ name: state.labelAt(slot, model.elements), d, dx: state.grid.centreX(slot) - cx, dy: state.grid.centreY(slot) - cy });
    }
    items.sort((a, b) => a.d - b.d || (a.name < b.name ? -1 : 1));
    const hostTop = host ? (host.kind === "room" || host.kind === "space" ? host.bottom : host.top) : null;
    return {
      level: this.levelNameOf(model, el) || null,
      room: room ? `${room.name}${room.linked ? " (linked)" : ""}` : null,
      host: host && hostTop !== null ? `${host.linked ? "linked " : ""}${host.name} ${host.kind === "room" || host.kind === "space" ? "floor" : "top"} ${lengthText(hostTop, unitSystemOf(model))}` : null,
      within: items.slice(0, limit).map((i) => ({ name: i.name, distanceFt: Math.round((i.d / MM_PER_FT) * 10) / 10, direction: compassOf(i.dx, i.dy) })),
    };
  }

  /**
   * The room a body standing at (x, y, bottom) is in, and the surface it stands on: the highest
   * floor or top at most 13 mm above its bottom. Read from the storeys around it first; the whole
   * plan column only when nothing there can hold it. The window's surfaces are the column's, in
   * the column's order, so the answer is the same.
   */
  private roomAndHost(model: ModelState, primaryId: string, state: IndexState, x: number, y: number, bottom: number, includeLinked: boolean): { room: Surface | null; host: Surface | null } {
    const pick = (surfaces: readonly Surface[]) => {
      let room: Surface | null = null;
      let host: Surface | null = null;
      for (const s of surfaces) {
        if (!coexist(model, primaryId, s.elementId)) continue;
        if (!room && (s.kind === "room" || s.kind === "space") && s.bottom <= bottom + 50 && s.top >= bottom) room = s;
        const top = s.kind === "room" || s.kind === "space" ? s.bottom : s.top;
        if (surfaceHoldsUp(s, bottom, 13) && (!host || top > (host.kind === "room" || host.kind === "space" ? host.bottom : host.top))) host = s;
      }
      return { room, host };
    };
    const low = bottom - HOST_WINDOW_MM;
    const near = pick(this.surfacesIn(state, x, y, low, bottom + 50, includeLinked));
    const hostTop = near.host ? (near.host.kind === "room" || near.host.kind === "space" ? near.host.bottom : near.host.top) : null;
    // Every surface whose floor or top is within [low, bottom + 13] meets the window, so a host found there is the column's.
    if (hostTop !== null && hostTop >= low) return near;
    return pick(this.surfacesAt(state, x, y, includeLinked));
  }

  private surfacesIn(state: IndexState, x: number, y: number, z0: number, z1: number, includeLinked: boolean): Surface[] {
    const out: Surface[] = [];
    for (const slot of state.surfaceGrid.query({ min: p3(x, y, z0), max: p3(x, y, z1) })) {
      const s = state.surfaceAt(slot, includeLinked);
      if (!s || !pointInPolygon(x, y, s.outline)) continue;
      const here = state.surfaceAtPoint(s, x, y);
      if (here) out.push(here);
    }
    return out;
  }

  private surfacesAt(state: IndexState, x: number, y: number, includeLinked: boolean): Surface[] {
    return this.surfacesIn(state, x, y, -1e12, 1e12, includeLinked);
  }

  private levelNameOf(model: ModelState, el: BimElement): string {
    if (el.kind === "part" || el.kind === "run_segment" || el.kind === "run_fitting") {
      const level = model.elements[el.levelId];
      return level?.kind === "level" ? level.name : "";
    }
    if (el.kind === "view") return el.props?.level ?? "";
    return el.partition?.level ?? "";
  }

  private documentTargets(model: ModelState, scope: LintScope, previous?: ModelState | null, policy?: PolicyContext): string[] {
    const targets = new Set<string>();
    if (scope.all) {
      for (const el of elementValues(model.elements)) if ((el.kind === "view" || el.kind === "sheet") && !el.deleted) targets.add(el.id);
      return [...targets].sort();
    }
    let index: ReturnType<typeof documentIndex> | null = null;
    // A deleted target may have no record left, and a text note does not
    // move or change when its target disappears. Recheck its owners by id.
    for (const id of scope.changed) {
      const target = model.elements[id];
      if (target && !("deleted" in target && target.deleted)) continue;
      index ??= documentIndex(model);
      for (const noteId of index.noteIdsByElement.get(id) ?? []) {
        const note = model.elements[noteId];
        if (note?.kind === "drawing_item") targets.add(note.ownerId);
      }
    }
    for (const id of scope.documents) {
      const el = model.elements[id];
      if (!el) continue;
      if (el.kind === "view" || el.kind === "sheet") targets.add(id);
      if (el.kind === "viewport") {
        targets.add(el.sheetId);
        targets.add(el.viewId);
      }
      if (el.kind === "drawing_item") targets.add(el.ownerId);
      if (el.kind === "sheet") {
        index ??= documentIndex(model);
        for (const vp of index.viewportsBySheet.get(el.id) ?? []) targets.add(vp.viewId);
      }
    }
    // A model edit can resize an untouched schedule. Use the row engine's
    // dependencies and cached paper rows, including the kinds a deletion read.
    // A check limited to ids has no precomputed edit kinds. Use the same fallback as other readers.
    const changedKinds = scope.changedKinds ?? kindsChangedIn(scope.changed, model, previous);
    if (changedKinds === null || changedKinds.size > 0) {
      index ??= documentIndex(model);
      for (const [viewId, placements] of index.placementsByView) {
        const view = model.elements[viewId];
        if (view?.kind !== "view" || view.deleted || view.viewType !== "schedule") continue;
        const props = view.props;
        if (!targets.has(viewId)) {
          try {
            const def = props?.scheduleV2 ?? (props?.schedule && scheduleV1ToV2(props.schedule));
            if (!def || def.presentation.kind !== "list" || def.source.kind === "static") continue;
            const reads = scheduleRowsOf(model, def, props, policy).reads;
            if (changedKinds && reads && !reads.whole && !reads.connections && !reads.kinds.some(k => changedKinds.has(k))) continue;
          } catch (err) {
            // not skipped: all placements below stay in scope and the sheet rule reports any measurement failure.
            console.error("[bim-lint] a schedule could not be evaluated for scope", { viewId, err });
          }
        }
        for (const vp of placements) targets.add(vp.sheetId);
      }
    }
    // Diagrams that read a changed element redraw with it.
    const changed = new Set(scope.changed);
    const touchesElectrical = scope.changed.some((id) => {
      const k = model.elements[id]?.kind;
      return k === "part" || k === "service_link" || k === "part_type";
    });
    if (touchesElectrical) {
      for (const el of elementValues(model.elements)) {
        if (el.kind !== "view" || el.deleted || !el.props?.diagram) continue;
        try {
          const ev = evaluateDiagram(model.elements, el, unitSystemOf(model));
          if (ev?.reads.some((r) => changed.has(r))) targets.add(el.id);
        } catch (err) {
          // not skipped: what it reads isn't known, so its own rules check it again and say what failed
          targets.add(el.id);
          console.error("[bim-lint] a diagram could not be evaluated for scope", { viewId: el.id, err });
        }
      }
    }
    return [...targets].sort();
  }

  private context(model: ModelState, state: IndexState, opts: LintRunOptions, rules: readonly RuleDef[], settlers: (obstacle: BimElement) => readonly RuleDef[], systems: ReadonlySet<string>, found: Map<string, Finding>, changed: ReadonlySet<string>, pairsFrom: ReadonlySet<string> | null, changedKinds?: ReadonlySet<string>): RuleContext {
    const elements = model.elements;
    // The index doesn't change during a run, so each body's record is built once per run.
    const records = new Map<number, BodyRecord | undefined>();
    const recordAt = (slot: number): BodyRecord | undefined => {
      if (records.has(slot)) return records.get(slot);
      const b = state.bodyAt(slot, opts.config.include_linked);
      records.set(slot, b);
      return b;
    };
    const recordsAt = (slots: readonly number[]): BodyRecord[] => {
      const out: BodyRecord[] = [];
      for (const slot of slots) {
        const b = recordAt(slot);
        if (b) out.push(b);
      }
      return out;
    };
    const bodiesNear = (box: Aabb): BodyRecord[] => recordsAt(state.grid.query(box));
    // Whole-model reads a rule asks for by name: made once per run, shared by every rule call in it.
    const onceValues = new Map<string, unknown>();
    // Resolve the emitted rule, including add-on rules, once per run. Version 1
    // keeps its legacy representation. An explicit finding version still wins.
    let versions: Map<string, string> | undefined;
    const resolvedPolicy = policyForModel(opts.policy ?? modelPolicyFor(model.modelId), model.modelId);
    const ctx: RuleContext = {
      model,
      config: opts.config,
      readIssue: opts.readIssue,
      mayBeUnread: opts.partial ? (id) => !opts.readOrEdited?.(id) : undefined,
      ...(opts.holdsAllKinds ? { holdsAllKinds: opts.holdsAllKinds } : {}),
      partial: opts.partial,
      unreadBodies: state.unread,
      linked: this.linkedFor(opts.config),
      ...this.linkedReadFor(opts),
      previous: opts.previous ?? null,
      changed,
      ...(changedKinds ? { changedKinds } : {}),
      pairsFrom,
      editedByAgent: opts.editedByAgent ?? false,
      projectName: opts.projectName ?? null,
      ...(resolvedPolicy !== undefined ? { policy: resolvedPolicy } : {}),
      params: NO_PARAMS,
      body: (id) => {
        const slot = state.slotOfKey(id);
        return slot === undefined ? undefined : recordAt(slot);
      },
      bodiesNear,
      componentsNear: (min, max) => state.componentsNear(min, max),
      obstaclesNear: (box) => recordsAt(state.obstacleSlotsNear(box)),
      surfacesAt: (x, y) => this.surfacesAt(state, x, y, opts.config.include_linked),
      surfacesNear: (box) => {
        const out: Surface[] = [];
        for (const slot of state.surfaceGrid.query(box)) {
          const s = state.surfaceAt(slot, opts.config.include_linked);
          if (s) out.push(s);
        }
        return out;
      },
      systemMembers: (id) => state.systemMembers(id),
      runsOnSystem: (ruleId, systemId) => systems.has(systemId) && rules.some((r) => r.id === ruleId && r.scope === "system"),
      measured: (a, b, far) => state.pair(a, b, far),
      remember: (a, b, far, m) => state.setPair(a, b, far, m),
      nativeCeilings: () => state.nativeCeilings(),
      joined: bodyJoint(model, id => state.body(id)),
      settled: (obstacle, el, measure) => settlers(obstacle).some((r) => r.settles?.(ctx, obstacle, el, measure) === true),
      coexists: (a, b) => coexist(model, a, b),
      levelNameOf: (el) => this.levelNameOf(model, el),
      elevationOfLevel: (name) => state.elevationOfLevel(name),
      name: (id) => {
        const el = elements[id];
        return el ? elementName(elements, el) : id;
      },
      once: <T>(key: string, compute: () => T): T => {
        if (onceValues.has(key)) return onceValues.get(key) as T;
        const value = compute();
        onceValues.set(key, value);
        return value;
      },
      emit: (f) => {
        const elementIds = [...new Set(f.elementIds)].sort();
        const linked: LinkedRef[] | undefined = f.linked ? [...f.linked] : undefined;
        const { subject: said, group, ...rest } = f;
        const subject = said?.trim();
        const keys = group ? groupFindingKeys(f.rule, group, linked, subject) : { id: findingId(f.rule, elementIds, linked ?? [], subject) };
        const { id } = keys;
        if (!versions) {
          versions = new Map();
          for (const rule of rules) if (rule.version !== 1) versions.set(rule.id, String(rule.version));
        }
        const ruleVersion = f.ruleVersion ?? versions.get(f.rule);
        const key = linked?.length ? clashComparisonKey({ id, linked, ruleVersion }) : id;
        if (found.has(key)) return;
        found.set(key, { ...rest, ...keys, elementIds, ...(ruleVersion ? { ruleVersion } : {}), ...(linked ? { linked } : {}), ...(subject ? { subject } : {}) });
      },
    };
    return ctx;
  }

  /** True when the scope box meets any of these boxes (callers decide whether an edit can matter). */
  static touches(scope: LintScope, box: Aabb): boolean {
    if (scope.regions) return scope.regions.some((region) => aabbOverlap(region, box));
    return scope.box !== null && aabbOverlap(scope.box, box);
  }
}

function rank(el: BimElement | undefined): number {
  if (!el) return 9;
  if (el.kind === "part") return 0;
  if (el.kind === "run_segment") return 1;
  if (el.kind === "run_fitting") return 2;
  return 5;
}

function compassOf(dx: number, dy: number): string {
  if (Math.hypot(dx, dy) < 150) return "here";
  const names = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"];
  const i = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
  return names[i] as string;
}
