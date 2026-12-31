import { add3, dot3, len3, scale3, sub3, unit3 } from "../routing/geometry";
import { levelElevationOf } from "../routing/levels-across";
import { nominalInOf, slopeInPerFt } from "../routing/pipe/gravity";
import { leastSlopeFor, pipeSegmentIssues } from "../routing/pipe/run-checks";
import { sizeWidth } from "../routing/rules";
import { runOuterSize } from "../routing/run-insulation";
import { runLabel } from "../routing/run-label";
import { routingIssues } from "../routing/validate";
import { ELBOW_FITTING_TYPE } from "../routing/stretch-commands";
import type { RunPoint, RunSegment } from "../routing/types";
import { draftElements } from "../store";
import type { BimElement, ElementId, ModelSettings, ModelState } from "../types";
import type { PlannedFitting } from "./extension-origins";

/**
 * Drains a file draws level, or flatter than their system asks for. They come in as drawn, each with its slope at
 * import (`ifcSlopeAtImport`), and the slope check takes one down to that slope and no flatter.
 *
 * Where a fitting between two such pipes stays on the linked model, nothing in the model says they meet, and their
 * bodies overlap where the fitting would be, which reads as a clash. So of two overlapping runs of one system with no
 * joint between them, one drain that only came in for its import slope is left out (`overlappingFlatDrains`).
 */

type Elements = Readonly<Record<string, BimElement>>;
/** How deep two runs may overlap and still only touch, mm: what the clash check takes as contact. */
const TOUCH_MM = 0.1;

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

const isFlatDrain = (el: BimElement | undefined): el is RunSegment => el?.kind === "run_segment" && el.provenance?.ifcSlopeAtImport !== undefined;

/**
 * Gives each drain the pipe checks refuse only for its slope the slope it is drawn at. A bend that lengthened a drain
 * also gets the slope that drain needs: if the bend is refused, the drain's own ends come back and are asked again
 * (`restoreRunEnds`). Answers what to tell the person, or null.
 */
export function keepFlatDrains(records: readonly BimElement[], model: ModelState, replace: (r: BimElement) => void): string | null {
  let elements: Record<string, BimElement> | null = null;
  let count = 0;
  const within = () => {
    if (elements) return elements;
    elements = draftElements(model.elements);
    for (const have of records) elements[have.id] = have;
    return elements;
  };
  const issues = (r: RunSegment) => pipeSegmentIssues(within(), r).length;
  const at = (r: RunSegment, inPerFt: number): RunSegment => ({ ...r, provenance: { ...r.provenance, ifcSlopeAtImport: inPerFt } });
  for (const r of records) {
    if (r.kind === "run_fitting") {
      const planned: PlannedFitting = r;
      if (!planned.extensionOrigins) continue;
      const extensionOrigins = planned.extensionOrigins.map((origin) => {
        const run = within()[origin.segmentId];
        const system = run?.kind === "run_segment" && run.domain === "pipe" ? within()[run.systemId] : undefined;
        if (run?.kind !== "run_segment" || system?.kind !== "mep_system") return origin;
        const level: RunSegment = { ...run, end: { ...run.end, z: run.start.z } };
        return issues(level) > 0 && issues(at(level, 0)) === 0 ? { ...origin, leastInPerFt: leastSlopeFor(within(), system, nominalInOf(run.size)) } : origin;
      });
      const next: PlannedFitting = { ...planned, extensionOrigins };
      if (extensionOrigins.some((o) => o.leastInPerFt !== undefined)) replace(next);
      continue;
    }
    if (r.kind !== "run_segment" || r.domain !== "pipe" || r.flex) continue;
    if (issues(r) === 0) continue;
    const kept = at(r, slopeInPerFt(r));
    if (issues(kept) > 0) continue;
    replace(kept);
    count++;
  }
  if (count === 0) return null;
  return `${count === 1 ? "1 drain is" : `${count} drains are`} level or flatter than ${count === 1 ? "its system asks" : "their systems ask"} for. ${count === 1 ? "If it comes in, it keeps" : "The ones that come in keep"} the file's slope, and no edit can make ${count === 1 ? "it" : "one"} flatter than it came in. Check that the file means ${count === 1 ? "it" : "them"}`;
}

interface Barrel { readonly run: RunSegment; readonly mid: RunPoint; readonly along: RunPoint; readonly half: number; readonly r: number; readonly lo: RunPoint; readonly hi: RunPoint }

function barrel(elements: Elements, run: RunSegment): Barrel | null {
  const v = sub3(run.end, run.start);
  const length = len3(v);
  if (length < 1e-6) return null;
  const r = sizeWidth(runOuterSize(run.size, run.insulation)) / 2;
  const mid = add3(scale3(add3(run.start, run.end), 0.5), { x: 0, y: 0, z: levelElevationOf(elements, run.levelId) });
  const reach = { x: Math.abs(v.x) / 2 + r, y: Math.abs(v.y) / 2 + r, z: Math.abs(v.z) / 2 + r };
  return { run, mid, along: scale3(v, 1 / length), half: length / 2, r, lo: sub3(mid, reach), hi: add3(mid, reach) };
}

/**
 * How deep two round, square-ended runs overlap, mm: the least width they share seen along any direction, 0 or less
 * when they are apart. Tried along the directions that decide it for most pairs, then narrowed from the best of them.
 */
export function barrelOverlapMm(a: Omit<Barrel, "run" | "lo" | "hi">, b: Omit<Barrel, "run" | "lo" | "hi">, enough = -Infinity): number {
  const d = sub3(b.mid, a.mid);
  const reach = (c: typeof a, n: RunPoint): number => {
    const k = Math.min(1, Math.abs(dot3(c.along, n)));
    return c.half * k + c.r * Math.sqrt(1 - k * k);
  };
  const at = (n: RunPoint): number => reach(a, n) + reach(b, n) - Math.abs(dot3(d, n));
  const w = cross3(a.along, b.along);
  const tries = [a.along, b.along, w, cross3(a.along, w), cross3(b.along, w), d, cross3(a.along, cross3(a.along, d)), cross3(b.along, cross3(b.along, d)), add3(a.along, b.along), sub3(a.along, b.along)]
    .filter((n) => len3(n) > 1e-6).map(unit3).map((n) => ({ n, mm: at(n) })).sort((x, y) => x.mm - y.mm);
  let least = Infinity;
  for (const start of tries.slice(0, 4)) {
    let best = start;
    for (let step = 0.3; step > 1e-5; ) {
      if (Math.min(least, best.mm) <= enough) return Math.min(least, best.mm);
      const side = unit3(cross3(best.n, Math.abs(best.n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 }));
      const up = cross3(best.n, side);
      const from = best;
      for (let i = 0; i < 8; i++) {
        const n = unit3(add3(from.n, add3(scale3(side, step * Math.cos((i * Math.PI) / 4)), scale3(up, step * Math.sin((i * Math.PI) / 4)))));
        const mm = at(n);
        if (mm < best.mm) best = { n, mm };
      }
      if (best === from) step /= 2;
    }
    least = Math.min(least, best.mm);
  }
  return least;
}

/** The axis along which these stand furthest apart for their length, so that a sweep along it meets the fewest. */
function sweepAxis(list: readonly Barrel[]): "x" | "y" | "z" {
  const spread = (k: "x" | "y" | "z") => {
    let [from, to, own] = [Infinity, -Infinity, 0];
    for (const b of list) [from, to, own] = [Math.min(from, b.lo[k]), Math.max(to, b.hi[k]), own + b.hi[k] - b.lo[k]];
    return (to - from) / own;
  };
  return (["x", "y", "z"] as const).reduce((best, k) => (spread(k) > spread(best) ? k : best));
}

/** Every two runs of one system whose bodies overlap, at least one of them a drain that `mayGo`. */
function overlaps(elements: Elements, among: readonly BimElement[], mayGo: (r: RunSegment) => boolean = isFlatDrain): Array<readonly [RunSegment, RunSegment]> {
  const systems = new Set(among.flatMap((r) => (r.kind === "run_segment" && mayGo(r) ? [r.systemId] : [])));
  const bySystem = new Map<ElementId, Barrel[]>();
  for (const el of among) {
    if (el.kind !== "run_segment" || el.domain !== "pipe" || el.flex || !systems.has(el.systemId)) continue;
    const b = barrel(elements, el);
    if (!b) continue;
    const list = bySystem.get(el.systemId);
    if (list) list.push(b);
    else bySystem.set(el.systemId, [b]);
  }
  const out: Array<readonly [RunSegment, RunSegment]> = [];
  for (const list of bySystem.values()) {
    const k = sweepAxis(list);
    list.sort((a, b) => a.lo[k] - b.lo[k]);
    list.forEach((a, i) => {
      const goes = mayGo(a.run);
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!b || b.lo[k] > a.hi[k]) break;
        if (b.lo.x > a.hi.x || a.lo.x > b.hi.x || b.lo.y > a.hi.y || a.lo.y > b.hi.y || b.lo.z > a.hi.z || a.lo.z > b.hi.z) continue;
        if (!goes && !mayGo(b.run)) continue;
        if (barrelOverlapMm(a, b, TOUCH_MM) > TOUCH_MM) out.push(a.run.id < b.run.id ? [a.run, b.run] : [b.run, a.run]);
      }
    });
  }
  return out;
}

/**
 * Runs that overlap and may stay apart in the model: they have to land together, so that the check sees both. Counts a
 * drain that may turn out flat only once its bend is refused. `into`: the model they land on, for the height of its levels.
 */
export function flatDrainOverlaps(records: readonly BimElement[], into: Elements = {}): Array<readonly [ElementId, ElementId]> {
  const flat = new Set<ElementId>();
  for (const r of records) {
    if (isFlatDrain(r)) flat.add(r.id);
    const planned: PlannedFitting | undefined = r.kind === "run_fitting" ? r : undefined;
    for (const o of planned?.extensionOrigins ?? []) if (o.leastInPerFt !== undefined) flat.add(o.segmentId);
  }
  if (flat.size === 0) return [];
  const elements = draftElements(into);
  for (const r of records) elements[r.id] = r;
  return overlaps(elements, records, (r) => flat.has(r.id)).map(([a, b]) => [a.id, b.id]);
}

/**
 * What the routing checks find on the landing runs and fittings of each system a flat drain lands in, as a model just
 * opened reads them. A level pipe has no fall to show which way it flows. A model at work takes that from its flow
 * trees; one just opened has none yet, and can answer the other way round. A fitting has to hold in both.
 */
export function openedModelIssues(elements: Elements, landing: ReadonlySet<ElementId>, settings: ModelSettings): Array<{ readonly message: string; readonly elementIds: readonly ElementId[] }> {
  const systems = new Set([...landing].flatMap((id) => { const r = elements[id]; return isFlatDrain(r) ? [r.systemId] : []; }));
  if (systems.size === 0) return [];
  // A copy has no flow trees of its own.
  const opened = draftElements(elements);
  const issues: Parameters<typeof routingIssues>[3] = [];
  for (const id of landing) {
    const el = opened[id];
    if ((el?.kind === "run_segment" || el?.kind === "run_fitting") && systems.has(el.systemId)) routingIssues(opened, el, settings, issues);
  }
  return issues;
}

const joinsOf = (el: BimElement | undefined): ElementId[] =>
  el?.kind === "run_segment" ? [el.links.start?.elementId, el.links.end?.elementId, ...el.branches].filter((id) => id !== undefined)
    : el?.kind === "run_fitting" ? [...el.ports.map((p) => p.link?.elementId), el.host?.segmentId].filter((id) => id !== undefined) : [];

/** Whether two runs meet at a joint of the model, as the clash check reads one (`bodyJoint` in bim-lint). */
function meetAtJoint(elements: Elements, a: RunSegment, b: RunSegment): boolean {
  const fittingsBy = (id: ElementId) => joinsOf(elements[id]).filter((x) => elements[x]?.kind === "run_fitting");
  const [na, nb] = [joinsOf(a), joinsOf(b)];
  if (na.includes(b.id) || nb.includes(a.id)) return true;
  for (const m of na) {
    if (nb.includes(m) && (elements[m]?.kind === "run_fitting" || elements[m]?.kind === "run_segment")) return true;
    if (elements[m]?.kind === "run_fitting" && fittingsBy(m).some((f) => nb.includes(f))) return true;
  }
  // A bend drawn round its corner reaches into the leg it shares with the next fitting.
  const pastBend = (from: readonly ElementId[], to: readonly ElementId[]) => from.some((id) => {
    const bend = elements[id];
    return bend?.kind === "run_fitting" && bend.fittingType === ELBOW_FITTING_TYPE && !!bend.family && bend.ports.every((p) => len3(sub3(bend.position, p.position)) < 1)
      && joinsOf(bend).some((leg) => fittingsBy(leg).some((f) => to.includes(f)));
  });
  return pastBend(na, nb) || pastBend(nb, na);
}

/**
 * The flat drains among `landing` to leave out so that no two overlapping runs of a system are left with no joint between
 * them, each with why. Of a pair, the one that loses least goes: fewest joins, then the shortest, then by id. A run that
 * comes in without an import slope never goes. `elements` is the model with `landing` in it.
 */
export function overlappingFlatDrains(elements: Elements, landing: ReadonlySet<ElementId>): Array<{ readonly id: ElementId; readonly reason: string }> {
  if (![...landing].some((id) => isFlatDrain(elements[id]))) return [];
  const mayGo = (r: RunSegment) => landing.has(r.id) && isFlatDrain(r);
  const pairs = overlaps(elements, Object.values(elements), mayGo).filter(([a, b]) => !meetAtJoint(elements, a, b))
    .sort(([a, b], [c, d]) => Number(mayGo(a) && mayGo(b)) - Number(mayGo(c) && mayGo(d)) || (a.id < c.id ? -1 : a.id > c.id ? 1 : b.id < d.id ? -1 : 1));
  const loses = (r: RunSegment) => [joinsOf(r).length, len3(sub3(r.end, r.start))] as const;
  const first = (a: RunSegment, b: RunSegment): RunSegment => {
    if (!mayGo(a) || !mayGo(b)) return mayGo(a) ? a : b;
    const [[ja, la], [jb, lb]] = [loses(a), loses(b)];
    return (ja - jb || (Math.abs(la - lb) < 0.01 ? 0 : la - lb)) <= 0 ? a : b;
  };
  const out = new Set<ElementId>();
  for (const [a, b] of pairs) if (!out.has(a.id) && !out.has(b.id)) out.add(first(a, b).id);
  // One left out for a run that then went for another pair can stay after all.
  for (const id of [...out].reverse()) if (pairs.every(([a, b]) => (a.id !== id && b.id !== id) || out.has(a.id === id ? b.id : a.id))) out.delete(id);
  return [...out].map((id) => {
    const pair = pairs.find(([a, b]) => (a.id === id && !out.has(b.id)) || (b.id === id && !out.has(a.id)));
    const other = pair && (pair[0].id === id ? pair[1] : pair[0]);
    return { id, reason: `It is level or flatter than its system asks for, and overlaps the ${other ? runLabel(elements, other) : "next pipe"} with no fitting between them in this model. The model would show that as a clash, so this one stays on the linked model` };
  });
}
