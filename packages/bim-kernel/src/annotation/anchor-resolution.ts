import { NOTE_LEADER_REFS_FEATURE } from "../contract-features";
import type { DrawingItem } from "../documents";
import { notingReads, type ElementReads } from "../elements/reads";
import { registerSchemaStep, schemaSteps, type SchemaStep } from "../schema-version/registry";
import type { ModelState, Vec2, ViewElement } from "../types";
import { ANCHORS, anchorInView, dimensionPoints, tagItemBox, type AnchorRef } from "./annotations";
import type { NoteLeader, NoteLeaderRef, RichTextNote } from "./rich-text";

/**
 * Expand, then contract. A 2D note's leader may carry `ref` (what it follows); a writer stores one only when every peer
 * advertises `annotation:leader_refs`, and an edit that would silently drop one is refused (`leaderRefsDropped`).
 * Gate-only step, like `documents:sheet_markups`: it has no per-record upgrade, so it only puts the feature in
 * `gatedRecordFeatures()` and every client and server of this release advertises it.
 */
export const NOTE_LEADER_REFS_STEP: SchemaStep = { kind: "viewport", from: 1, to: 2, name: "note_leader_refs", feature: NOTE_LEADER_REFS_FEATURE };
if (!schemaSteps("viewport").some((s) => s.name === NOTE_LEADER_REFS_STEP.name)) registerSchemaStep(NOTE_LEADER_REFS_STEP);

/**
 * What a reference to an element or drawing item is, as one view draws it now.
 * - `ok`: it resolves, to `at` in the view's frame.
 * - `orphaned`: the target was deleted or never existed. Nothing can repair it but a new target or a detach.
 * - `unresolved_in_view`: the target is alive, but this view can't place the anchor (a room the section doesn't cut, an element the view hides).
 * - `invalid`: the reference can't mean anything (an unknown anchor name, a point index the item doesn't have, a target that is not geometry).
 */
export type ReferenceResolution =
  | { readonly state: "ok"; readonly at: Vec2 }
  | { readonly state: "orphaned"; readonly elementId: string }
  | { readonly state: "unresolved_in_view"; readonly elementId: string; readonly reason: string }
  | { readonly state: "invalid"; readonly elementId: string; readonly reason: string };

const ANCHOR_NAMES: ReadonlySet<string> = new Set(ANCHORS);

/** A stored reference as the kernel's `AnchorRef`, or null when its anchor name is one this release doesn't know. */
export function asAnchorRef(ref: NoteLeaderRef): AnchorRef | null {
  if (!ANCHOR_NAMES.has(ref.anchor)) return null;
  const anchor = ANCHORS.find((a) => a === ref.anchor);
  if (!anchor) return null;
  return { elementId: ref.elementId, anchor, ...(ref.index !== undefined ? { index: ref.index } : {}) };
}

/** Whether an element or drawing item exists and is not deleted. */
function liveElement(model: Pick<ModelState, "elements">, id: string) {
  const el = model.elements[id];
  return el && !("deleted" in el && el.deleted) ? el : null;
}

/** Where a reference resolves in a view, and if it doesn't, why. Never throws and never reads anything stored on the annotation. */
export function resolveReference(model: Pick<ModelState, "elements">, view: ViewElement | null, ref: NoteLeaderRef): ReferenceResolution {
  const named = asAnchorRef(ref);
  if (!named) return { state: "invalid", elementId: ref.elementId, reason: `"${ref.anchor}" is not a point this version can attach to.` };
  const el = liveElement(model, ref.elementId);
  if (!el) return { state: "orphaned", elementId: ref.elementId };
  if (el.kind === "view" || el.kind === "sheet" || el.kind === "viewport") return { state: "invalid", elementId: ref.elementId, reason: "A view or sheet has no point to attach to." };
  if (el.kind === "drawing_item" && named.index !== undefined && named.index >= el.points.length) return { state: "invalid", elementId: ref.elementId, reason: `Point ${named.index} does not exist on that ${el.shape}.` };
  if (view && el.kind !== "drawing_item" && view.props?.hiddenElementIds?.includes(ref.elementId)) {
    return { state: "unresolved_in_view", elementId: ref.elementId, reason: `The view "${view.name}" hides it.` };
  }
  const at = anchorInView(model, view, named);
  if (at) return { state: "ok", at };
  return { state: "unresolved_in_view", elementId: ref.elementId, reason: `The view "${view?.name ?? "this view"}" can't place that point on it.` };
}

/** Every leader of a note, first one first. */
export function leadersOf(note: Pick<RichTextNote, "leader" | "leaders"> | undefined): readonly NoteLeader[] {
  return note ? [...(note.leader ? [note.leader] : []), ...(note.leaders ?? [])] : [];
}

export function leaderHasRef(l: NoteLeader): boolean {
  return l.ref !== undefined;
}

export function noteHasRefs(note: Pick<RichTextNote, "leader" | "leaders"> | undefined): boolean {
  return leadersOf(note).some(leaderHasRef);
}

/**
 * A note as a 2D view draws it now: each leader that follows something ends where it resolves (`to` is only the fallback
 * for one that doesn't). The same object comes back when no leader carries a reference, so a drawing without them is untouched.
 */
export function noteIn2dView(model: Pick<ModelState, "elements">, view: ViewElement | null, item: DrawingItem): DrawingItem {
  const note = item.note;
  if (!note || !noteHasRefs(note)) return item;
  const aim = (l: NoteLeader): NoteLeader => {
    if (!l.ref) return l;
    const r = resolveReference(model, view, l.ref);
    return r.state === "ok" ? { ...l, to: r.at } : l;
  };
  return { ...item, note: { ...note, ...(note.leader ? { leader: aim(note.leader) } : {}), ...(note.leaders ? { leaders: note.leaders.map(aim) } : {}) } };
}

/** The records used to draw a view's annotations. A detail can point at the model even though it shows no level. */
export function annotationReads(model: Pick<ModelState, "elements">, view: ViewElement, items: readonly DrawingItem[]): ElementReads {
  const { elements, reads } = notingReads(model.elements);
  const noted = { ...model, elements };
  for (const item of items) {
    if (item.tag) tagItemBox(noted, view, item, (p) => p);
    // Ends in a 3D view are found on solid bodies. The view shows every level, so only the elements matter here.
    else if (item.dim?.anchors3d) for (const { elementId } of item.dim.anchors3d) void (elementId && elements[elementId]);
    else if (item.dim) dimensionPoints(noted, view, item);
    if (!item.note) continue;
    for (const leader of leadersOf(item.note)) {
      // A reference can read more than its target. A space can get its outline from a room.
      if (leader.ref) resolveReference(noted, view, leader.ref);
      if (leader.anchor?.elementId) void elements[leader.anchor.elementId];
    }
  }
  return reads();
}

export interface LeaderReferenceProblem {
  readonly itemId: string;
  readonly viewId: string;
  /** 0 is the note's first leader. */
  readonly leader: number;
  readonly state: Exclude<ReferenceResolution["state"], "ok">;
  readonly elementId: string;
  /** Where the arrow is drawn instead: the last position it had. */
  readonly fallback: Vec2;
  readonly message: string;
}

const STATE_WORDS: Readonly<Record<LeaderReferenceProblem["state"], string>> = {
  orphaned: "points at something that was deleted",
  unresolved_in_view: "points at something this view can't place",
  invalid: "has a reference that means nothing",
};

/** Leaders of one note whose reference does not resolve in `view`. */
export function noteReferenceProblems(model: Pick<ModelState, "elements">, view: ViewElement | null, item: DrawingItem): LeaderReferenceProblem[] {
  if (item.deleted || !item.note) return [];
  const out: LeaderReferenceProblem[] = [];
  leadersOf(item.note).forEach((l, i) => {
    if (!l.ref) return;
    const r = resolveReference(model, view, l.ref);
    if (r.state === "ok") return;
    const why = r.state === "orphaned" ? "" : ` ${r.reason}`;
    out.push({
      itemId: item.id,
      viewId: item.ownerId,
      leader: i,
      state: r.state,
      elementId: r.elementId,
      fallback: l.to,
      message: `A note's leader ${STATE_WORDS[r.state]} (${r.elementId}); it is drawn where it last pointed.${why}`.trim(),
    });
  });
  return out;
}

/**
 * The same note with every leader's reference turned into the position it resolves to now (or, when it doesn't resolve,
 * the position it last had). The deliberate way to let go of a reference: the arrow stays where the person last saw it.
 */
export function detachNoteReferences(model: Pick<ModelState, "elements">, view: ViewElement | null, note: RichTextNote): RichTextNote {
  const free = (l: NoteLeader): NoteLeader => {
    if (!l.ref) return l;
    const { ref: _ref, ...rest } = l;
    const r = resolveReference(model, view, l.ref);
    return r.state === "ok" ? { ...rest, to: r.at } : rest;
  };
  return { ...note, ...(note.leader ? { leader: free(note.leader) } : {}), ...(note.leaders ? { leaders: note.leaders.map(free) } : {}) };
}
