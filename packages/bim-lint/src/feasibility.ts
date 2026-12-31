// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  directTouchedIdsOf,
  discoverIndirectWrites,
  elementKeys,
  elementsOfKind,
  evaluateCheckpointPolicy,
  evaluateRoutingZones,
  executeCommand,
  isLiveElement,
  openEndsOf,
  partClearances,
  partGeometryEpoch,
  recordsOfKinds,
  resolveCheckpointPolicy,
  validateEditLockPolicy,
  validateModelSteps,
  withUpgradePolicy,
  type CheckpointPolicy,
  type CheckpointPolicyReport,
  type Command,
  type CommandContext,
  type ElementId,
  type ModelState,
  type PolicyFindingInput,
  type ResolvedCheckpointPolicy,
  type UnknownEvidence,
} from "@permitzip/bim-kernel";
import { activePackSet, withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { LintEngine } from "./engine";
import { aabbOverlap, growAabb, type Aabb } from "./geometry/convex";
import { activeLintRules } from "./rules";
import { isNotChecked } from "./rules/not-checked";
import { clashObstaclesNear, elementName, obstacleBodyChanged } from "./shapes";
import { finish } from "./turns";
import { readLintConfig, type Finding, type LintConfig, type LinkedGap, type LinkedModelIndex } from "./types";

/**
 * Cross-trade feasibility evaluation over a coordinated checkpoint:
 *
 * 1. Discovers impacted elements across direct edits, indirect writes
 *    (shared types, level shifts, system changes, host moves/deletes),
 *    connected networks (across both baseline and candidate so a disconnected
 *    terminal and its cut branch are both discovered), and swept/affected
 *    spatial volumes including reserved clearance zones (such as NEC 110.26
 *    working space and dedicated electrical space).
 * 2. Evaluates edit locks (model locks + inherited parent->child policy locks)
 *    for direct and indirect writes while preserving traceable human exceptions.
 * 3. Compares candidate findings against baseline findings by stable finding
 *    identity, preserving pre-existing baseline clashes and authorized
 *    exceptions as traceable records rather than silently dropping them.
 * 4. Emits explicit `unknown` evidence whenever a required linked model is
 *    missing/unread/excluded/partly read, the model slice is incomplete,
 *    impacted geometry is unreadable, a change runs through a stair or a cabinet
 *    (which have no clash solid), or a required evaluator fails or is
 *    unavailable — never returning `"pass"` on incomplete evidence.
 */

const MAX_NETWORK_TRAVERSAL = 512;

export interface FeasibilityImpact {
  readonly directIds: readonly ElementId[];
  readonly indirectIds: readonly ElementId[];
  readonly typedIds: readonly ElementId[];
  readonly networkIds: readonly ElementId[];
  readonly spatialIds: readonly ElementId[];
  readonly clearanceZoneOwnerIds: readonly ElementId[];
  readonly allImpactedIds: readonly ElementId[];
}

export interface CrossTradeFeasibilityInput {
  readonly baseline: ModelState;
  readonly candidate: ModelState;
  readonly policy: CheckpointPolicy | ResolvedCheckpointPolicy;
  readonly touchedIds?: readonly ElementId[];
  /** Attached read-only linked model indexes. */
  readonly linked?: readonly LinkedModelIndex[];
  /** Linked model gap reported by the host (`"not_read"` or `"left_out"`). */
  readonly linkedGap?: LinkedGap;
  /** Names of linked models that are missing or could not be read. */
  readonly linkedUnread?: readonly string[];
  /** True when the caller supplied a partial/incomplete model slice. */
  readonly partialSlice?: boolean;
  /** Optional lint config override (defaults to `ruleset: "issue"`, `include_linked: true`). */
  readonly config?: Partial<LintConfig>;
  /** `"impacted"` (default: changed, indirect, network & spatially impacted elements) or `"all"` (whole model). */
  readonly scope?: "impacted" | "all";
  /** Include open-end connectivity checks at the checkpoint (default true). */
  readonly includeConnectivity?: boolean;
  /** Include kernel model validation & routing-zone checks (default true). */
  readonly includeValidation?: boolean;
}

export interface CrossTradeFeasibilityReport extends CheckpointPolicyReport {
  readonly impact: FeasibilityImpact;
  readonly rulesEvaluated: readonly string[];
}

export interface CheckpointSequenceOptions extends Omit<CrossTradeFeasibilityInput, "baseline" | "candidate" | "touchedIds" | "policy"> {
  readonly commandContext?: CommandContext;
  /** Optional 0-based step indices to also evaluate as intermediate checkpoints. */
  readonly intermediateCheckpoints?: readonly number[];
  /** Allow protocol-gated element-core/feature upgrades during replay (default true). */
  readonly allowUpgrades?: boolean;
}

export interface CheckpointSequenceStepResult {
  readonly stepIndex: number;
  readonly commandType: string;
  readonly ok: boolean;
  readonly touchedIds: readonly ElementId[];
  readonly refusalCode?: string;
  readonly refusalMessage?: string;
  readonly lockViolations?: number;
}

export interface CheckpointSequenceReport extends CrossTradeFeasibilityReport {
  readonly stepsExecuted: number;
  readonly failedAtStep: number | null;
  readonly stepResults: readonly CheckpointSequenceStepResult[];
  readonly intermediateReports: readonly CrossTradeFeasibilityReport[];
  readonly candidateModel: ModelState;
}

function diffModelIds(before: ModelState, after: ModelState, explicit?: readonly ElementId[]): ElementId[] {
  const out = new Set<ElementId>(explicit ?? []);
  for (const id of elementKeys(after.elements)) {
    if (before.elements[id] !== after.elements[id]) out.add(asElementId(id));
  }
  for (const id of elementKeys(before.elements)) {
    if (!Object.hasOwn(after.elements, id)) out.add(asElementId(id));
  }
  return [...out].sort();
}

function buildConnectionAdjacency(model: ModelState): ReadonlyMap<string, readonly string[]> {
  const adj = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    const list = adj.get(a);
    if (list) list.push(b);
    else adj.set(a, [b]);
  };
  for (const conn of model.connections) {
    add(conn.a.elementId, conn.b.elementId);
    add(conn.b.elementId, conn.a.elementId);
  }
  return adj;
}

function neighboursOf(model: ModelState, id: string, connAdj: ReadonlyMap<string, readonly string[]>): string[] {
  const out: string[] = [];
  const el = model.elements[id];
  if (el?.kind === "run_segment") {
    if (el.links.start) out.push(el.links.start.elementId);
    if (el.links.end) out.push(el.links.end.elementId);
  } else if (el?.kind === "run_fitting") {
    for (const p of el.ports) if (p.link) out.push(p.link.elementId);
  } else if (el?.kind === "part") {
    for (const link of Object.values(el.links ?? {})) if (link) out.push(link.elementId);
  }
  const extra = connAdj.get(id);
  if (extra) for (const n of extra) out.push(n);
  return out;
}

function traverseConnectedNetwork(
  baseline: ModelState,
  candidate: ModelState,
  seeds: readonly ElementId[],
): ElementId[] {
  const baseAdj = buildConnectionAdjacency(baseline);
  const candAdj = candidate === baseline ? baseAdj : buildConnectionAdjacency(candidate);
  const visited = new Set<string>(seeds);
  const discovered: ElementId[] = [];
  const queue: string[] = [...seeds];
  let head = 0;
  while (head < queue.length && discovered.length < MAX_NETWORK_TRAVERSAL) {
    const cur = queue[head++] as string;
    const nextIds = [...neighboursOf(baseline, cur, baseAdj), ...neighboursOf(candidate, cur, candAdj)];
    for (const n of nextIds) {
      if (visited.has(n)) continue;
      if (!baseline.elements[n] && !candidate.elements[n]) continue;
      visited.add(n);
      discovered.push(asElementId(n));
      queue.push(n);
      if (discovered.length >= MAX_NETWORK_TRAVERSAL) break;
    }
  }
  discovered.sort();
  return discovered;
}

function clearanceBoxOf(corners: readonly { readonly x: number; readonly y: number }[], bottomMm: number, topMm: number): Aabb | null {
  if (corners.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }
  return { min: { x: minX, y: minY, z: bottomMm }, max: { x: maxX, y: maxY, z: topMm } };
}

function partClearanceOwnersOverlapping(model: ModelState, boxes: readonly Aabb[]): ElementId[] {
  if (boxes.length === 0) return [];
  const owners: ElementId[] = [];
  withDefaultModelStatePacks(model, () => {
    for (const part of elementsOfKind(model.elements, "part")) {
      if (!isLiveElement(part) || part.planned !== undefined) continue;
      const type = model.elements[part.typeId];
      const hasClearance = Boolean(part.clearances)
        || (type?.kind === "part_type" && Boolean(type.definition.clearances?.length || type.definition.positions?.length));
      if (!hasClearance) continue;
      const zones = partClearances(model, part);
      if (zones.length === 0) continue;
      let hit = false;
      for (const z of zones) {
        const zb = clearanceBoxOf(z.corners, z.bottomMm, z.topMm);
        if (!zb) continue;
        if (boxes.some((b) => aabbOverlap(zb, b))) {
          hit = true;
          break;
        }
      }
      if (hit) owners.push(part.id);
    }
  });
  owners.sort();
  return owners;
}

/**
 * Discover every element impacted by an edit sequence: direct writes, indirect
 * writes, typed instances, connected network neighbours (across both baseline
 * and candidate), and spatially overlapping clearance-zone owners.
 */
export function discoverFeasibilityImpact(
  baseline: ModelState,
  candidate: ModelState,
  baselineEngine: LintEngine,
  candidateEngine: LintEngine,
  explicitTouchedIds?: readonly ElementId[],
  marginMm = 152.4,
): FeasibilityImpact {
  const directIds = diffModelIds(baseline, candidate, explicitTouchedIds);
  const indirect = discoverIndirectWrites(baseline, candidate.elements, directIds);
  const indirectIds = [...new Set(indirect.map((w) => w.protectedElementId))].sort();
  const seeds = [...new Set<ElementId>([...directIds, ...indirectIds])].sort();

  const typedSet = new Set<ElementId>();
  if (seeds.length > 0) {
    for (const id of candidateEngine.withTypedInstances(seeds, baseline, candidate)) {
      if (!seeds.includes(asElementId(id))) typedSet.add(asElementId(id));
    }
    for (const id of baselineEngine.withTypedInstances(seeds, baseline, candidate)) {
      if (!seeds.includes(asElementId(id))) typedSet.add(asElementId(id));
    }
  }
  const typedIds = [...typedSet].sort();
  const expandedSeeds = [...new Set<ElementId>([...seeds, ...typedIds])].sort();
  const networkIds = traverseConnectedNetwork(baseline, candidate, expandedSeeds);

  // Collect swept/affected volumes from both baseline and candidate positions.
  const volumeIds = [...new Set<ElementId>([...expandedSeeds, ...networkIds])];
  const boxes: Aabb[] = [];
  for (const id of volumeIds) {
    const b1 = baselineEngine.localBody(id)?.box;
    if (b1) boxes.push(growAabb(b1, marginMm));
    const b2 = candidateEngine.localBody(id)?.box;
    if (b2) boxes.push(growAabb(b2, marginMm));
  }

  const clearanceOwners = new Set<ElementId>([
    ...partClearanceOwnersOverlapping(baseline, boxes),
    ...partClearanceOwnersOverlapping(candidate, boxes),
  ]);
  const clearanceZoneOwnerIds = [...clearanceOwners].sort();
  const spatialIds = [...new Set<ElementId>([...clearanceZoneOwnerIds])].sort();
  const allImpactedIds = [
    ...new Set<ElementId>([...directIds, ...indirectIds, ...typedIds, ...networkIds, ...spatialIds]),
  ].sort();

  return {
    directIds,
    indirectIds,
    typedIds,
    networkIds,
    spatialIds,
    clearanceZoneOwnerIds,
    allImpactedIds,
  };
}

function lintFindingToPolicyInput(f: Finding): PolicyFindingInput {
  return {
    id: f.id,
    rule: f.rule,
    ruleVersion: f.ruleVersion ?? "1",
    sourceKind: "lint_rule",
    severity: f.severity,
    elementIds: f.elementIds,
    ...(f.linked ? { linked: f.linked } : {}),
    ...(f.subject !== undefined ? { subject: f.subject } : {}),
    message: f.message,
  };
}

function openEndFindingsOf(model: ModelState, ids?: readonly ElementId[]): PolicyFindingInput[] {
  const filter = ids !== undefined ? { ids } : {};
  return withDefaultModelStatePacks(model, () =>
    openEndsOf(model.elements, filter).map((end): PolicyFindingInput => ({
      id: `connector-open-end:${end.elementId}|subject:${end.port}`,
      rule: "connector-open-end",
      ruleVersion: "1",
      sourceKind: "lint_rule",
      severity: "error",
      elementIds: [end.elementId],
      subject: end.port,
      message: `${end.elementName} has an unconnected ${end.domain} end (${end.label || end.port}).`,
    })),
  );
}

function validationFindingsOf(model: ModelState, scopeSet: ReadonlySet<string> | null): PolicyFindingInput[] {
  const out: PolicyFindingInput[] = [];
  withDefaultModelStatePacks(model, () => {
    for (const issue of finish(validateModelSteps(model))) {
      if (scopeSet && !issue.elementIds.some((id) => scopeSet.has(id))) continue;
      const sorted = [...new Set(issue.elementIds)].sort();
      out.push({
        id: `validation:${issue.code}:${sorted.join("|")}`,
        rule: issue.code,
        ruleVersion: "1",
        sourceKind: "validation",
        severity: "error",
        elementIds: sorted,
        message: issue.message,
      });
    }
    for (const v of evaluateRoutingZones(model).violations) {
      if (scopeSet && !v.elementIds.some((id) => scopeSet.has(id))) continue;
      const sorted = [...new Set(v.elementIds)].sort();
      out.push({
        id: `routing-zone:${v.code}:${sorted.join("|")}`,
        rule: v.code,
        ruleVersion: "1",
        sourceKind: "validation",
        severity: v.severity,
        elementIds: sorted,
        message: v.message,
      });
    }
  });
  return out;
}

/** Find linked reference files declared by model elements (e.g. linked-wall mounts) that are not present in `linked`. */
function missingDeclaredLinkIds(model: ModelState, linked: readonly LinkedModelIndex[]): string[] {
  const loaded = new Set<string>();
  for (const l of linked) {
    loaded.add(l.modelId);
    if (l.linkId) loaded.add(l.linkId);
  }
  const missing = new Set<string>();
  for (const part of elementsOfKind(model.elements, "part")) {
    if (!isLiveElement(part)) continue;
    if (part.host?.kind === "linked_wall_face") {
      const refId = part.host.linkedModelId;
      if (refId && !loaded.has(refId)) missing.add(refId);
    }
  }
  return [...missing].sort();
}

const NON_LINT_REQUIRED_RULES = new Set(["*", "connector-open-end"]);

function collectModelFindings(
  model: ModelState,
  engine: LintEngine,
  config: LintConfig,
  ids: readonly ElementId[] | null,
  opts: {
    readonly onlyRules?: readonly string[];
    readonly linkedGap?: LinkedGap;
    readonly linkedUnread?: readonly string[];
    readonly partialSlice?: boolean;
    readonly includeConnectivity: boolean;
    readonly includeValidation: boolean;
  },
): { readonly findings: PolicyFindingInput[]; readonly notChecked: UnknownEvidence[] } {
  const findings: PolicyFindingInput[] = [];
  const notChecked: UnknownEvidence[] = [];
  const runIds = ids === null ? undefined : ids;
  if (runIds === undefined || runIds.length > 0) {
    const raw = engine.check({
      config,
      ...(runIds !== undefined ? { ids: runIds } : {}),
      ...(opts.onlyRules !== undefined ? { onlyRules: opts.onlyRules } : {}),
      includeAccepted: true,
      ...(opts.linkedGap !== undefined ? { linkedGap: opts.linkedGap } : {}),
      ...(opts.linkedUnread !== undefined ? { linkedUnread: opts.linkedUnread } : {}),
      ...(opts.partialSlice !== undefined ? { partial: opts.partialSlice } : {}),
    });
    for (const f of raw) {
      if (isNotChecked(f)) {
        notChecked.push({
          kind: "evaluator_failed",
          subject: f.rule,
          rule: f.rule,
          elementIds: [...f.elementIds],
          reason: f.message,
        });
      } else {
        findings.push(lintFindingToPolicyInput(f));
      }
    }
  }
  if (opts.includeConnectivity) {
    if (runIds === undefined) {
      findings.push(...openEndFindingsOf(model));
    } else if (runIds.length > 0) {
      const liveIds = runIds.filter((id) => isLiveElement(model.elements[id]));
      if (liveIds.length > 0) findings.push(...openEndFindingsOf(model, liveIds));
    }
  }
  if (opts.includeValidation) {
    const scopeSet = runIds === undefined ? null : new Set<string>(runIds);
    if (scopeSet === null || scopeSet.size > 0) {
      findings.push(...validationFindingsOf(model, scopeSet));
    }
  }
  return { findings, notChecked };
}

/**
 * The stairs and cabinets a change runs through, for each required rule that has no solid for them (`RuleDef.noSolid`).
 * One that only the baseline meets is left out, unless the policy wants the baseline clean too.
 */
function noSolidUnknowns(input: CrossTradeFeasibilityInput, policy: ResolvedCheckpointPolicy, impact: FeasibilityImpact, ran: ReadonlySet<string>): UnknownEvidence[] {
  const { baseline, candidate } = input;
  return withDefaultModelStatePacks(candidate, () => {
    const rules = activeLintRules().filter((r) => r.noSolid && ran.has(r.id) && policy.requiredChecks.some((c) => c.id === "*" || c.id === r.id));
    const inTheWay = rules.flatMap((rule) => recordsOfKinds(candidate.elements, rule.noSolid?.kinds ?? []).flatMap((el) => {
      const noun = isLiveElement(el) ? rule.noSolid?.noun(candidate, el) : null;
      return noun ? [{ rule, el, noun }] : [];
    }));
    if (inTheWay.length === 0) return [];
    const live = (ids: Iterable<string>): string[] => [...ids].filter((id) => isLiveElement(candidate.elements[id]));
    const moved = (id: string) => obstacleBodyChanged(baseline, candidate, id);
    const clean = policy.baselinePolicy === "require_clean";
    // The impact lists leave out a stair that only its levels move, so each one here is compared itself.
    const obstacles = inTheWay.map(({ el }) => el.id);
    const changed = new Set(clean
      ? input.scope === "all" ? live(elementKeys(candidate.elements)) : [...live(impact.allImpactedIds), ...obstacles.filter(moved)]
      : live(new Set([...impact.directIds, ...impact.indirectIds, ...impact.typedIds, ...obstacles])).filter(moved));
    if (changed.size === 0) return [];
    const nearChanged = clashObstaclesNear(candidate, changed, 0);
    // A stair or a cabinet that is itself new or moved can meet anything, changed or not.
    // Do not enumerate every record for an edit that moved no obstacles.
    const nearAny = obstacles.some(id => changed.has(id)) ? clashObstaclesNear(candidate, new Set(elementKeys(candidate.elements)), 0) : nearChanged;
    return inTheWay.filter(({ el }) => (changed.has(el.id) ? nearAny : nearChanged)(el)).map(({ rule, el, noun }): UnknownEvidence => ({
      kind: "unverified_geometry",
      subject: el.id,
      rule: rule.id,
      elementIds: [el.id],
      reason: `Something may run through the ${noun} ${elementName(candidate.elements, el)}, which has no clash solid, so "${rule.id}" can't tell whether they hit. Look at it in 3D or a section.`,
    }));
  });
}

const baselineEngineCache = new WeakMap<ModelState, { readonly linkedKey: string; readonly packs: unknown; readonly epoch: string; readonly engine: LintEngine }>();

function linkedCacheKey(linked: readonly LinkedModelIndex[]): string {
  return linked.map((l) => `${l.modelId}:${l.versionId ?? ""}:${l.partlyRead ? "p" : "f"}:${l.elements.length}`).join("|");
}

function getBaselineEngine(baseline: ModelState, linked: readonly LinkedModelIndex[]): LintEngine {
  const packs = activePackSet();
  const epoch = withDefaultModelStatePacks(baseline, partGeometryEpoch);
  const key = linkedCacheKey(linked);
  const hit = baselineEngineCache.get(baseline);
  if (hit && hit.linkedKey === key && hit.packs === packs && hit.epoch === epoch) return hit.engine;
  const engine = new LintEngine();
  engine.build(baseline, linked);
  baselineEngineCache.set(baseline, { linkedKey: key, packs, epoch, engine });
  return engine;
}

/**
 * Evaluate cross-trade feasibility at a coordinated checkpoint between
 * `baseline` and `candidate`.
 */
export function evaluateCheckpointFeasibility(input: CrossTradeFeasibilityInput): CrossTradeFeasibilityReport {
  const policy = resolveCheckpointPolicy(input.policy);
  const linked = input.linked ?? [];
  const includeConnectivity = input.includeConnectivity ?? true;
  const includeValidation = input.includeValidation ?? true;

  // Skip document/sheet-rendering rules during physical feasibility checks unless
  // explicitly required by the checkpoint policy, so large multi-sheet models
  // never spend seconds rendering every drawing sheet on a routing check.
  const requiredIds = new Set(policy.requiredChecks.map((r) => r.id));
  const config = readLintConfig({
    ruleset: "issue",
    include_linked: true,
    ...(input.config ?? {}),
  });
  const onlyRules = withDefaultModelStatePacks(input.candidate, () =>
    activeLintRules()
      .filter((r) => r.scope !== "document" || requiredIds.has(r.id))
      .map((r) => r.id),
  );

  const directDiff = diffModelIds(input.baseline, input.candidate, input.touchedIds);
  const baselineEngine = getBaselineEngine(input.baseline, linked);
  let candidateEngine: LintEngine;
  if (input.baseline === input.candidate) {
    candidateEngine = baselineEngine;
  } else {
    candidateEngine = new LintEngine();
    finish(candidateEngine.buildSteps(input.candidate, linked, { engine: baselineEngine, changedIds: new Set(directDiff) }));
  }

  const marginMm = Math.max(config.soft_clearance_in, config.structure_clearance_in) * 25.4 + 150;
  const impact = discoverFeasibilityImpact(
    input.baseline,
    input.candidate,
    baselineEngine,
    candidateEngine,
    directDiff,
    marginMm,
  );

  const lockCheck = validateEditLockPolicy(input.baseline, input.candidate, policy.editLocks, impact.directIds);
  const checkIds: readonly ElementId[] | null = input.scope === "all" ? null : impact.allImpactedIds;

  const baselineRun = collectModelFindings(input.baseline, baselineEngine, config, checkIds, {
    onlyRules,
    linkedGap: input.linkedGap,
    linkedUnread: input.linkedUnread,
    partialSlice: input.partialSlice,
    includeConnectivity,
    includeValidation,
  });
  const candidateRun = input.baseline === input.candidate
    ? baselineRun
    : collectModelFindings(input.candidate, candidateEngine, config, checkIds, {
        onlyRules,
        linkedGap: input.linkedGap,
        linkedUnread: input.linkedUnread,
        partialSlice: input.partialSlice,
        includeConnectivity,
        includeValidation,
      });

  const unknowns: UnknownEvidence[] = [...candidateRun.notChecked];

  // 1. Missing, unread, excluded or partly-read linked references produce explicit unknown evidence.
  if (policy.requireLinksReadable) {
    const unreadNames = new Set<string>(input.linkedUnread ?? []);
    for (const l of linked) if (l.partlyRead) unreadNames.add(l.label || l.modelId);
    for (const missingId of missingDeclaredLinkIds(input.candidate, linked)) unreadNames.add(missingId);

    if (input.linkedGap === "left_out" || (!config.include_linked && linked.length > 0)) {
      unknowns.push({
        kind: "missing_link",
        subject: "linked_models",
        elementIds: [],
        reason: "Linked reference models were excluded from checks (include_linked is false), so cross-model clearances remain unverified.",
      });
    } else if (input.linkedGap === "not_read" || unreadNames.size > 0) {
      const names = [...unreadNames].sort();
      unknowns.push({
        kind: "missing_link",
        subject: names.length > 0 ? names.join(", ") : "linked_models",
        elementIds: [],
        reason: names.length > 0
          ? `Required linked reference model(s) could not be read: ${names.join(", ")}.`
          : "One or more linked reference models could not be read; feasibility cannot pass without link evidence.",
      });
    }
  }

  // 2. Partial model slices produce explicit unknown evidence.
  if (policy.requireCompleteSlice && input.partialSlice) {
    unknowns.push({
      kind: "incomplete_slice",
      subject: "model_slice",
      elementIds: [],
      reason: "Model slice is incomplete; hidden elements or decisions outside the slice cannot be verified.",
    });
  }

  // 3. Unreadable solids on impacted elements produce explicit unknown evidence.
  const impactedSet = checkIds === null ? null : new Set<string>(checkIds);
  for (const [elId, err] of candidateEngine.unreadBodies()) {
    if (impactedSet && !impactedSet.has(elId)) continue;
    const msg = err instanceof Error ? err.message : String(err);
    unknowns.push({
      kind: "unverified_geometry",
      subject: elId,
      elementIds: [elId],
      reason: `Geometry for element ${elId} could not be read (${msg}); clearance is unverified.`,
    });
  }

  // 4. Required explicit lint rules that are disabled or unavailable produce explicit unknown evidence.
  const availability = candidateEngine.availability(config, { partial: input.partialSlice });
  const availByRule = new Map(availability.map((a) => [a.rule, a]));
  const rulesEvaluated = availability.filter((a) => a.available).map((a) => a.rule);
  unknowns.push(...noSolidUnknowns(input, policy, impact, new Set(rulesEvaluated)));
  if (includeConnectivity) rulesEvaluated.push("connector-open-end");

  for (const req of policy.requiredChecks) {
    if (NON_LINT_REQUIRED_RULES.has(req.id)) continue;
    const info = availByRule.get(req.id);
    if (!info) {
      unknowns.push({
        kind: "evaluator_unavailable",
        subject: req.id,
        rule: req.id,
        elementIds: [],
        reason: `Required check rule "${req.id}" is disabled or not registered in the active ruleset.`,
      });
    } else if (info.notChecked) {
      unknowns.push({
        kind: "evaluator_unavailable",
        subject: req.id,
        rule: req.id,
        elementIds: [...info.notChecked.elementIds],
        reason: `Required check rule "${req.id}" could not verify all elements: ${info.notChecked.message}.`,
      });
    }
  }

  const report = evaluateCheckpointPolicy({
    baselineModel: input.baseline,
    candidateModel: input.candidate,
    policy,
    baselineFindings: baselineRun.findings,
    candidateFindings: candidateRun.findings,
    unknowns,
    touchedIds: impact.directIds,
    lockCheck,
  });

  return {
    ...report,
    impact,
    rulesEvaluated: [...new Set(rulesEvaluated)].sort(),
  };
}

/**
 * Execute an ordered edit sequence from `baseline`:
 * - Enforces direct and indirect edit locks immediately at every step.
 * - Defers required outcome checks (such as open-end connectivity and
 *   clearances) to coordinated checkpoints so a disconnected register can be
 *   moved and rerouted cleanly within the sequence before final verification.
 */
export function runCheckpointSequence(
  baseline: ModelState,
  commands: readonly Command[],
  policyInput: CheckpointPolicy | ResolvedCheckpointPolicy,
  options: CheckpointSequenceOptions = {},
): CheckpointSequenceReport {
  const policy = resolveCheckpointPolicy(policyInput);
  const allowUpgrades = options.allowUpgrades ?? true;
  const intermediateSet = new Set(options.intermediateCheckpoints ?? []);
  const stepResults: CheckpointSequenceStepResult[] = [];
  const intermediateReports: CrossTradeFeasibilityReport[] = [];
  const allDirectTouched = new Set<ElementId>();

  let current = baseline;
  let failedAtStep: number | null = null;
  let failedLockCheck: ReturnType<typeof validateEditLockPolicy> | null = null;
  let failedStepError: { readonly code: string; readonly message: string; readonly elementIds: readonly ElementId[] } | null = null;

  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i] as Command;
    const res = allowUpgrades
      ? withUpgradePolicy(() => true, () => executeCommand(current, cmd, options.commandContext))
      : executeCommand(current, cmd, options.commandContext);

    if (!res.ok) {
      failedAtStep = i;
      failedStepError = res.error;
      stepResults.push({
        stepIndex: i,
        commandType: cmd.type,
        ok: false,
        touchedIds: [...res.error.elementIds],
        refusalCode: res.error.code,
        refusalMessage: res.error.message,
      });
      break;
    }

    const stepTouched = directTouchedIdsOf(res);
    const stepLocks = validateEditLockPolicy(current, res.model, policy.editLocks, stepTouched);
    if (stepLocks.status === "fail") {
      failedAtStep = i;
      failedLockCheck = stepLocks;
      stepResults.push({
        stepIndex: i,
        commandType: cmd.type,
        ok: false,
        touchedIds: [...stepTouched],
        refusalCode: "locked",
        refusalMessage: stepLocks.violations[0]?.message ?? "Edit lock violated.",
        lockViolations: stepLocks.violations.length,
      });
      break;
    }

    for (const id of stepTouched) allDirectTouched.add(id);
    current = res.model;
    stepResults.push({
      stepIndex: i,
      commandType: cmd.type,
      ok: true,
      touchedIds: [...stepTouched],
    });

    if (intermediateSet.has(i) && i < commands.length - 1) {
      intermediateReports.push(
        evaluateCheckpointFeasibility({
          baseline,
          candidate: current,
          policy: { ...policy, checkpointId: `${policy.checkpointId}:step-${i}` },
          touchedIds: [...allDirectTouched],
          linked: options.linked,
          linkedGap: options.linkedGap,
          linkedUnread: options.linkedUnread,
          partialSlice: options.partialSlice,
          config: options.config,
          scope: options.scope,
          includeConnectivity: options.includeConnectivity,
          includeValidation: options.includeValidation,
        }),
      );
    }
  }

  // If a step was refused by a kernel lock or policy lock, return a failing report preserving full lock provenance.
  if (failedAtStep !== null) {
    const baseReport = evaluateCheckpointFeasibility({
      baseline,
      candidate: current,
      policy,
      touchedIds: [...allDirectTouched],
      linked: options.linked,
      linkedGap: options.linkedGap,
      linkedUnread: options.linkedUnread,
      partialSlice: options.partialSlice,
      config: options.config,
      scope: options.scope,
      includeConnectivity: options.includeConnectivity,
      includeValidation: options.includeValidation,
    });
    const lockCheck = failedLockCheck ?? {
      ...baseReport.lockCheck,
      status: "fail" as const,
      violations: [
        ...baseReport.lockCheck.violations,
        ...(failedStepError
          ? [{
              protectedElementId: failedStepError.elementIds[0] ?? asElementId("unknown"),
              triggerElementId: failedStepError.elementIds[1] ?? failedStepError.elementIds[0] ?? asElementId("unknown"),
              writeKind: (failedStepError.elementIds.length > 1 ? "indirect" : "direct") as "direct" | "indirect",
              lockSource: "element_lock" as const,
              scopeId: "model",
              inherited: true,
              reason: failedStepError.message,
              message: failedStepError.message,
            }]
          : []),
      ],
    };
    const lockViolations = lockCheck.violations.length;
    return {
      ...baseReport,
      verdict: "fail",
      lockCheck,
      counts: { ...baseReport.counts, lockViolations },
      summary: `Edit sequence stopped at step ${failedAtStep} (${stepResults[stepResults.length - 1]?.commandType ?? "command"}): ${stepResults[stepResults.length - 1]?.refusalMessage ?? "refused"}.`,
      stepsExecuted: stepResults.length,
      failedAtStep,
      stepResults,
      intermediateReports,
      candidateModel: current,
    };
  }

  const finalReport = evaluateCheckpointFeasibility({
    baseline,
    candidate: current,
    policy,
    touchedIds: [...allDirectTouched],
    linked: options.linked,
    linkedGap: options.linkedGap,
    linkedUnread: options.linkedUnread,
    partialSlice: options.partialSlice,
    config: options.config,
    scope: options.scope,
    includeConnectivity: options.includeConnectivity,
    includeValidation: options.includeValidation,
  });

  return {
    ...finalReport,
    stepsExecuted: stepResults.length,
    failedAtStep: null,
    stepResults,
    intermediateReports,
    candidateModel: current,
  };
}
