import { elementClass } from "../categories/element";
import { activeCategoryRegistry } from "../categories/registry";
import { liveTypeMemberIds } from "../elements/types";
import { readLeadTime, type BillLeadTime } from "../qto/product-values";
import { isLiveElement, readonlyElementValues } from "../store";
import type { BimElement } from "../types";
import { divergencesIn, submittalsIn } from "./records";
import { labelOf, live, text, typeIdOf } from "./selection";
import { SUBMITTAL_KIND, SUBMITTAL_REVIEW_LABELS, type DesignBasisRef, type SubmittalElement, type SubmittalItem, type SubmittalReviewState } from "./types";

/**
 * Submittal coverage (#2303): start from what should be submitted and ask
 * which of it no submittal names, which submittal items name nothing in the
 * design, which items still wait for a review, and which items a reviewer
 * sent back that the next revision left out. Reads only; it never sets or
 * suggests a review state.
 *
 * - **Covered means named, not approved.** A type, element or requirement
 *   counts as submitted when a current submittal or one of its items names
 *   it, whatever the review says. The review states are listed beside it.
 * - **An approved substitution counts.** When only a divergence names it,
 *   it reads `covered: "divergence"`.
 * - **Revisions are records linked by `supersedes`.** A resubmittal is a new
 *   submittal record whose `links` name the earlier one with the relation
 *   `supersedes`. An item on an earlier revision stays in force until a later
 *   revision of the same chain has an item for the same design basis, matched
 *   by the most specific reference the earlier item has (elements, then
 *   types, then requirements). So an approved item nobody resent keeps its
 *   approval, a resent item reads its new review (it never inherits the old
 *   one), and a sent-back item nobody resent is dropped. A match on a shared
 *   type or requirement alone is listed for a person to check.
 * - **A requirement is met only by a submittal that names the key itself**,
 *   not by one that names an element meeting it.
 *
 * Records carry no submission date, so nothing here reports an age.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** What should be submitted. The script states it; nothing is inferred from a specification. Any mix; at least one list. */
export interface SubmittalCoverageScope {
  /** Element or part type ids. */
  readonly typeIds?: readonly string[];
  /** Single elements, read on their own. */
  readonly elementIds?: readonly string[];
  /** Part categories or an element's own category. Elements with a type are read by their type. */
  readonly categories?: readonly string[];
  /** Class ids or any class they extend. Elements with a type are read by their type. */
  readonly classes?: readonly string[];
  /** Requirement keys or requirement ids. Met only by a submittal that names the key. */
  readonly requirementRefs?: readonly string[];
}

/** Optional settings for `submittalCoverage`. */
export interface SubmittalCoverageOptions {
  /**
   * Flag an in-scope entry as long-lead when its stored, sourced lead time
   * (the same value `billOfMaterials` reads) is over this many weeks.
   * Absent: no long-lead threshold is applied (`longLead` stays false).
   */
  readonly longLeadOverWeeks?: number;
}

export type SubmittalCoverageRef = { readonly typeId: string } | { readonly elementId: string } | { readonly requirementRef: string };

/** One current submittal item that names an in-scope entry, with its review state. */
export interface SubmittalCoverageNaming {
  readonly submittalId: string;
  readonly title: string;
  readonly revision: string;
  /** Absent when the submittal as a whole names it and none of its items does. */
  readonly itemId?: string;
  readonly label: string;
  readonly state: SubmittalReviewState;
  /** How it names the entry: the type itself, one of the type's elements, or the requirement key. */
  readonly via: "type" | "element" | "requirement";
}

export interface SubmittalCoverageEntry {
  readonly ref: SubmittalCoverageRef;
  readonly label: string;
  /** The model elements this entry stands for (a type's placed elements; the element itself). */
  readonly elementIds: readonly string[];
  /** Named by a current submittal, or only by an approved substitution, or by nothing. */
  readonly covered: "submittal" | "divergence" | null;
  readonly submittals: readonly SubmittalCoverageNaming[];
  /** Approved substitutions naming it (`divergence` records). */
  readonly divergenceIds: readonly string[];
  /** A naming item is approved or approved as noted, or an approved substitution names it. */
  readonly approved: boolean;
  /** Stored, sourced lead time read from the product type (same source as `billOfMaterials`). Null when absent or unsourced. */
  readonly leadTime: BillLeadTime | null;
  /** True only when `longLeadOverWeeks` was given and `leadTime.weeks > longLeadOverWeeks`. */
  readonly longLead: boolean;
}

export interface SubmittalNotInDesign {
  readonly submittalId: string;
  readonly revision: string;
  /** Absent: the submittal's own `offeredFor`. */
  readonly itemId?: string;
  readonly label: string;
  readonly names: DesignBasisRef;
  /** Element or type ids it names that the model doesn't have. */
  readonly missing: readonly string[];
  readonly why: "not_in_model" | "not_in_scope";
  readonly words: string;
}

export interface SubmittalNotReviewed {
  readonly submittalId: string;
  readonly title: string;
  readonly revision: string;
  readonly itemId: string;
  readonly label: string;
  readonly state: SubmittalReviewState;
}

export interface SubmittalDroppedItem {
  readonly submittalId: string;
  readonly fromRevision: string;
  readonly itemId: string;
  readonly label: string;
  readonly lastState: SubmittalReviewState;
  /** The later revisions of the chain, none of which has an item for the same design basis. */
  readonly laterSubmittalIds: readonly string[];
  /** The newest of them (by revision as written, then id). */
  readonly toRevision: string;
  readonly names: DesignBasisRef;
}

export interface SubmittalResubmittalToCheck {
  readonly submittalId: string;
  readonly fromRevision: string;
  readonly itemId: string;
  readonly laterSubmittalId: string;
  readonly toRevision: string;
  readonly laterItemId: string;
  /** The earlier item names no element, so the match rests on a shared type or requirement alone. */
  readonly matchedBy: "type" | "requirement";
}

export interface SubmittalCoverage {
  readonly totals: { readonly inScope: number; readonly submitted: number; readonly approved: number; readonly open: number; readonly notSubmitted: number };
  /** Every in-scope entry, types first, then elements, then requirements. */
  readonly entries: readonly SubmittalCoverageEntry[];
  readonly notSubmitted: readonly SubmittalCoverageEntry[];
  readonly notInDesign: readonly SubmittalNotInDesign[];
  readonly notReviewed: readonly SubmittalNotReviewed[];
  readonly droppedOnResubmittal: readonly SubmittalDroppedItem[];
  readonly resubmittalsToCheck: readonly SubmittalResubmittalToCheck[];
  /** Submittals a later revision supersedes. Their items count only while no later revision resends them. */
  readonly supersededIds: readonly string[];
  /** Type or element ids the scope names that the model doesn't have. */
  readonly scopeNotInModel: readonly string[];
  /** Threshold used to flag long-lead entries, weeks; null when none was given. */
  readonly longLeadOverWeeks: number | null;
  /** Long-lead in-scope entries with no submittal or approved substitution. */
  readonly longLeadWithoutSubmittal: readonly SubmittalCoverageEntry[];
  /** Long-lead in-scope entries that have a submittal, but none is approved yet. */
  readonly longLeadOpen: readonly SubmittalCoverageEntry[];
}

const APPROVING: ReadonlySet<string> = new Set(["approved", "approved_as_noted"]);
const SENT_BACK: ReadonlySet<string> = new Set(["revise_and_resubmit", "rejected"]);

function categoryOf(elements: Elements, el: BimElement): string | null {
  const typeId = typeIdOf(el);
  const type = typeId ? elements[typeId] : undefined;
  if (type?.kind === "part_type") return isLiveElement(type) ? type.definition.category : null;
  return text((el as { readonly category?: unknown }).category);
}

function stateOf(s: SubmittalElement, item: SubmittalItem | undefined): SubmittalReviewState {
  return item ? item.review?.state ?? "pending" : s.submittal.review.state;
}

function basisOf(s: SubmittalElement, item: SubmittalItem): DesignBasisRef {
  return item.offeredFor ?? s.submittal.offeredFor;
}

/** The earlier submittals a revision names with a `supersedes` link. */
export function supersededTargets(s: SubmittalElement): string[] {
  return (s.submittal.links ?? []).filter((l) => l.relation === "supersedes" && l.target.kind === SUBMITTAL_KIND && !l.target.lineageId).map((l) => l.target.id);
}

function revisionOrder(a: SubmittalElement, b: SubmittalElement): number {
  return a.submittal.revision.localeCompare(b.submittal.revision, undefined, { numeric: true }) || a.id.localeCompare(b.id);
}

function scopeProblem(scope: SubmittalCoverageScope): string | null {
  const lists = [scope.typeIds, scope.elementIds, scope.categories, scope.classes, scope.requirementRefs];
  return lists.some((l) => (l?.length ?? 0) > 0) ? null : "Say what should be submitted: give typeIds, elementIds, categories, classes or requirementRefs";
}

function leadTimeForEntry(elements: Elements, ref: SubmittalCoverageRef): BillLeadTime | null {
  if ("requirementRef" in ref) return null;
  const typeId = "typeId" in ref ? ref.typeId : typeIdOf(live(elements, ref.elementId));
  if (!typeId) return null;
  const type = elements[typeId];
  return type?.kind === "part_type" && isLiveElement(type) ? readLeadTime(type.definition.typeValues) : null;
}

/** Plain status text for one coverage entry (shared by live schedules and reports). */
export function submittalCoverageStatusText(entry: Pick<SubmittalCoverageEntry, "covered" | "approved">): string {
  if (entry.covered === null) return "NOT SUBMITTED";
  if (entry.covered === "divergence") return "APPROVED SUBSTITUTION";
  return entry.approved ? "SUBMITTED, APPROVED" : "SUBMITTED, OPEN";
}

function reviewStateLabel(state: SubmittalReviewState): string {
  return (SUBMITTAL_REVIEW_LABELS as Readonly<Record<string, string>>)[state] ?? state;
}

/** Concise list of current submittals, revisions and review states for one entry. */
export function submittalCoverageRefsText(entry: Pick<SubmittalCoverageEntry, "submittals" | "divergenceIds">): string {
  const parts = [...new Set(entry.submittals.map((n) => `${n.title.split(" — ")[0]} ${n.revision}: ${reviewStateLabel(n.state)}`))];
  if (entry.divergenceIds.length > 0) parts.push("Approved substitution on file");
  return parts.join("; ");
}

/** Which in-scope types, elements and requirements have a submittal, and which submittal items are open, out of the design, or dropped. */
export function submittalCoverage(elements: Elements, scope: SubmittalCoverageScope, options: SubmittalCoverageOptions = {}): SubmittalCoverage {
  const problem = scopeProblem(scope);
  if (problem) throw new Error(problem);
  const over = options.longLeadOverWeeks;
  if (over !== undefined && (typeof over !== "number" || !Number.isFinite(over) || over < 0)) {
    throw new Error("longLeadOverWeeks must be a number of weeks, 0 or more");
  }

  // One pass over the model: each type's live elements, and the category / class scope.
  const typeSet = new Set<string>();
  const elementSet = new Set<string>();
  const notInModel = new Set<string>();
  for (const id of scope.typeIds ?? []) (live(elements, id) ? typeSet : notInModel).add(id);
  const categories = new Set(scope.categories ?? []);
  const classes = new Set(scope.classes ?? []);
  const registry = classes.size > 0 ? activeCategoryRegistry() : null;
  // Requirements and explicit elements need no placement list. A category or
  // class can introduce a type after some of its members have already passed.
  const discoverTypes = categories.size > 0 || classes.size > 0;
  const byType = discoverTypes ? new Map<string, string[]>() : liveTypeMemberIds(elements, typeSet);
  const placements = discoverTypes ? readonlyElementValues(elements) : [];
  for (const el of placements) {
    if (!isLiveElement(el)) continue;
    const typeId = typeIdOf(el);
    if (typeId) {
      const list = byType.get(typeId);
      if (list) list.push(el.id);
      else byType.set(typeId, [el.id]);
    }
    let wanted = categories.size > 0 && categories.has(categoryOf(elements, el) ?? "");
    if (!wanted && registry) {
      const cls = elementClass(elements, el, registry);
      wanted = cls !== null && registry.lineage(cls).some((c) => classes.has(c));
    }
    if (!wanted) continue;
    if (typeId && live(elements, typeId)) typeSet.add(typeId);
    else elementSet.add(el.id);
  }
  for (const id of scope.elementIds ?? []) (live(elements, id) ? elementSet : notInModel).add(id);
  const scopeTypes = [...typeSet];
  const scopeElements = [...elementSet];
  const scopeRequirements = [...new Set(scope.requirementRefs ?? [])];

  // Revisions: a later submittal supersedes an earlier one through a link.
  const all = submittalsIn(elements);
  const byId = new Map(all.map((s) => [s.id as string, s]));
  const laterOf = new Map<string, SubmittalElement[]>();
  for (const s of all) {
    for (const target of supersededTargets(s)) {
      if (target === s.id || !byId.has(target)) continue;
      const successors = laterOf.get(target);
      if (successors) successors.push(s);
      else laterOf.set(target, [s]);
    }
  }
  const descendants = (id: string): SubmittalElement[] => {
    const seen = new Set<string>([id]);
    const out: SubmittalElement[] = [];
    const queue = [...(laterOf.get(id) ?? [])];
    for (const next of queue) {
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      out.push(next);
      queue.push(...(laterOf.get(next.id) ?? []));
    }
    return out.sort(revisionOrder);
  };

  // An item on a superseded revision stays in force until a later revision of its chain has an item for the same
  // design basis: an approved item nobody resent keeps its approval, a sent-back one nobody resent is dropped.
  const droppedOnResubmittal: SubmittalDroppedItem[] = [];
  const resubmittalsToCheck: SubmittalResubmittalToCheck[] = [];
  const liveItems = new Map<string, readonly SubmittalItem[]>();
  for (const s of all) {
    if (!laterOf.has(s.id)) { liveItems.set(s.id, s.submittal.items); continue; }
    const later = descendants(s.id);
    const kept: SubmittalItem[] = [];
    for (const item of s.submittal.items) {
      const names = basisOf(s, item);
      const lastState = stateOf(s, item);
      // Match the most specific basis. Replacing one reference cannot retire its siblings.
      const key = names.elementIds?.length ? "elementIds" : names.typeIds?.length ? "typeIds" : "requirementRefs";
      const remaining = new Set(names[key] ?? []);
      const originalCount = remaining.size;
      for (const l of later) {
        for (const j of l.submittal.items) {
          let matched = false;
          for (const ref of basisOf(l, j)[key] ?? []) {
            if (remaining.delete(ref)) matched = true;
          }
          if (matched && key !== "elementIds" && SENT_BACK.has(lastState)) {
            resubmittalsToCheck.push({
              submittalId: s.id, fromRevision: s.submittal.revision, itemId: item.id,
              laterSubmittalId: l.id, toRevision: l.submittal.revision, laterItemId: j.id,
              matchedBy: key === "typeIds" ? "type" : "requirement",
            });
          }
        }
        if (!remaining.size) break;
      }
      if (originalCount && !remaining.size) continue;
      const partial = remaining.size !== originalCount;
      const residual = partial ? { ...names, [key]: [...remaining] } : names;
      kept.push(partial ? { ...item, offeredFor: residual } : item);
      const newest = later[later.length - 1];
      if (SENT_BACK.has(lastState)) droppedOnResubmittal.push({ submittalId: s.id, fromRevision: s.submittal.revision, itemId: item.id, label: item.label, lastState, laterSubmittalIds: later.map((l) => l.id as string), toRevision: newest?.submittal.revision ?? "", names: residual });
    }
    liveItems.set(s.id, kept);
  }

  // In scope, for an element or type a submittal names.
  // Resolve just the members a record names, without copying the lists into sets.
  const memberType = (id: string) => typeIdOf(live(elements, id));
  const scopeElementTypes = new Set<string>(scopeElements.map(memberType).filter((t) => t !== null));
  const requirementSet = new Set(scopeRequirements);
  // A named member narrows a type offer for instance checks. Type and requirement
  // rows still match their own keys, independent of the instance scope.
  const matchInstance = (b: DesignBasisRef, member: (id: string) => boolean, type: (id: string) => boolean) =>
    b.elementIds?.length ? (b.elementIds.some(member) ? "element" : null)
      : b.typeIds?.some(type) ? "type" : null;
  const touchesScope = (b: DesignBasisRef): boolean =>
    matchInstance(b, (id) => elementSet.has(id), (id) => scopeElementTypes.has(id)) !== null ||
    (b.typeIds ?? []).some((t) => typeSet.has(t)) ||
    (typeSet.size > 0 && (b.elementIds ?? []).some((id) => {
      const typeId = memberType(id);
      return typeId !== null && typeSet.has(typeId);
    })) ||
    (b.requirementRefs ?? []).some((r) => requirementSet.has(r));
  const missingIn = (b: DesignBasisRef): string[] => [...(b.elementIds ?? []), ...(b.typeIds ?? [])].filter((id) => !live(elements, id));

  const notInDesign: SubmittalNotInDesign[] = [];
  const notReviewed: SubmittalNotReviewed[] = [];
  for (const s of all) {
    const { title, revision } = s.submittal;
    const superseded = laterOf.has(s.id);
    // A superseded submittal's own basis is read only through the items still in force.
    const whole = superseded ? [] : missingIn(s.submittal.offeredFor);
    if (whole.length > 0) notInDesign.push({ submittalId: s.id, revision, label: title, names: s.submittal.offeredFor, missing: whole, why: "not_in_model", words: `${title} names ${whole.join(", ")}, which the model doesn't have` });
    for (const item of liveItems.get(s.id) ?? []) {
      const names = basisOf(s, item);
      const missing = item.offeredFor || superseded ? missingIn(names) : [];
      if (missing.length > 0) {
        notInDesign.push({ submittalId: s.id, revision, itemId: item.id, label: item.label, names, missing, why: "not_in_model", words: `${item.label} names ${missing.join(", ")}, which the model doesn't have` });
      } else if (!touchesScope(names) && (item.offeredFor !== undefined || whole.length === 0)) {
        notInDesign.push({ submittalId: s.id, revision, itemId: item.id, label: item.label, names, missing: [], why: "not_in_scope", words: `${item.label} names nothing in scope` });
      }
      const state = stateOf(s, item);
      if (state === "pending") notReviewed.push({ submittalId: s.id, title, revision, itemId: item.id, label: item.label, state });
    }
  }

  // Who names each entry: the items in force, then a current submittal as a whole when none of its items does.
  const namingsFor = (match: (b: DesignBasisRef) => SubmittalCoverageNaming["via"] | null): SubmittalCoverageNaming[] => {
    const out: SubmittalCoverageNaming[] = [];
    for (const s of all) {
      const { title, revision } = s.submittal;
      let byItem = false;
      for (const item of liveItems.get(s.id) ?? []) {
        const via = match(basisOf(s, item));
        if (!via) continue;
        byItem = true;
        out.push({ submittalId: s.id, title, revision, itemId: item.id, label: item.label, state: stateOf(s, item), via });
      }
      const wholeVia = byItem || laterOf.has(s.id) ? null : match(s.submittal.offeredFor);
      if (wholeVia) out.push({ submittalId: s.id, title, revision, label: title, state: s.submittal.review.state, via: wholeVia });
    }
    return out;
  };
  const divergences = divergencesIn(elements);
  const entry = (ref: SubmittalCoverageRef, label: string, elementIds: readonly string[], match: (b: DesignBasisRef) => SubmittalCoverageNaming["via"] | null): SubmittalCoverageEntry => {
    const submittals = namingsFor(match);
    const divergenceIds = divergences.filter((d) => match(d.divergence.designBasis) !== null).map((d) => d.id as string);
    const covered = submittals.length > 0 ? "submittal" : divergenceIds.length > 0 ? "divergence" : null;
    const approved = divergenceIds.length > 0 || submittals.some((n) => APPROVING.has(n.state));
    const leadTime = leadTimeForEntry(elements, ref);
    const longLead = over !== undefined && leadTime !== null && leadTime.weeks > over;
    return { ref, label, elementIds, covered, submittals, divergenceIds, approved, leadTime, longLead };
  };
  const entries: SubmittalCoverageEntry[] = [
    ...scopeTypes.map((typeId) => {
      const members = byType.get(typeId) ?? [];
      return entry({ typeId }, labelOf(elements[typeId], typeId), members, (b) =>
        (b.typeIds ?? []).some((t) => t === typeId) ? "type" : (b.elementIds ?? []).some((e) => memberType(e) === typeId) ? "element" : null);
    }),
    ...scopeElements.map((elementId) => {
      const el = elements[elementId];
      const typeId = el ? typeIdOf(el) : null;
      return entry({ elementId }, labelOf(el, elementId), [elementId], (b) =>
        matchInstance(b, (id) => id === elementId, (id) => id === typeId));
    }),
    ...scopeRequirements.map((requirementRef) => entry({ requirementRef }, requirementRef, [], (b) => ((b.requirementRefs ?? []).includes(requirementRef) ? "requirement" : null))),
  ];

  const notSubmitted = entries.filter((e) => e.covered === null);
  const submitted = entries.length - notSubmitted.length;
  const approved = entries.filter((e) => e.covered !== null && e.approved).length;
  const longLeadWithoutSubmittal = entries.filter((e) => e.longLead && e.covered === null);
  const longLeadOpen = entries.filter((e) => e.longLead && e.covered !== null && !e.approved);
  return {
    totals: { inScope: entries.length, submitted, approved, open: submitted - approved, notSubmitted: notSubmitted.length },
    entries,
    notSubmitted,
    notInDesign,
    notReviewed,
    droppedOnResubmittal,
    resubmittalsToCheck,
    supersededIds: [...laterOf.keys()].sort(),
    scopeNotInModel: [...notInModel],
    longLeadOverWeeks: over ?? null,
    longLeadWithoutSubmittal,
    longLeadOpen,
  };
}
