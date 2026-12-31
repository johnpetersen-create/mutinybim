import { nominalInOf, resolveConnectors, serviceOf, type BimElement, type ElementId, type PartInstance, type PortRef, type RunSegment } from "@permitzip/bim-kernel";
import { drainageRoleOf } from "../drainage/read";
import { ventPipeIndex } from "./vent-pipe-index";
import {
  isDrainSegment,
  isPlumbingFixturePart,
  isVertical,
  partDefOf,
  reachesVentThroughFittings,
  runNeighbours,
  STACK_MIN_RISE_MM,
  STACK_VENT_AXIS_TOL_MM,
  stackBottomZ,
  stackTop,
  stackVentsOnAxis,
  throughInlineDrainPart,
  verticalDrainStack,
  worldZ,
} from "./venting";

/** Vents that are capped at every end, so no air reaches the traps on them. Read by the trap check and the layout reader. */

type Elements = Readonly<Record<string, BimElement>>;

/** One connected piece of vent piping that no air can reach: every end of it is capped, on a fixture or on a drain. */
export interface ClosedVent {
  readonly capIds: readonly ElementId[];
}

const closedVentsCache = new WeakMap<object, ReadonlyMap<string, ClosedVent>>();

/** The capped piece of vent piping this vent pipe or fitting is on. Null: some end of it may be open to the air. */
export function closedVentOf(els: Elements, ventId: string): ClosedVent | null {
  let closed = closedVentsCache.get(els);
  if (!closed) closedVentsCache.set(els, (closed = closedVentsIn(els)));
  return closed.get(ventId) ?? null;
}

/**
 * Every closed piece of vent piping, by its pipes' and fittings' ids. Each piece and each stack is walked once, whatever the
 * number of fixtures on it. A capped piece on a stack is open only if air comes down that stack, which may be
 * through another piece: so the open pieces are found first, and what stands on a stack with one is open too.
 * Capped pieces that have only each other stay closed.
 */
function closedVentsIn(els: Elements): ReadonlyMap<string, ClosedVent> {
  const pieces: VentPiece[] = [];
  const pieceOf = new Map<string, number>();
  for (const { id } of ventPipeIndex(els).vents) {
    if (pieceOf.has(id)) continue;
    const piece = walkVentPiece(els, id);
    for (const ventId of piece.ids) pieceOf.set(ventId, pieces.length);
    pieces.push(piece);
  }
  const open = new Set<number>();
  /** By piece: the capped pieces that stand on a stack with it. */
  const sharing = new Map<number, number[]>();
  const stacks = new Map<string, StackAir>();
  pieces.forEach((piece, at) => {
    // With no cap on it, the piece is a vent that starts and ends on drains: what that is worth is not this check's to say.
    if (piece.air || piece.capIds.length === 0) {
      open.add(at);
      return;
    }
    for (const drainId of piece.drains) {
      const stack = stackAir(els, drainId, stacks);
      if (stack.air) open.add(at);
      for (const ventId of stack.vents) {
        const other = pieceOf.get(ventId);
        if (other === undefined) open.add(at);
        else if (other !== at) {
          const list = sharing.get(other);
          if (list) list.push(at);
          else sharing.set(other, [at]);
        }
      }
    }
  });
  const queue = [...open];
  while (queue.length > 0) {
    for (const at of sharing.get(queue.pop() as number) ?? []) {
      if (open.has(at)) continue;
      open.add(at);
      queue.push(at);
    }
  }
  const out = new Map<string, ClosedVent>();
  pieces.forEach((piece, at) => {
    if (open.has(at)) return;
    const closed: ClosedVent = { capIds: piece.capIds };
    for (const ventId of piece.ids) out.set(ventId, closed);
  });
  return out;
}

interface VentPiece {
  /** The vent pipes and fittings joined to each other. */
  readonly ids: ReadonlySet<string>;
  readonly capIds: readonly ElementId[];
  /** The upright drains it is joined to. */
  readonly drains: ReadonlySet<string>;
  /** An end of it is, or may be, open to the air. */
  readonly air: boolean;
}

/**
 * One connected piece of vent piping. An end counts as air when nothing is on it, when it goes on into
 * something this model doesn't hold or show (a missing element, a connection point), and when a part other
 * than a plumbing fixture is on it (a roof outlet, an air admittance valve). Only a cap closes an end.
 */
function walkVentPiece(els: Elements, startId: string): VentPiece {
  const pipes = ventPipeIndex(els);
  const ids = new Set<string>([startId]);
  const capIds: ElementId[] = [];
  const drains = new Set<string>();
  const drainFittings = new Set<string>();
  let air = false;
  const queue = [startId];
  const join = (id: string): void => {
    if (ids.has(id)) return;
    ids.add(id);
    queue.push(id);
  };
  const joinDrain = (drain: BimElement | undefined): void => {
    if (isDrainSegment(els, drain) && isVertical(drain)) drains.add(drain.id);
  };
  const visit = (nb: string, throughDrainFitting: boolean): void => {
    const hash = nb.indexOf("#");
    const el = els[hash >= 0 ? nb.slice(0, hash) : nb];
    if (el?.kind === "part") {
      if (!throughDrainFitting && !isPlumbingFixturePart(els, el)) air = true;
      return;
    }
    if (el?.kind === "run_fitting" && el.fittingType === "cap") {
      // A cap past a drain's fitting closes a stub of the drain, not the vent.
      if (!throughDrainFitting) join(nb);
      return;
    }
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") {
      if (!throughDrainFitting) air = true;
      return;
    }
    const kind = pipes.kindOfSystem(el.systemId);
    if (kind === "vent") return join(nb);
    if (el.kind === "run_segment") {
      if (kind === "drain") joinDrain(el);
      else if (!throughDrainFitting) air = true;
      return;
    }
    // A fitting on the drain's side of the joint: on to the drain pipes, or another vent, that it joins.
    if (drainFittings.has(nb)) return;
    drainFittings.add(nb);
    if (el.ports.some((p) => !p.link)) air = true;
    for (const beyond of runNeighbours(els, nb)) if (!ids.has(beyond)) visit(beyond, true);
  };
  while (queue.length > 0) {
    const id = queue.pop() as string;
    const el = els[id];
    if (el?.kind === "run_segment") {
      for (const end of ["start", "end"] as const) {
        const link = el.links[end];
        const tap = pipes.tapOfVentEnd.get(`${id}:${end}`);
        if (link ? !els[link.elementId] : !tap) air = true;
        if (tap) joinDrain(els[tap.drainSegId]);
      }
    } else if (el?.kind === "run_fitting") {
      if (el.fittingType === "cap") capIds.push(el.id);
      else if (el.ports.some((p) => (p.link ? !els[p.link.elementId] : true))) air = true;
    }
    for (const nb of runNeighbours(els, id)) visit(nb, false);
  }
  return { ids, capIds, drains, air };
}

/** What may bring air to a vent joined to an upright drain. */
interface StackAir {
  /** Air may come from something other than vent piping: an open top, a valve, a part or an element this model doesn't show. */
  readonly air: boolean;
  /** The vent pipes and fittings joined to the stack, or to a branch or an offset of it above its foot. */
  readonly vents: ReadonlySet<string>;
}

/**
 * Where the air on an upright drain may come from. A story-high stack is walked with its branches above the foot,
 * and an offset it goes on up through. A shorter drop is a fixture's drain, whose other vents the trap check finds
 * along the branch: it brings no air of its own. Read once per stack.
 */
function stackAir(els: Elements, drainId: string, known: Map<string, StackAir>): StackAir {
  const hit = known.get(drainId);
  if (hit) return hit;
  const { ids, segs } = verticalDrainStack(els, drainId);
  const top = stackTop(els, segs).z;
  const footZ = stackBottomZ(els, segs) + 50;
  const vents = new Set<string>();
  const answer: StackAir = { air: top - (footZ - 50) >= STACK_MIN_RISE_MM && readStackAir(els, ids, top, footZ, vents), vents };
  for (const seg of segs) known.set(seg.id, answer);
  return answer;
}

/** Where a drain leaves the building, at a sewer connection or another point of connection: sewage goes out there, and no vent air comes in. */
function isDrainEnd(els: Elements, part: PartInstance): boolean {
  const role = drainageRoleOf(els, part);
  return role === "sewer_connection" || role === "drain_outfall";
}

/** Collects the stack's vents in `vents`. True: air may reach it some other way, and the walk stops there. */
function readStackAir(els: Elements, stackIds: ReadonlySet<string>, top: number, footZ: number, vents: Set<string>): boolean {
  const pipes = ventPipeIndex(els);
  const seen = new Set<string>(stackIds);
  const queue = [...stackIds];
  while (queue.length > 0) {
    const id = queue.pop() as string;
    const hash = id.indexOf("#");
    const el = els[hash >= 0 ? id.slice(0, hash) : id];
    let next: readonly string[];
    if (el?.kind === "part") {
      // A cleanout or a valve in the pipe is walked through. Any other part may be an outlet to the air, but a fixture or the drain's own end is none.
      next = throughInlineDrainPart(els, id);
      if (next.length === 0 && !isPlumbingFixturePart(els, el) && !isDrainEnd(els, el)) return true;
    } else if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
      const kind = pipes.kindOfSystem(el.systemId);
      if (kind === "vent") {
        vents.add(id);
        continue;
      }
      if (kind !== "drain") continue;
      if (el.kind === "run_segment") {
        const ends = { start: worldZ(els, el.levelId, el.start.z), end: worldZ(els, el.levelId, el.end.z) };
        const taps = pipes.tapsOnDrain.get(id) ?? [];
        for (const tap of taps) vents.add(tap.ventSegId);
        const high = ends.start >= ends.end ? "start" : "end";
        if (ends[high] <= footZ) continue;
        if ((["start", "end"] as const).some((end) => el.links[end] && !els[(el.links[end] as PortRef).elementId])) return true;
        if (isVertical(el)) {
          if (!el.links[high] && !taps.some((tap) => tap.at.z >= ends[high] - STACK_VENT_AXIS_TOL_MM)) return true;
          if (!stackIds.has(id) && ends[high] >= top + STACK_MIN_RISE_MM) return true;
        }
      } else {
        if (worldZ(els, el.levelId, el.position.z) <= footZ) continue;
        if (el.ports.some((p) => p.link && !els[p.link.elementId])) return true;
      }
      next = runNeighbours(els, id);
    } else {
      return true;
    }
    for (const nb of next) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return false;
}

/** The full-size vent a stack goes on up as: open to the air, or the capped piece of vent piping it is on. Null: it doesn't go on up as one. */
export function fullSizeStackVent(els: Elements, stackSegs: readonly RunSegment[]): "open" | ClosedVent | null {
  const stackSizeIn = Math.max(...stackSegs.map((s) => nominalInOf(s.size)));
  let closed: ClosedVent | null = null;
  for (const vs of stackVentsOnAxis(els, stackTop(els, stackSegs))) {
    if (nominalInOf(vs.size) + 1e-6 < stackSizeIn) continue;
    const piece = closedVentOf(els, vs.id);
    if (!piece) return "open";
    closed ??= piece;
  }
  return closed;
}

/** The fixture's own vent, where one is drawn: open to the air, or the capped piece of vent piping it is on. Null: no vent of its own. */
export function ownVentState(els: Elements, part: PartInstance, acceptAav: boolean): "open" | ClosedVent | null {
  const def = partDefOf(els, part);
  if (!def) return null;
  let closed: ClosedVent | null = null;
  for (const c of resolveConnectors(def, part.values)) {
    if (c.domain !== "pipe" || serviceOf(c.systemKind) !== "vent") continue;
    for (const nb of runNeighbours(els, `${part.id}#${c.id}`)) {
      if (!reachesVentThroughFittings(els, nb, acceptAav ? part.levelId : undefined)) continue;
      const piece = closedVentOf(els, nb);
      if (!piece) return "open";
      closed ??= piece;
    }
  }
  return closed;
}

/** The fixture has a vent of its own, or a valve, that isn't capped. */
export const fixtureHasOpenVent = (els: Elements, part: PartInstance): boolean => ownVentState(els, part, true) === "open";
