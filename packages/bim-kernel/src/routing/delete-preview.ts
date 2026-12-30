import { executeCommand, type Command } from "../commands";
import { openEndsOf } from "../connections/open-ends";
import { documentIndex } from "../commands/views";
import type { BimElement, ElementId, ModelState } from "../types";
import { linksOf } from "./geometry";
import { runLabel } from "./run-label";

type DeleteCommand = Extract<Command, { type: "delete_elements" }>;

/** One piece a delete takes. */
export interface RunDeletePiece {
  readonly id: ElementId;
  readonly kind: BimElement["kind"];
  readonly label: string;
}

/** What stays where the delete cut a link: everything still joined to that piece, as one group. */
export interface RunDeleteKept {
  /** The piece the delete cut loose, on the kept side. */
  readonly id: ElementId;
  readonly label: string;
  /** Every run piece still joined to it, itself included. */
  readonly runIds: readonly ElementId[];
}

/** An end, or a part's connector, that this delete leaves open. */
export interface RunDeleteOpening {
  readonly elementId: ElementId;
  readonly port: string;
  readonly label: string;
}

/** A tag that goes because what it points at goes. */
export interface RunDeleteTag {
  readonly id: ElementId;
  readonly ownerId: ElementId;
  readonly targetId: ElementId;
}

export interface RunDeletePreview {
  /** Why nothing would be deleted; null when the delete goes through. The lists are empty when it is refused. */
  readonly refused: string | null;
  /** The pieces asked for. */
  readonly selected: readonly RunDeletePiece[];
  /** What goes with them: takeoffs on them, fittings left joining nothing, and records that point at them. */
  readonly alsoRemoved: readonly RunDeletePiece[];
  readonly kept: readonly RunDeleteKept[];
  readonly opens: readonly RunDeleteOpening[];
  /** Caps the delete places. */
  readonly capIds: readonly ElementId[];
  readonly tags: readonly RunDeleteTag[];
}

const isRun = (el: BimElement | undefined): el is Extract<BimElement, { kind: "run_segment" | "run_fitting" }> => el?.kind === "run_segment" || el?.kind === "run_fitting";

/**
 * What a delete of runs would do, read from the command's own result, so the
 * preview and the delete can't disagree. `selected` are the pieces the person
 * picked, of those the command names. Nothing is changed.
 */
export function previewRunDelete(model: ModelState, command: DeleteCommand, selected: readonly string[]): RunDeletePreview {
  const asked = new Set(selected);
  const piece = (id: ElementId): RunDeletePiece[] => {
    const el = model.elements[id];
    return el ? [{ id, kind: el.kind, label: isRun(el) ? runLabel(model.elements, el) : el.kind.replaceAll("_", " ") }] : [];
  };
  const own = [...asked].flatMap((id) => piece(id as ElementId));
  const result = executeCommand(model, command);
  if (!result.ok) return { refused: result.error.message, selected: own, alsoRemoved: [], kept: [], opens: [], capIds: [], tags: [] };
  const after = result.model.elements;
  const removed = new Set(result.removedIds);

  // The pieces the delete cut loose, each with whatever is still joined to it.
  const kept: RunDeleteKept[] = [];
  const placed = new Set<ElementId>();
  for (const id of removed) {
    const gone = model.elements[id];
    if (!isRun(gone)) continue;
    const beside = linksOf(gone).map(([, link]) => link.elementId);
    if (gone.kind === "run_fitting" && gone.host) beside.push(gone.host.segmentId);
    for (const start of beside) {
      const first = after[start];
      if (!isRun(first) || placed.has(start)) continue;
      const runIds: ElementId[] = [];
      const queue: ElementId[] = [start];
      placed.add(start);
      for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
        const el = after[at];
        if (!isRun(el)) continue;
        runIds.push(at);
        const next = linksOf(el).map(([, link]) => link.elementId);
        if (el.kind === "run_segment") next.push(...el.branches);
        else if (el.host) next.push(el.host.segmentId);
        for (const n of next) if (!placed.has(n) && isRun(after[n])) { placed.add(n); queue.push(n); }
      }
      kept.push({ id: start, label: runLabel(after, first), runIds });
    }
  }

  const key = (e: { readonly elementId: string; readonly port: string }) => `${e.elementId}\u0000${e.port}`;
  // Only a piece the delete changed can gain an open end.
  const changed = (Object.keys(after) as ElementId[]).filter((id) => after[id] !== model.elements[id]);
  const openBefore = new Set(openEndsOf(model.elements, { ids: changed }).map(key));
  const opens = openEndsOf(after, { ids: changed }).filter((e) => !openBefore.has(key(e))).map((e) => ({ elementId: e.elementId, port: e.port, label: e.label }));
  const docs = documentIndex(model);
  const tags = [...removed].flatMap((targetId) => (docs.tagsByElement.get(targetId) ?? []).filter((t) => removed.has(t.id)).map((t) => ({ id: t.id, ownerId: t.ownerId, targetId })));
  const tagIds = new Set<string>(tags.map((t) => t.id));
  return {
    refused: null,
    selected: own,
    alsoRemoved: [...removed].filter((id) => !asked.has(id) && !tagIds.has(id)).flatMap(piece),
    kept,
    opens,
    capIds: (Object.keys(after) as ElementId[]).filter((id) => !model.elements[id]),
    tags,
  };
}
