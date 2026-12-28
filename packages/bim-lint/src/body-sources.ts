// SPDX-License-Identifier: Apache-2.0
import { directReadsInPass, elementValues, hostIdOf, notingReads, ReadIndex, recordsOfKinds, withElementReads, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { Convex } from "./geometry/convex";
import { elementShape, type ElementShape } from "./shapes";
import { finish, type Steps } from "./turns";

type Elements = ModelState["elements"];
type ElevationOf = (level: string) => number | null;

/** The index follows these by rules of its own: a part's type, and what a run joins. */
const OWN_RULES: ReadonlySet<string> = new Set(["part", "run_segment", "run_fitting"]);

const NONE: ReadonlySet<string> = new Set();

const BODIES_PER_STEP = 8;

/** Bodies of one kind and class are followed together: they read the same sort of records. */
function groupOf(el: BimElement): string | null {
  if (OWN_RULES.has(el.kind)) return null;
  return `${el.kind}|${"classId" in el && typeof el.classId === "string" ? el.classId : ""}`;
}

/** What to tell a body by: every number in it. Null: the element has none. */
interface Body {
  readonly role: ElementShape["role"];
  readonly layer: string | undefined;
  /** Its box, then the corners of its pieces and how many each has. */
  readonly corners: Float64Array;
}

/** Undefined: it can't be read. It is reported with its error, which any edit may have changed. */
function bodyOf(elements: Elements, el: BimElement, elevationOf: ElevationOf): Body | null | undefined {
  let failed = false;
  const shape = elementShape(elements, el, elevationOf, () => { failed = true; });
  if (failed) return undefined;
  if (!shape) return null;
  const { min, max } = shape.box;
  let pieces: readonly Convex[];
  try {
    pieces = shape.pieces();
  } catch {
    // not skipped: the clash rules read the same pieces and report the error.
    return undefined;
  }
  const corners = new Float64Array(pieces.reduce((n, piece) => n + 1 + piece.points.length * 3, 6));
  corners.set([min.x, min.y, min.z, max.x, max.y, max.z]);
  let at = 6;
  for (const { points } of pieces) {
    corners[at++] = points.length;
    for (const p of points) {
      corners[at++] = p.x;
      corners[at++] = p.y;
      corners[at++] = p.z;
    }
  }
  return { role: shape.role, layer: shape.layer, corners };
}

function sameBody(a: Body | null | undefined, b: Body | null | undefined): boolean {
  if (!a || !b) return a === null && b === null;
  return a.role === b.role && a.layer === b.layer && a.corners.length === b.corners.length && a.corners.every((v, i) => v === b.corners[i] || Object.is(v, b.corners[i]));
}

/**
 * Which records the bodies in an index were read from. An add-on can draw a body from any record: a framing set's studs
 * from the wall it names, the openings in it and the walls that wall meets. An edit to one of those moves the body,
 * though the element that has it did not change.
 *
 * Nothing is noted until the first edit, because most indexes are built for one check and never moved. A caller that
 * will move one and has other work to do notes it ahead with `noteSteps`.
 */
export class BodySources {
  private index: ReadIndex | null = null;
  private readonly bodies = new Map<string, Body | null | undefined>();
  private step: { readonly from: Elements; readonly to: Elements; readonly moved: ReadonlySet<string>; readonly land: () => void } | null = null;

  /**
   * The elements an edit did not change whose bodies it did. `changed` holds at least every record that differs between
   * the two. `from` is what the index stands at.
   */
  movedBy(from: Elements, to: Elements, changed: readonly string[], elevationFrom: ElevationOf, elevationTo: () => ElevationOf): ReadonlySet<string> {
    if (from === to) return NONE;
    if (this.step?.from === from && this.step.to === to) return this.step.moved;
    if (!this.index) finish(this.noteSteps(from, elevationFrom, () => true));
    const { index } = this;
    if (!index) return NONE;
    const groups = index.touchedBy(changed.map((id) => ({ id, was: from[id], is: to[id] })));
    const at = elevationTo();
    const ids = new Set(changed);
    const moved = new Set<string>();
    const bodies = new Map<string, Body | null | undefined>();
    const read = new Map<string, ReturnType<typeof notingReads>>();
    for (const group of groups) {
      const view = notingReads(to);
      read.set(group, view);
      for (const el of recordsOfKinds(to, [group.slice(0, group.indexOf("|"))])) {
        if (groupOf(el) !== group) continue;
        const now = bodyOf(view.elements, el, at);
        bodies.set(el.id, now);
        if (!ids.has(el.id) && !sameBody(this.bodies.get(el.id), now)) moved.add(el.id);
      }
    }
    // A changed or new element in a group that was not read again can read something its group never did.
    const more: [string, ReturnType<typeof withElementReads>["reads"]][] = [];
    for (const id of ids) {
      const el = to[id];
      const group = el && groupOf(el);
      if (!el || !group || groups.has(group)) continue;
      const { result, reads } = withElementReads(to, (elements) => bodyOf(elements, el, at));
      bodies.set(id, result);
      more.push([group, reads]);
    }
    const land = () => {
      for (const [group, view] of read) index.put(group, view.reads());
      for (const [group, reads] of more) index.add(group, reads);
      for (const [id, body] of bodies) this.bodies.set(id, body);
      for (const id of ids) if (!to[id]) this.bodies.delete(id);
    };
    this.step = { from, to, moved, land };
    return moved;
  }

  /**
   * The elements whose bodies are drawn from one of `ids`: those that name it, or that name its host and go through its
   * kind. For a caller who can't say what the records were before. A body that only went through every wall is not
   * counted, and one that is counted may stand where it did.
   */
  *drawnFromSteps(elements: Elements, ids: ReadonlySet<string>, elevationOf: ElevationOf, still: () => boolean): Steps<Set<string>> {
    const out = new Set<string>();
    if (!ids.size) return out;
    yield* this.noteSteps(elements, elevationOf, still);
    const changedKinds = new Map<string, Set<string>>();
    const changed = [...ids].map(id => {
      const el = elements[id];
      const host = hostIdOf(el);
      if (host && el) {
        const kinds = changedKinds.get(host) ?? new Set<string>();
        kinds.add(el.kind);
        changedKinds.set(host, kinds);
      }
      return { id, was: undefined, is: el };
    });
    for (const group of this.index?.touchedBy(changed) ?? []) {
      const record = directReadsInPass(elements);
      for (const el of recordsOfKinds(elements, [group.slice(0, group.indexOf("|"))])) {
        if (groupOf(el) !== group || ids.has(el.id)) continue;
        const reads = record(view => { bodyOf(view, el, elevationOf); });
        // A body may name the changed record, look up its host directly, or
        // name that host and use the group's shared index of attached records.
        for (const id of reads.ids) {
          const kinds = changedKinds.get(id);
          if (ids.has(id) || (kinds && [...kinds].some(kind => reads.kinds.has(kind)))) {
            out.add(el.id);
            break;
          }
        }
        if (reads.hosts) for (const host of reads.hosts) if (changedKinds.has(host)) out.add(el.id);
        yield;
      }
    }
    return out;
  }

  /** The index moved: what `movedBy` read for this step is what the bodies are read from now. */
  land(from: Elements, to: Elements): void {
    const { step } = this;
    if (step?.from !== from || step.to !== to) return;
    step.land();
    // Asked again after the move, the answer is still this one.
    this.step = { ...step, land: () => {} };
  }

  /** Note what every body is read from now. `still`: the index stands where it did, asked at the last step. */
  *noteSteps(elements: Elements, elevationOf: ElevationOf, still: () => boolean): Steps<void> {
    if (this.index) return;
    const bodies = new Map<string, Body | null | undefined>();
    let n = 0;
    const views = new Map<string, ReturnType<typeof notingReads>>();
    for (const el of elementValues(elements)) {
      const group = groupOf(el);
      if (!group) continue;
      let view = views.get(group);
      if (!view) views.set(group, (view = notingReads(elements)));
      bodies.set(el.id, bodyOf(view.elements, el, elevationOf));
      if (++n % BODIES_PER_STEP === 0) yield;
    }
    if (this.index || !still()) return;
    const index = new ReadIndex();
    for (const [group, view] of views) index.put(group, view.reads());
    for (const [id, body] of bodies) this.bodies.set(id, body);
    this.index = index;
  }
}
