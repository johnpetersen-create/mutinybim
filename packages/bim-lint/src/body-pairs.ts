// SPDX-License-Identifier: Apache-2.0
import { partMountState, isPartMount, sizeWidth, segmentOuterDiameterMm, END_INVERT_KEY, START_INVERT_KEY, isMemberPort, organizationOf, partIsSlab, phasesCoexist, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { verticalSpan } from "./geometry/convex";
import type { BodyRecord } from "./index-state";
import { clashSize, isSweptElbow, type BodyRole } from "./shapes";

type Elements = ModelState["elements"];

/** One body of a pair: its element, unset for a linked one, and what the clash check reads it as, unset when its shape isn't known. */
interface PairBody {
  readonly el: BimElement | undefined;
  readonly role: BodyRole | BodyRecord["kind"] | undefined;
}

/** A member brought in from IFC: the only part that is architecture and no slab. */
export function isMemberPart(elements: Elements, { el, role }: PairBody): boolean {
  return role === "architecture" && el?.kind === "part" && !partIsSlab(elements, el);
}

/** A part no trade's category claims, such as a panel, a plate or a covering, and that isn't building fabric or structure itself. */
function isGenericPiece(elements: Elements, { el, role }: PairBody): boolean {
  const type = el?.kind === "part" ? elements[el.typeId] : undefined;
  return (role === "mep" || role === undefined) && type?.kind === "part_type" && type.definition.category === "generic";
}

/**
 * Whether a pair is held to the clearance and the tolerance to structure, instead of those between services. It is when
 * either body is a wall, a slab, a roof or structure, whether or not the other's shape is known. A generic piece beside a member brought in from IFC is the
 * exception: a panel stands close to its own mullion. The clash check and `clearanceEvidence` both ask here.
 */
export function heldToStructure(elements: Elements, a: PairBody, b: PairBody): boolean {
  const building = ({ role }: PairBody) => role === "architecture" || role === "structure" || role === "roof";
  if (!building(a) && !building(b)) return false;
  return !((isMemberPart(elements, a) && isGenericPiece(elements, b)) || (isMemberPart(elements, b) && isGenericPiece(elements, a)));
}

/** Keep the common no-demolition fast path shared by clash pairs and placement queries.
 * A linked surface has no native phase history. */
export function coexist(model: Pick<ModelState, "elements" | "connections">, a: string, b: string | null): boolean {
  if (b === null) return true;
  const ea = model.elements[a];
  const eb = model.elements[b];
  if (!ea || !eb || (ea.phaseDemolished === undefined && eb.phaseDemolished === undefined)) return true;
  return phasesCoexist(organizationOf(model), ea, eb);
}

/** Gravity reach stationing runs to the junction centre, so adjacent
 * barrels can overlap there. Never exempt parallel or returning pipes. */
function meetsInsideJunction(a: BimElement | undefined, b: BimElement | undefined, part: BimElement, elements: Elements, body?: Pick<BodyRecord, "pieces">): boolean {
  if (part.kind !== "part" || a?.kind !== "run_segment" || b?.kind !== "run_segment" || !body ||
      a.domain !== "pipe" || b.domain !== "pipe" || a.systemId !== b.systemId ||
      a.levelId !== b.levelId || a.levelId !== part.levelId) return false;
  const level = elements[part.levelId];
  if (level?.kind !== "level") return false;
  const away = (run: typeof a) => {
    if (run.flex || (run.size.shape !== "pipe" && run.size.shape !== "round")) return;
    const port = run.links.start?.elementId === part.id ? "start" : "end";
    const link = run.links[port];
    if (!link || link.elementId !== part.id || part.links?.[link.port]?.elementId !== run.id || part.links[link.port]?.port !== port) return;
    if (!Number.isFinite(run.values?.[port === "start" ? START_INVERT_KEY : END_INVERT_KEY])) return;
    const here = run[port];
    const offset = Math.hypot(here.x - part.position.x, here.y - part.position.y);
    if (offset > 0.01) return;
    const far = port === "start" ? run.end : run.start;
    const length = Math.hypot(far.x - here.x, far.y - here.y);
    if (!(length > 0)) return;
    const radius = Math.max(segmentOuterDiameterMm(run), sizeWidth(clashSize(run.size, run.insulation))) / 2;
    return { x: (far.x - here.x) / length, y: (far.y - here.y) / length,
      z: level.elevationMm + here.z, slope: (far.z - here.z) / length, radius, offset };
  };
  const u = away(a), v = away(b);
  if (!u || !v) return false;
  // Beyond this disk, at least one ray is farther than its pipe radius.
  const sine = Math.sqrt(Math.max(0, (1 - u.x * v.x - u.y * v.y) / 2));
  if (!(sine > 0)) return false;
  const radius = Math.max(u.radius + u.offset, v.radius + v.offset) / sine;
  // A sloping barrel can extend past the disk by its radius. Bound both
  // vertical envelopes, then test their common band in ONE real solid.
  const band = (p: typeof u) => {
    const end = p.z + (radius + p.radius + p.offset) * p.slope;
    return { low: Math.min(p.z, end) - p.radius, high: Math.max(p.z, end) + p.radius };
  };
  const first = band(u), second = band(v);
  const low = Math.max(first.low, second.low), high = Math.min(first.high, second.high);
  if (!(high > low)) return false;
  // A junction with a chamber or pipe holes is split round them. The pipes meet inside its whole block, as if uncut.
  return body.pieces().some(piece => {
    const span = verticalSpan(piece.uncut ?? piece, part.position.x, part.position.y, 1e-6, radius);
    return span !== null && span.lo <= low && span.hi >= high;
  });
}

function neighbours(el: BimElement | undefined, elements: Elements): string[] {
  if (!el) return [];
  switch (el.kind) {
    case "run_segment":
      return [el.links.start?.elementId, el.links.end?.elementId, ...el.branches].filter((x): x is NonNullable<typeof x> => x !== undefined) as string[];
    case "run_fitting":
      return [...el.ports.map((p) => p.link?.elementId), el.host?.segmentId].filter((x): x is NonNullable<typeof x> => x !== undefined) as string[];
    case "part": {
      // Bearing links prove intent only. Still check solid interference and access.
      const type = elements[el.typeId];
      const members = type?.kind === "part_type" ? type.definition.connectors.filter(isMemberPort) : [];
      return Object.entries(el.links ?? {}).filter(([port]) => !members.some(c => c.id === port)).map(([, r]) => r.elementId as string);
    }
    default:
      return [];
  }
}

/** The same physical joint is exempt in clash checks and in clearance schedules. */
export function bodyJoint(model: Pick<ModelState, "elements">, body: (id: string) => Pick<BodyRecord, "pieces"> | undefined): (a: string, b: string) => boolean {
  const seatedOn = (el: BimElement | undefined, id: string): boolean =>
    el?.kind === "part" && isPartMount(el.host) && el.host.elementId === id && partMountState(model, el)?.status === "seated";
  const elements = model.elements;
  const neighbourCache = new Map<string, Set<string>>();
  const near = (id: string): Set<string> => {
    let set = neighbourCache.get(id);
    if (!set) {
      set = new Set(neighbours(elements[id], elements));
      neighbourCache.set(id, set);
    }
    return set;
  };
  // A swept elbow reaches into the straight leg it shares with the next
  // fitting. The branch or offset at that fitting belongs to the same
  // joint. Stop there: a farther leg can loop back and cross the bend.
  const nextToBend = (bend: BimElement | undefined, run: BimElement | undefined): boolean => {
    if (bend?.kind !== "run_fitting" || run?.kind !== "run_segment" || run.flex ||
        run.systemId !== bend.systemId || !isSweptElbow(bend)) return false;
    for (const leg of near(bend.id)) {
      const shared = elements[leg];
      if (shared?.kind !== "run_segment" || shared.flex) continue;
      for (const fitting of near(run.id)) {
        if (elements[fitting]?.kind === "run_fitting" && near(leg).has(fitting)) return true;
      }
    }
    return false;
  };
  return (a, b) => {
    const na = near(a);
    if (na.has(b) || near(b).has(a)) return true;
    // A mount may be assigned without seating the part. Keep reporting
    // contact until the part is actually at the requested mount.
    if (seatedOn(elements[a], b) || seatedOn(elements[b], a)) return true;
    // Both joined to the same run segment or fitting, or across a fitting-to-fitting pair
    // (e.g. an elbow immediately followed by a reducer/transition between two resized legs):
    // they meet by design.
    const nb = near(b);
    for (const m of na) {
      const shared = elements[m];
      const k = shared?.kind;
      if (shared?.kind === "part" && nb.has(m) && meetsInsideJunction(elements[a], elements[b], shared, elements, body(m))) return true;
      if ((k === "run_fitting" || k === "run_segment") && (near(m).has(b) || nb.has(m))) return true;
      if (k === "run_fitting") {
        for (const m2 of near(m)) {
          if (elements[m2]?.kind === "run_fitting" && (near(m2).has(b) || nb.has(m2))) return true;
        }
      }
    }
    return nextToBend(elements[a], elements[b]) || nextToBend(elements[b], elements[a]);
  };
}
