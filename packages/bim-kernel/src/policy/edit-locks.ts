// SPDX-License-Identifier: Apache-2.0
import type { AuthorRef } from "../authorship/types";
import { elementViewCategory } from "../categories/element";
import { coreElementName, isCoreElement } from "../elements/feature";
import { lockStateWords } from "../elements/lock-words";
import { lockOf } from "../elements/read";
import { groupOf, isOrganized, organizationOf, type Organization } from "../organization/model";
import { elementKeys } from "../store";
import { asElementId, type BimElement, type ElementId, type ModelState } from "../types";
import { discoverIndirectWrites, type IndirectWrite, type IndirectWriteVia } from "./indirect-writes";

export { discoverIndirectWrites, type IndirectWrite, type IndirectWriteVia } from "./indirect-writes";

/**
 * Trade-neutral inherited edit-lock policy and indirect write validation.
 *
 * A write to one record can mutate protected instances indirectly:
 * - editing or removing a shared `part_type` mutates every placed `part` of that type;
 * - editing or removing a shared `element_type` mutates every typed instance of that type;
 * - shifting a `level`'s elevation or removing it moves every element hosted on that level;
 * - changing or removing a `mep_system` mutates every segment and fitting in that system;
 * - moving, resizing or removing a host mutates its hosted openings, mounted parts,
 *   cast-in parts, supported-run attachments and anchored components.
 *
 * Parent policy scopes inherit downward to child scopes. A child may add locks
 * or narrow the editable scope, never weaken an inherited lock or widen an
 * inherited editable scope. Only a person may grant a traceable exception.
 */

// ---------------------------------------------------------------------------
// Inherited edit-lock policy contracts

/** Selects a set of model elements by explicit id, group, category, discipline, kind, level or system. */
export interface EditLockSelector {
  readonly elementIds?: readonly string[];
  readonly groupIds?: readonly string[];
  readonly categories?: readonly string[];
  readonly disciplines?: readonly string[];
  readonly kinds?: readonly string[];
  readonly levelIds?: readonly string[];
  readonly systemIds?: readonly string[];
}

/** One lock rule owned by a scope (or inherited from an ancestor scope). */
export interface EditLockEntry {
  readonly id: string;
  readonly selector: EditLockSelector;
  readonly reason: string;
  readonly lockedBy?: string;
}

/** Resolved lock rule with inheritance provenance. */
export interface ResolvedEditLockEntry extends EditLockEntry {
  readonly originScopeId: string;
  readonly inherited: boolean;
}

/**
 * An explicitly authorized exception to a lock rule. Only a person
 * (`by.kind === "person"`) with a non-empty reason may grant one; an agent
 * exception is rejected and recorded as rejected evidence.
 */
export interface AuthorizedLockException {
  readonly id: string;
  readonly lockId: string;
  readonly elementIds: readonly string[];
  readonly reason: string;
  readonly by: AuthorRef;
  readonly at: string;
  readonly inheritToChildren?: boolean;
}

export interface EditLockPolicy {
  readonly scopeId: string;
  readonly parent?: EditLockPolicy;
  readonly locks?: readonly EditLockEntry[];
  /** Optional allow-list: only matching existing elements may be edited. Children can only narrow. */
  readonly editableScope?: EditLockSelector;
  readonly exceptions?: readonly AuthorizedLockException[];
  /** Also enforce model-native `element.locked` and organization locks. Default true. */
  readonly enforceModelLocks?: boolean;
}

export interface ResolvedEditLockPolicy {
  readonly scopeId: string;
  readonly inheritedFrom: readonly string[];
  readonly locks: readonly ResolvedEditLockEntry[];
  readonly editableScope?: EditLockSelector;
  readonly exceptions: readonly AuthorizedLockException[];
  readonly enforceModelLocks: boolean;
}

export type EditLockSource =
  | "element_lock"
  | "organization_element"
  | "organization_group"
  | "organization_category"
  | "policy_lock"
  | "outside_editable_scope";

export interface EditLockViolation {
  readonly protectedElementId: ElementId;
  readonly triggerElementId: ElementId;
  readonly writeKind: "direct" | "indirect";
  readonly via?: IndirectWriteVia;
  readonly lockSource: EditLockSource;
  readonly lockId?: string;
  readonly scopeId: string;
  readonly inherited: boolean;
  readonly reason: string;
  readonly lockedBy?: string;
  readonly message: string;
}

export interface AppliedLockException {
  readonly exceptionId: string;
  readonly lockId: string;
  readonly protectedElementId: ElementId;
  readonly triggerElementId: ElementId;
  readonly writeKind: "direct" | "indirect";
  readonly via?: IndirectWriteVia;
  readonly reason: string;
  readonly by: AuthorRef;
  readonly at: string;
}

export interface RejectedLockException {
  readonly exceptionId: string;
  readonly lockId: string;
  readonly protectedElementId: ElementId;
  readonly reason: string;
  readonly by: AuthorRef;
  readonly refusal: string;
}

export interface EditLockEvaluation {
  readonly status: "pass" | "fail";
  readonly scopeId: string;
  readonly inheritedFrom: readonly string[];
  readonly directTouchedIds: readonly ElementId[];
  readonly indirectWrites: readonly IndirectWrite[];
  readonly violations: readonly EditLockViolation[];
  readonly appliedExceptions: readonly AppliedLockException[];
  readonly rejectedExceptions: readonly RejectedLockException[];
}

function uniqueSorted(values: readonly string[] | undefined): readonly string[] | undefined {
  if (!values) return undefined;
  return [...new Set(values)].sort();
}

function normalizeSelector(selector: EditLockSelector): EditLockSelector {
  return {
    ...(selector.elementIds ? { elementIds: uniqueSorted(selector.elementIds) } : {}),
    ...(selector.groupIds ? { groupIds: uniqueSorted(selector.groupIds) } : {}),
    ...(selector.categories ? { categories: uniqueSorted(selector.categories) } : {}),
    ...(selector.disciplines ? { disciplines: uniqueSorted(selector.disciplines) } : {}),
    ...(selector.kinds ? { kinds: uniqueSorted(selector.kinds) } : {}),
    ...(selector.levelIds ? { levelIds: uniqueSorted(selector.levelIds) } : {}),
    ...(selector.systemIds ? { systemIds: uniqueSorted(selector.systemIds) } : {}),
  };
}

function intersectList(parent: readonly string[] | undefined, child: readonly string[] | undefined): readonly string[] | undefined {
  if (parent === undefined) return uniqueSorted(child);
  if (child === undefined) return uniqueSorted(parent);
  const childSet = new Set(child);
  return [...new Set(parent.filter((x) => childSet.has(x)))].sort();
}

function narrowEditableScope(parent: EditLockSelector | undefined, child: EditLockSelector | undefined): EditLockSelector | undefined {
  if (!parent) return child ? normalizeSelector(child) : undefined;
  if (!child) return normalizeSelector(parent);
  const out: {
    elementIds?: readonly string[];
    groupIds?: readonly string[];
    categories?: readonly string[];
    disciplines?: readonly string[];
    kinds?: readonly string[];
    levelIds?: readonly string[];
    systemIds?: readonly string[];
  } = {};
  const elementIds = intersectList(parent.elementIds, child.elementIds);
  const groupIds = intersectList(parent.groupIds, child.groupIds);
  const categories = intersectList(parent.categories, child.categories);
  const disciplines = intersectList(parent.disciplines, child.disciplines);
  const kinds = intersectList(parent.kinds, child.kinds);
  const levelIds = intersectList(parent.levelIds, child.levelIds);
  const systemIds = intersectList(parent.systemIds, child.systemIds);
  if (elementIds !== undefined) out.elementIds = elementIds;
  if (groupIds !== undefined) out.groupIds = groupIds;
  if (categories !== undefined) out.categories = categories;
  if (disciplines !== undefined) out.disciplines = disciplines;
  if (kinds !== undefined) out.kinds = kinds;
  if (levelIds !== undefined) out.levelIds = levelIds;
  if (systemIds !== undefined) out.systemIds = systemIds;
  return out;
}

function isResolvedEditLockPolicy(policy: EditLockPolicy | ResolvedEditLockPolicy): policy is ResolvedEditLockPolicy {
  return "inheritedFrom" in policy && Array.isArray(policy.inheritedFrom);
}

/** Resolve a policy and its full ancestor chain into a flat, deterministic inherited policy. */
export function resolveEditLockPolicy(policy: EditLockPolicy | ResolvedEditLockPolicy, seen: ReadonlySet<string> = new Set()): ResolvedEditLockPolicy {
  if (isResolvedEditLockPolicy(policy)) return policy;
  if (seen.has(policy.scopeId)) {
    throw new Error(`Circular edit-lock policy inheritance detected at scope "${policy.scopeId}".`);
  }
  const nextSeen = new Set(seen);
  nextSeen.add(policy.scopeId);
  const parentResolved = policy.parent ? resolveEditLockPolicy(policy.parent, nextSeen) : null;
  const inheritedLocks: ResolvedEditLockEntry[] = parentResolved
    ? parentResolved.locks.map((l) => ({ ...l, inherited: true }))
    : [];
  const ownLocks: ResolvedEditLockEntry[] = (policy.locks ?? []).map((l) => ({
    ...l,
    selector: normalizeSelector(l.selector),
    originScopeId: policy.scopeId,
    inherited: false,
  }));
  const inheritedExceptions = parentResolved
    ? parentResolved.exceptions.filter((e) => e.inheritToChildren === true)
    : [];
  const editableScope = narrowEditableScope(parentResolved?.editableScope, policy.editableScope);
  return {
    scopeId: policy.scopeId,
    inheritedFrom: parentResolved ? [...parentResolved.inheritedFrom, parentResolved.scopeId] : [],
    locks: [...inheritedLocks, ...ownLocks],
    ...(editableScope ? { editableScope } : {}),
    exceptions: [...inheritedExceptions, ...(policy.exceptions ?? [])],
    enforceModelLocks: parentResolved
      ? (parentResolved.enforceModelLocks || (policy.enforceModelLocks ?? true))
      : (policy.enforceModelLocks ?? true),
  };
}

/**
 * Derive a child edit-lock policy from a parent policy.
 * The child inherits every parent lock, can only add new locks, and can only
 * narrow (never widen) the parent's editable scope.
 */
export function inheritEditLockPolicy(
  parent: EditLockPolicy | ResolvedEditLockPolicy,
  child: Omit<EditLockPolicy, "parent">,
): ResolvedEditLockPolicy {
  const parentResolved = resolveEditLockPolicy(parent);
  if (parentResolved.scopeId === child.scopeId || parentResolved.inheritedFrom.includes(child.scopeId)) {
    throw new Error(`Child edit-lock scope "${child.scopeId}" collides with ancestor scope.`);
  }
  const inheritedLocks: ResolvedEditLockEntry[] = parentResolved.locks.map((l) => ({ ...l, inherited: true }));
  const ownLocks: ResolvedEditLockEntry[] = (child.locks ?? []).map((l) => ({
    ...l,
    selector: normalizeSelector(l.selector),
    originScopeId: child.scopeId,
    inherited: false,
  }));
  const editableScope = narrowEditableScope(parentResolved.editableScope, child.editableScope);
  const inheritedExceptions = parentResolved.exceptions.filter((e) => e.inheritToChildren === true);
  return {
    scopeId: child.scopeId,
    inheritedFrom: [...parentResolved.inheritedFrom, parentResolved.scopeId],
    locks: [...inheritedLocks, ...ownLocks],
    ...(editableScope ? { editableScope } : {}),
    exceptions: [...inheritedExceptions, ...(child.exceptions ?? [])],
    enforceModelLocks: parentResolved.enforceModelLocks || (child.enforceModelLocks ?? true),
  };
}

function selectorHasAnyCriteria(s: EditLockSelector): boolean {
  return (
    s.elementIds !== undefined
    || s.groupIds !== undefined
    || s.categories !== undefined
    || s.disciplines !== undefined
    || s.kinds !== undefined
    || s.levelIds !== undefined
    || s.systemIds !== undefined
  );
}

function elementLevelIdOf(el: BimElement): string | undefined {
  if ("levelId" in el && typeof el.levelId === "string") return el.levelId;
  if ("placement" in el && el.placement && typeof el.placement === "object" && "levelId" in el.placement && typeof el.placement.levelId === "string") {
    return el.placement.levelId;
  }
  return undefined;
}

function elementSystemIdOf(el: BimElement): string | undefined {
  if ("systemId" in el && typeof el.systemId === "string") return el.systemId;
  return undefined;
}

function elementMatchesSelector(
  elements: Readonly<Record<string, BimElement>>,
  org: Organization,
  el: BimElement,
  selector: EditLockSelector,
  mode: "lock" | "allow",
): boolean {
  if (!selectorHasAnyCriteria(selector)) return mode === "allow";
  const checks: boolean[] = [];
  if (selector.elementIds !== undefined) checks.push(selector.elementIds.includes(el.id));
  if (selector.kinds !== undefined) checks.push(selector.kinds.includes(el.kind));
  if (selector.groupIds !== undefined) {
    const g = isOrganized(el) ? groupOf(org, el).id : undefined;
    checks.push(g !== undefined && selector.groupIds.includes(g));
  }
  if (selector.categories !== undefined) {
    const cat = isOrganized(el) ? elementViewCategory(elements, el) : null;
    checks.push(cat !== null && selector.categories.includes(cat));
  }
  if (selector.disciplines !== undefined) {
    const disc = el.partition?.discipline;
    checks.push(disc !== undefined && selector.disciplines.includes(disc));
  }
  if (selector.levelIds !== undefined) {
    const lvl = elementLevelIdOf(el);
    checks.push(lvl !== undefined && selector.levelIds.includes(lvl));
  }
  if (selector.systemIds !== undefined) {
    const sys = elementSystemIdOf(el);
    checks.push(sys !== undefined && selector.systemIds.includes(sys));
  }
  // In lock mode, all specified selector fields must match (conjunction within one lock rule).
  // In allow mode, an element is editable if every specified restriction is satisfied.
  return checks.every(Boolean);
}

function elementLabel(el: BimElement): string {
  if (isCoreElement(el)) return coreElementName(el);
  if (el.kind === "part") return el.mark ? `${el.mark} (${el.id})` : `Part ${el.id}`;
  return `${el.kind.replace(/_/g, " ")} ${el.id}`;
}

function diffTouchedIds(before: ModelState, after: ModelState, explicit?: readonly ElementId[]): readonly ElementId[] {
  const out = new Set<ElementId>(explicit ?? []);
  for (const id of elementKeys(after.elements)) {
    if (before.elements[id] !== after.elements[id]) out.add(asElementId(id));
  }
  for (const id of elementKeys(before.elements)) {
    if (!Object.hasOwn(after.elements, id)) out.add(asElementId(id));
  }
  return [...out].sort();
}

function matchException(
  exceptions: readonly AuthorizedLockException[],
  lockId: string,
  protectedElementId: ElementId,
): { readonly accepted?: AuthorizedLockException; readonly rejected: readonly { readonly exception: AuthorizedLockException; readonly refusal: string }[] } {
  const rejected: { readonly exception: AuthorizedLockException; readonly refusal: string }[] = [];
  for (const ex of exceptions) {
    if (ex.lockId !== lockId) continue;
    if (!ex.elementIds.includes(protectedElementId)) continue;
    if (ex.by.kind !== "person") {
      rejected.push({ exception: ex, refusal: "Only a person may authorize a lock exception; agent exceptions are refused." });
      continue;
    }
    if (ex.reason.trim().length < 5) {
      rejected.push({ exception: ex, refusal: "An authorized lock exception requires a non-empty reason." });
      continue;
    }
    return { accepted: ex, rejected };
  }
  return { rejected };
}

/**
 * Validate direct and indirect writes between `before` and `after` against
 * model-native locks and an inherited `EditLockPolicy`.
 */
export function validateEditLockPolicy(
  before: ModelState,
  after: ModelState,
  policy: EditLockPolicy | ResolvedEditLockPolicy,
  explicitTouchedIds?: readonly ElementId[],
): EditLockEvaluation {
  const resolved = resolveEditLockPolicy(policy);
  const directTouchedIds = diffTouchedIds(before, after, explicitTouchedIds);
  const indirectWrites = discoverIndirectWrites(before, after.elements, directTouchedIds);
  const org = organizationOf(before);
  const violations: EditLockViolation[] = [];
  const appliedExceptions: AppliedLockException[] = [];
  const rejectedExceptions: RejectedLockException[] = [];
  const seenRejected = new Set<string>();

  const recordRejected = (ex: AuthorizedLockException, elementId: ElementId, refusal: string) => {
    const key = `${ex.id}|${elementId}`;
    if (seenRejected.has(key)) return;
    seenRejected.add(key);
    rejectedExceptions.push({ exceptionId: ex.id, lockId: ex.lockId, protectedElementId: elementId, reason: ex.reason, by: ex.by, refusal });
  };

  interface CandidateWrite {
    readonly protectedElementId: ElementId;
    readonly triggerElementId: ElementId;
    readonly writeKind: "direct" | "indirect";
    readonly via?: IndirectWriteVia;
    readonly detail?: string;
  }

  const candidates: CandidateWrite[] = [
    ...directTouchedIds.map((id): CandidateWrite => ({ protectedElementId: id, triggerElementId: id, writeKind: "direct" })),
    ...indirectWrites.map((w): CandidateWrite => ({
      protectedElementId: w.protectedElementId,
      triggerElementId: w.triggerElementId,
      writeKind: "indirect",
      via: w.via,
      detail: w.detail,
    })),
  ];

  const writeContext = (c: CandidateWrite, subject: BimElement): string =>
    c.writeKind === "indirect"
      ? `${elementLabel(subject)} (${c.detail ?? `via ${c.via}`}, triggered by ${c.triggerElementId})`
      : elementLabel(subject);

  for (const c of candidates) {
    const prior = before.elements[c.protectedElementId];
    const next = after.elements[c.protectedElementId];
    const subject = prior ?? next;
    if (!subject) continue;
    if (c.writeKind === "direct" && prior === next) continue;

    // 1. Model-native locks (element.locked and organization element/group/category locks)
    if (resolved.enforceModelLocks && prior) {
      const elLock = lockOf(prior);
      if (elLock) {
        const lockId = `model:element_lock:${c.protectedElementId}`;
        const ex = matchException(resolved.exceptions, lockId, c.protectedElementId);
        for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
        if (ex.accepted) {
          appliedExceptions.push({
            exceptionId: ex.accepted.id,
            lockId,
            protectedElementId: c.protectedElementId,
            triggerElementId: c.triggerElementId,
            writeKind: c.writeKind,
            ...(c.via ? { via: c.via } : {}),
            reason: ex.accepted.reason,
            by: ex.accepted.by,
            at: ex.accepted.at,
          });
        } else {
          const why = elLock.lock.reason.trim();
          violations.push({
            protectedElementId: c.protectedElementId,
            triggerElementId: c.triggerElementId,
            writeKind: c.writeKind,
            ...(c.via ? { via: c.via } : {}),
            lockSource: "element_lock",
            lockId,
            scopeId: "model",
            inherited: true,
            reason: why || `Locked as ${lockStateWords(elLock.lock.state)}`,
            ...(elLock.lock.by ? { lockedBy: elLock.lock.by } : {}),
            message: `${writeContext(c, subject)} is locked as ${lockStateWords(elLock.lock.state)}${why ? ` (${why})` : ""}.`,
          });
        }
      }

      if (org.lockedElementIds.has(c.protectedElementId)) {
        const lockId = `model:org_element:${c.protectedElementId}`;
        const ex = matchException(resolved.exceptions, lockId, c.protectedElementId);
        for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
        if (ex.accepted) {
          appliedExceptions.push({
            exceptionId: ex.accepted.id,
            lockId,
            protectedElementId: c.protectedElementId,
            triggerElementId: c.triggerElementId,
            writeKind: c.writeKind,
            ...(c.via ? { via: c.via } : {}),
            reason: ex.accepted.reason,
            by: ex.accepted.by,
            at: ex.accepted.at,
          });
        } else {
          violations.push({
            protectedElementId: c.protectedElementId,
            triggerElementId: c.triggerElementId,
            writeKind: c.writeKind,
            ...(c.via ? { via: c.via } : {}),
            lockSource: "organization_element",
            lockId,
            scopeId: "model",
            inherited: true,
            reason: "Element is locked in model organization",
            message: `${writeContext(c, subject)} is locked in the model.`,
          });
        }
      } else if (isOrganized(prior)) {
        const group = groupOf(org, prior);
        if (group.entry.locked) {
          const lockId = `model:org_group:${group.id}`;
          const ex = matchException(resolved.exceptions, lockId, c.protectedElementId);
          for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
          if (ex.accepted) {
            appliedExceptions.push({
              exceptionId: ex.accepted.id,
              lockId,
              protectedElementId: c.protectedElementId,
              triggerElementId: c.triggerElementId,
              writeKind: c.writeKind,
              ...(c.via ? { via: c.via } : {}),
              reason: ex.accepted.reason,
              by: ex.accepted.by,
              at: ex.accepted.at,
            });
          } else {
            violations.push({
              protectedElementId: c.protectedElementId,
              triggerElementId: c.triggerElementId,
              writeKind: c.writeKind,
              ...(c.via ? { via: c.via } : {}),
              lockSource: "organization_group",
              lockId,
              scopeId: "model",
              inherited: true,
              reason: `Locked group "${group.entry.name}"`,
              message: `${writeContext(c, subject)} is in locked group "${group.entry.name}".`,
            });
          }
        } else if (org.lockedCategories.size > 0) {
          const cat = elementViewCategory(before.elements, prior);
          if (cat && org.lockedCategories.has(cat)) {
            const lockId = `model:org_category:${cat}`;
            const ex = matchException(resolved.exceptions, lockId, c.protectedElementId);
            for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
            if (ex.accepted) {
              appliedExceptions.push({
                exceptionId: ex.accepted.id,
                lockId,
                protectedElementId: c.protectedElementId,
                triggerElementId: c.triggerElementId,
                writeKind: c.writeKind,
                ...(c.via ? { via: c.via } : {}),
                reason: ex.accepted.reason,
                by: ex.accepted.by,
                at: ex.accepted.at,
              });
            } else {
              violations.push({
                protectedElementId: c.protectedElementId,
                triggerElementId: c.triggerElementId,
                writeKind: c.writeKind,
                ...(c.via ? { via: c.via } : {}),
                lockSource: "organization_category",
                lockId,
                scopeId: "model",
                inherited: true,
                reason: `Locked category "${cat}"`,
                message: `${writeContext(c, subject)} is in locked category "${cat}".`,
              });
            }
          }
        }
      }
    }

    // 2. Policy locks (inherited from parent scopes + own locks)
    const refElements = prior ? before.elements : after.elements;
    for (const lock of resolved.locks) {
      if (!elementMatchesSelector(refElements, org, subject, lock.selector, "lock")) continue;
      const ex = matchException(resolved.exceptions, lock.id, c.protectedElementId);
      for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
      if (ex.accepted) {
        appliedExceptions.push({
          exceptionId: ex.accepted.id,
          lockId: lock.id,
          protectedElementId: c.protectedElementId,
          triggerElementId: c.triggerElementId,
          writeKind: c.writeKind,
          ...(c.via ? { via: c.via } : {}),
          reason: ex.accepted.reason,
          by: ex.accepted.by,
          at: ex.accepted.at,
        });
        continue;
      }
      const origin = lock.inherited ? `inherited from "${lock.originScopeId}"` : `in scope "${lock.originScopeId}"`;
      violations.push({
        protectedElementId: c.protectedElementId,
        triggerElementId: c.triggerElementId,
        writeKind: c.writeKind,
        ...(c.via ? { via: c.via } : {}),
        lockSource: "policy_lock",
        lockId: lock.id,
        scopeId: lock.originScopeId,
        inherited: lock.inherited,
        reason: lock.reason,
        ...(lock.lockedBy ? { lockedBy: lock.lockedBy } : {}),
        message: `${writeContext(c, subject)} is protected by edit lock "${lock.id}" (${origin}): ${lock.reason}.`,
      });
    }

    // 3. Narrowed editable scope check for mutations to existing elements
    if (resolved.editableScope && prior && !elementMatchesSelector(before.elements, org, prior, resolved.editableScope, "allow")) {
      const lockId = `scope:editable:${resolved.scopeId}`;
      const ex = matchException(resolved.exceptions, lockId, c.protectedElementId);
      for (const r of ex.rejected) recordRejected(r.exception, c.protectedElementId, r.refusal);
      if (ex.accepted) {
        appliedExceptions.push({
          exceptionId: ex.accepted.id,
          lockId,
          protectedElementId: c.protectedElementId,
          triggerElementId: c.triggerElementId,
          writeKind: c.writeKind,
          ...(c.via ? { via: c.via } : {}),
          reason: ex.accepted.reason,
          by: ex.accepted.by,
          at: ex.accepted.at,
        });
      } else {
        violations.push({
          protectedElementId: c.protectedElementId,
          triggerElementId: c.triggerElementId,
          writeKind: c.writeKind,
          ...(c.via ? { via: c.via } : {}),
          lockSource: "outside_editable_scope",
          lockId,
          scopeId: resolved.scopeId,
          inherited: resolved.inheritedFrom.length > 0,
          reason: `Outside editable scope of "${resolved.scopeId}"`,
          message: `${writeContext(c, subject)} is outside the editable scope of "${resolved.scopeId}".`,
        });
      }
    }
  }

  return {
    status: violations.length > 0 ? "fail" : "pass",
    scopeId: resolved.scopeId,
    inheritedFrom: resolved.inheritedFrom,
    directTouchedIds,
    indirectWrites,
    violations,
    appliedExceptions,
    rejectedExceptions,
  };
}
