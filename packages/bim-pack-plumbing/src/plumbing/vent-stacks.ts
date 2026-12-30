import {
  elementsOfKind,
  isVerticalLeg,
  levelElevationOf,
  loadPointTotals,
  mergePipeDesign,
  primaryQuantity,
  runEndOf,
  runNeighbours as systemRunNeighbours,
  type BimElement,
  type ElementId,
  type MepSystem,
  type PartInstance,
  type RunSegment,
  type ServesRuleDef,
} from "@permitzip/bim-kernel";
import { isAirAdmittanceValvePart, isAirAdmittanceVent } from "../checks/venting";
import { pipeLoadWalk, pipeNodeId, type PipeLoadWalk } from "../routing/pipe/hydraulics";
import { stackAt, stackChainAt, stacksOf, type StackView } from "./stacks";

type Elements = Readonly<Record<string, BimElement>>;
type Node = string;

const MM_PER_FT = 304.8;
const CO_LOCATED_TOL_MM = 150;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A stack vent rises from the top of the stack: a vent joining within this of the stack's top continues it. */
export const STACK_TOP_TOLERANCE_MM = 300;

/** 906.1 / 904.5 stack-level vent classification. */
export type VentStackKind = "stack_vent" | "vent_stack" | "vent_header";

export interface VentPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface VentTree {
  readonly root: Node;
  readonly order: readonly Node[];
  readonly parent: ReadonlyMap<Node, Node | null>;
  readonly children: ReadonlyMap<Node, readonly Node[]>;
}

export interface SanitaryWalkView {
  readonly systemId: ElementId;
  readonly walks: readonly PipeLoadWalk[];
}

/** Where a vent connection drains: its sanitary walk node, the units it brings, and the stack it reaches. */
export interface VentServedConnection {
  readonly node: Node;
  readonly dfu: number;
  readonly sanitary: { readonly view: SanitaryWalkView; readonly walk: PipeLoadWalk; readonly node: Node } | null;
  /** The drainage stack the connection's drain reaches first on its way to the outfall, if any. */
  readonly stack: StackView | null;
  /** The vent joins that stack's own pipe (a stack vent or vent stack connection), not a fixture or a horizontal drain. */
  readonly onStack: boolean;
  /** The vent joins a horizontal drain directly (a relief vent). */
  readonly onDrain: boolean;
}

export interface VentStackNodeInfo {
  readonly kind: VentStackKind;
  /** Drainage stacks this vent serves, deduplicated and ordered by stack number then key. */
  readonly servedStacks: readonly StackView[];
  /**
   * Vented DFU carried: each served drainage stack's base DFU (or its vented fixtures' DFU when
   * the catalog has no base total), plus any loose non-stack fixtures, or at least the relieved
   * horizontal drain load. Null when no DFU is known on any served stack or fixture.
   */
  readonly ventedDfu: number | null;
}

export interface VentComponentWalk {
  readonly nodes: ReadonlySet<Node>;
  readonly rootNode: Node;
  readonly noTerminal: boolean;
  readonly valveEnds: ReadonlySet<string>;
  readonly tree: VentTree;
  readonly served: ReadonlyMap<Node, VentServedConnection>;
  readonly at: ReadonlyMap<Node, VentPoint>;
  readonly d0: ReadonlyMap<Node, number>;
  readonly beyond: ReadonlyMap<Node, { readonly served: readonly VentServedConnection[]; readonly farFt: number }>;
  readonly stackClass: ReadonlySet<Node>;
  readonly nodeInfo: ReadonlyMap<Node, VentStackNodeInfo>;
  readonly drainSegmentOf: ReadonlyMap<Node, RunSegment>;
}

export interface VentStackIndex {
  /** Stack-level vent info per vent pipe, vent fitting, or VTR part id. */
  readonly byElement: ReadonlyMap<ElementId, VentStackNodeInfo>;
  /** Stack-level vent info aggregated per vertical vent StackView key (so all pieces of a vent stack agree). */
  readonly byStackKey: ReadonlyMap<ElementId, VentStackNodeInfo>;
  /** Reverse lookup: drainage stack key -> canonical vent stack / vent header / VTR element ids. */
  readonly ventedByDrainStack: ReadonlyMap<ElementId, readonly ElementId[]>;
  /** Canonical non-part vent server ids (vertical vent stack keys & standalone vent headers), for SERVES_RULE_POINT. */
  readonly canonicalNonPartServers: readonly ElementId[];
}

export interface StackFinder {
  own(n: Node): StackView | null;
  via(walk: PipeLoadWalk, n: Node): StackView | null;
}

/** Vents are read with the drains they relieve: a vent takeoff on a drain is followed onto that drain. */
const ventNeighbours = (elements: Elements, node: string): string[] => systemRunNeighbours(elements, node, { acrossSystems: true });

export const isVerticalVentSeg = (s: RunSegment): boolean =>
  isVerticalLeg({ x: s.end.x - s.start.x, y: s.end.y - s.start.y, z: s.end.z - s.start.z });

export const ventDist3 = (a: VentPoint, b: VentPoint): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function ventSegOf(elements: Elements, n: Node): RunSegment | null {
  if (n.includes("#")) return null;
  const el = elements[n];
  return el?.kind === "run_segment" && el.size.shape === "pipe" ? el : null;
}

function absZ(elements: Elements, seg: RunSegment, zMm: number): number {
  return levelElevationOf(elements, seg.levelId) + zMm;
}

export function ventEndPoint(elements: Elements, seg: RunSegment, end: "start" | "end"): VentPoint {
  return { x: seg[end].x, y: seg[end].y, z: absZ(elements, seg, seg[end].z) };
}

export function ventNearestEnd(elements: Elements, seg: RunSegment, to: VentPoint): VentPoint {
  const a = ventEndPoint(elements, seg, "start");
  const b = ventEndPoint(elements, seg, "end");
  return ventDist3(a, to) <= ventDist3(b, to) ? a : b;
}

/** The open air end of a root vent pipe: its unlinked end, the higher if both are. */
export function ventRootEndOf(elements: Elements, seg: RunSegment): VentPoint {
  const a = ventEndPoint(elements, seg, "start");
  const b = ventEndPoint(elements, seg, "end");
  if (!seg.links.start && seg.links.end) return a;
  if (!seg.links.end && seg.links.start) return b;
  return a.z >= b.z ? a : b;
}

/** Where a walk node sits: a fitting's position, a part's insertion, a load point's host end. */
export function ventPointOf(elements: Elements, n: Node): VentPoint | null {
  const el = elements[n.includes("#") ? pipeNodeId(n) : n];
  const floor = (levelId: string) => {
    const level = elements[levelId];
    return level?.kind === "level" ? level.elevationMm : 0;
  };
  if (el?.kind === "run_fitting") return { x: el.position.x, y: el.position.y, z: floor(el.levelId) + el.position.z };
  if (el?.kind === "part") return { x: el.position.x, y: el.position.y, z: floor(el.levelId) + el.offsetMm };
  if (el?.kind === "load_point") {
    const at = runEndOf(el);
    const host = at ? elements[at.elementId] : undefined;
    if (at && host?.kind === "run_segment" && (at.port === "start" || at.port === "end")) return ventEndPoint(elements, host, at.port);
    return host ? ventPointOf(elements, host.id) : null;
  }
  return null;
}

/** Where child `n` leaves pipe `seg`: its fitting or load point, else the end of the child nearest the pipe. */
export function ventAttachPoint(elements: Elements, seg: RunSegment, n: Node, entry: VentPoint): VentPoint {
  const p = ventPointOf(elements, n);
  if (p) return p;
  const child = ventSegOf(elements, n);
  if (!child) return ventNearestEnd(elements, seg, entry);
  const far = ventEndPoint(
    elements,
    seg,
    ventDist3(ventEndPoint(elements, seg, "start"), entry) <= ventDist3(ventEndPoint(elements, seg, "end"), entry) ? "end" : "start",
  );
  const a = ventEndPoint(elements, child, "start");
  const b = ventEndPoint(elements, child, "end");
  if (ventDist3(a, far) < 1 || ventDist3(b, far) < 1) return far;
  return Math.min(ventDist3(a, entry), ventDist3(a, far)) <= Math.min(ventDist3(b, entry), ventDist3(b, far)) ? a : b;
}

function treeFrom(
  elements: Elements,
  nodes: ReadonlySet<Node>,
  root: Node,
  expand: (n: Node) => boolean,
  extra: (n: Node) => readonly Node[],
): VentTree {
  const parent = new Map<Node, Node | null>([[root, null]]);
  const children = new Map<Node, Node[]>();
  const order: Node[] = [];
  const queue: Node[] = [root];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n === undefined) break;
    order.push(n);
    const kids: Node[] = [];
    if (expand(n)) {
      for (const m of [...ventNeighbours(elements, n), ...extra(n)].sort()) {
        if (!nodes.has(m) || parent.has(m)) continue;
        parent.set(m, n);
        kids.push(m);
        queue.push(m);
      }
    }
    children.set(n, kids);
  }
  return { root, order, parent, children };
}

/** Whether a part is a vent terminal (VTR or open vent cap) rather than a fixture, drain device, or AAV. */
export function isVentTerminalPart(elements: Elements, part: PartInstance): boolean {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return false;
  const connectors = type.definition.connectors;
  if (!connectors.some((c) => c.domain === "pipe" && c.systemKind === "vent")) return false;
  if (connectors.some((c) => primaryQuantity(c.systemKind) === "dfu" || c.systemKind === "storm")) return false;
  return !isAirAdmittanceValvePart(elements, part);
}

/** Walk every DFU-primary drainage system once so vent connections can resolve their drainage stacks and loads. */
export function sanitaryWalkViews(elements: Elements): SanitaryWalkView[] {
  const out: SanitaryWalkView[] = [];
  const segsBySystem = new Map<string, RunSegment[]>();
  for (const seg of elementsOfKind(elements, "run_segment")) {
    const list = segsBySystem.get(seg.systemId);
    if (list) list.push(seg);
    else segsBySystem.set(seg.systemId, [seg]);
  }
  for (const s of elementsOfKind(elements, "mep_system")) {
    if (primaryQuantity(s.systemKind) !== "dfu") continue;
    const design = mergePipeDesign(undefined, s.design?.pipe);
    const seen = new Set<string>();
    const walks: PipeLoadWalk[] = [];
    for (const seg of segsBySystem.get(s.id) ?? []) {
      if (seen.has(seg.id)) continue;
      const lw = pipeLoadWalk(elements, s, seg.id, design, []);
      for (const id of lw.memberIds) seen.add(id);
      walks.push(lw);
    }
    if (walks.length > 0) out.push({ systemId: s.id, walks });
  }
  return out;
}

function findSanitary(
  views: readonly SanitaryWalkView[],
  match: (walk: PipeLoadWalk, n: Node) => boolean,
): VentServedConnection["sanitary"] {
  for (const view of views) {
    for (const walk of view.walks) {
      for (const n of walk.walk.order) {
        if (match(walk, n)) return { view, walk, node: n };
      }
    }
  }
  return null;
}

/**
 * The drainage stacks sanitary walk nodes belong to, read from the same stack
 * catalog `plumbing.manageStack` lists (its DFU at the base is what 906.1
 * sizes a stack vent on). Memoised per model read.
 */
export function stackFinderFor(elements: Elements): StackFinder {
  const byElement = new Map<string, StackView | null>();
  const own = (n: Node): StackView | null => {
    if (n.includes("#")) return null;
    const el = elements[n];
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") return null;
    let s = byElement.get(n);
    if (s === undefined) {
      s = stackAt(elements, n as ElementId);
      byElement.set(n, s);
    }
    return s;
  };
  const viaMemo = new Map<PipeLoadWalk, Map<Node, StackView | null>>();
  const via = (walk: PipeLoadWalk, n: Node): StackView | null => {
    let memo = viaMemo.get(walk);
    if (!memo) viaMemo.set(walk, (memo = new Map<Node, StackView | null>()));
    const path: Node[] = [];
    let found: StackView | null = null;
    for (let a: Node | null | undefined = n; a !== null && a !== undefined; a = walk.walk.parent.get(a)) {
      const known = memo.get(a);
      if (known !== undefined) {
        found = known;
        break;
      }
      path.push(a);
      const s = own(a);
      if (s) {
        found = s;
        break;
      }
    }
    for (const p of path) memo.set(p, found);
    return found;
  };
  return { own, via };
}

/**
 * The units on the stacks a vent serves: each stack's DFU at its base (the
 * stack catalog's number); a stack the catalog can't total counts the units
 * vented on it instead.
 */
export function sumStackDfu(stacksServed: readonly StackView[], served: readonly VentServedConnection[]): number {
  let sum = 0;
  for (const s of stacksServed) {
    const base = s.dfuAtBase;
    sum += base !== null && base > 0 ? base : served.filter((x) => x.stack?.key === s.key).reduce((t, x) => t + x.dfu, 0);
  }
  return sum;
}

/** The sanitary pipe segment where every served connection's drain comes together (LCA on a single walk). */
export function commonDrainSegment(elements: Elements, served: readonly VentServedConnection[]): RunSegment | null {
  const withDrain = served.map((s) => s.sanitary).filter((s): s is NonNullable<VentServedConnection["sanitary"]> => s !== null);
  const first = withDrain[0];
  if (!first) return null;
  const sameWalk = withDrain.every((s) => s.walk === first.walk);
  const ancestors = (walk: PipeLoadWalk, n: Node): Node[] => {
    const out: Node[] = [];
    for (let a: Node | null | undefined = n; a !== null && a !== undefined; a = walk.walk.parent.get(a)) out.push(a);
    return out;
  };
  const firstSeg = (walk: PipeLoadWalk, from: Node): RunSegment | null => {
    for (const a of ancestors(walk, from)) {
      const seg = ventSegOf(elements, a);
      if (seg) return seg;
    }
    return null;
  };
  if (sameWalk) {
    const lists = withDrain.map((s) => ancestors(first.walk, s.node));
    const others = lists.slice(1).map((l) => new Set(l));
    const meet = (lists[0] ?? []).find((a) => others.every((o) => o.has(a))) ?? null;
    if (meet !== null) return firstSeg(first.walk, meet);
  }
  let best: RunSegment | null = null;
  let bestMm = -1;
  for (const s of withDrain) {
    const seg = firstSeg(s.walk, s.node);
    const mm = seg?.size.shape === "pipe" ? seg.size.nominalMm : -1;
    if (seg && mm > bestMm) {
      best = seg;
      bestMm = mm;
    }
  }
  return best;
}

function sortStacks(stacks: Iterable<StackView>): StackView[] {
  return [...stacks].sort((x, y) => (x.number ?? x.key).localeCompare(y.number ?? y.key, undefined, { numeric: true }));
}

function buildNodeInfo(
  servedList: readonly VentServedConnection[],
  at: ReadonlyMap<Node, VentPoint>,
): VentStackNodeInfo {
  const byKey = new Map<string, StackView>();
  for (const s of servedList) if (s.stack) byKey.set(s.stack.key, s.stack);
  const servedStacks = sortStacks(byKey.values());
  const loose = servedList.filter((s) => s.stack === null && !s.onDrain).reduce((sum, s) => sum + s.dfu, 0);
  const drainMax = Math.max(0, ...servedList.filter((s) => s.onDrain).map((s) => s.dfu));
  const hasKnownDfu =
    servedStacks.some((s) => s.dfuAtBase !== null) || servedList.some((s) => s.dfu > 0);
  const rawDfu =
    servedStacks.length > 0
      ? Math.max(sumStackDfu(servedStacks, servedList) + loose, drainMax)
      : servedList.reduce((sum, s) => sum + s.dfu, 0);
  const ventedDfu = hasKnownDfu ? round2(rawDfu) : null;
  let kind: VentStackKind;
  if (servedStacks.length >= 2) {
    kind = "vent_header";
  } else {
    const top = servedList.some(
      (s) => s.onStack && s.stack !== null && (at.get(s.node)?.z ?? -Infinity) >= s.stack.chain.topMm - STACK_TOP_TOLERANCE_MM,
    );
    kind = top ? "stack_vent" : "vent_stack";
  }
  return { kind, servedStacks, ventedDfu };
}

/**
 * Walk every connected component of one vent system, building the rooted tree,
 * served connections, developed distances, and 906.1 / 904.5 stack-level classification.
 * Shared by `sizeVentSystem` (VPC 906.1 / 904.5 sizing) and `ventStackIndex`
 * (`stack.vented_dfu` & `vents_stacks` / `vented_by` relationships).
 */
export function walkVentSystemComponents(
  elements: Elements,
  system: MepSystem,
  views: readonly SanitaryWalkView[],
  stacks: StackFinder,
): readonly VentComponentWalk[] {
  const members = new Set<string>();
  for (const el of elementsOfKind(elements, "run_segment", "run_fitting")) {
    if (el.systemId === system.id) members.add(el.id);
  }
  if (members.size === 0) return [];
  const pointsOn = new Map<string, Set<string>>();
  const pointIdsOn = new Map<string, string[]>();
  for (const lp of elementsOfKind(elements, "load_point")) {
    const end = runEndOf(lp);
    if (!end || !members.has(end.elementId)) continue;
    let at = pointsOn.get(end.elementId);
    if (!at) pointsOn.set(end.elementId, (at = new Set<string>()));
    at.add(end.port);
    const list = pointIdsOn.get(end.elementId);
    if (list) list.push(lp.id);
    else pointIdsOn.set(end.elementId, [lp.id]);
  }
  const inSystem = (n: Node) => members.has(n);
  const walkable = (n: Node): boolean => {
    if (members.has(n)) return true;
    if (n.includes("#")) return elements[pipeNodeId(n)]?.kind === "part";
    const el = elements[n];
    if (el?.kind === "load_point") {
      const end = runEndOf(el);
      return end !== null && members.has(end.elementId);
    }
    return el?.kind === "run_segment" || el?.kind === "run_fitting";
  };

  const covered = new Set<Node>();
  const components: VentComponentWalk[] = [];
  for (const start of [...members].sort()) {
    if (covered.has(start)) continue;
    const nodes = new Set<Node>([start]);
    const stack: Node[] = [start];
    while (stack.length > 0) {
      const n = stack.pop();
      if (n === undefined) break;
      if (!inSystem(n)) continue;
      for (const m of ventNeighbours(elements, n)) {
        if (nodes.has(m) || !walkable(m)) continue;
        nodes.add(m);
        stack.push(m);
      }
      for (const id of pointIdsOn.get(n) ?? []) nodes.add(id);
    }
    for (const n of nodes) covered.add(n);

    const valveEnds = new Set<string>();
    let root: { node: Node; z: number } | null = null;
    for (const n of nodes) {
      const seg = ventSegOf(elements, n);
      if (seg && seg.systemId === system.id) {
        for (const end of ["start", "end"] as const) {
          if (seg.links[end] || pointsOn.get(seg.id)?.has(end)) continue;
          const z = absZ(elements, seg, seg[end].z);
          if (!root || z > root.z + 0.5) root = { node: n, z };
        }
      } else if (n.includes("#")) {
        const part = elements[pipeNodeId(n)];
        const type = part?.kind === "part" ? elements[part.typeId] : undefined;
        const drains =
          type?.kind === "part_type" &&
          type.definition.connectors.some((c) => primaryQuantity(c.systemKind) === "dfu" || c.systemKind === "storm");
        if (part?.kind === "part" && !drains) {
          if (isAirAdmittanceVent(elements, n, part.levelId)) valveEnds.add(part.id);
          const level = elements[part.levelId];
          const z = (level?.kind === "level" ? level.elevationMm : 0) + (part.offsetMm ?? 0);
          if (!root || z > root.z + 0.5) root = { node: n, z };
        }
      }
    }
    let noTerminal = false;
    if (!root) {
      noTerminal = true;
      const highest = [...nodes]
        .map((n) => ventSegOf(elements, n))
        .filter((s): s is RunSegment => s !== null && s.systemId === system.id)
        .sort(
          (a, b) =>
            Math.max(absZ(elements, b, b.start.z), absZ(elements, b, b.end.z)) -
            Math.max(absZ(elements, a, a.start.z), absZ(elements, a, a.end.z)),
        )[0];
      if (!highest) continue;
      root = { node: highest.id, z: 0 };
    }

    const rootNode = root.node;
    const tree = treeFrom(elements, nodes, rootNode, (n) => inSystem(n) || n === rootNode, (n) => pointIdsOn.get(n) ?? []);
    const served = new Map<Node, VentServedConnection>();
    for (const n of tree.order) {
      if (n === tree.root || inSystem(n)) continue;
      const el = elements[n];
      if (el?.kind === "load_point") {
        const dfu = loadPointTotals(elements, el).dfu;
        const mark = el.mark ?? null;
        const sanitary = mark
          ? findSanitary(views, (_w, s) => {
              const other = elements[s];
              return other?.kind === "load_point" && other.id !== el.id && other.mark === mark;
            })
          : null;
        served.set(n, { node: n, dfu, sanitary, stack: sanitary ? stacks.via(sanitary.walk, sanitary.node) : null, onStack: false, onDrain: false });
      } else if (n.includes("#")) {
        const partId = pipeNodeId(n);
        const sanitary = findSanitary(views, (_w, s) => s.includes("#") && pipeNodeId(s) === partId);
        served.set(n, {
          node: n,
          dfu: sanitary ? (sanitary.walk.own.get(sanitary.node) ?? 0) : 0,
          sanitary,
          stack: sanitary ? stacks.via(sanitary.walk, sanitary.node) : null,
          onStack: false,
          onDrain: false,
        });
      } else if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
        const sanitary = findSanitary(views, (_w, s) => s === n);
        const own = sanitary ? stacks.own(n) : null;
        const fixtureDrop = el.kind === "run_segment" && isVerticalVentSeg(el) && !own;
        served.set(n, {
          node: n,
          dfu: sanitary ? (sanitary.walk.load.get(sanitary.node) ?? 0) : 0,
          sanitary,
          stack: own ?? (sanitary ? stacks.via(sanitary.walk, sanitary.node) : null),
          onStack: own !== null,
          onDrain: sanitary !== null && own === null && !fixtureDrop,
        });
      }
    }

    const at = new Map<Node, VentPoint>();
    const d0 = new Map<Node, number>();
    for (const n of tree.order) {
      const p = tree.parent.get(n);
      if (p === null || p === undefined) {
        const seg = ventSegOf(elements, n);
        at.set(n, seg ? ventRootEndOf(elements, seg) : (ventPointOf(elements, n) ?? { x: 0, y: 0, z: 0 }));
        d0.set(n, 0);
        continue;
      }
      const from = at.get(p) ?? { x: 0, y: 0, z: 0 };
      const pSeg = ventSegOf(elements, p);
      const attach = pSeg ? ventAttachPoint(elements, pSeg, n, from) : from;
      d0.set(n, (d0.get(p) ?? 0) + (pSeg ? ventDist3(from, attach) / MM_PER_FT : 0));
      const seg = ventSegOf(elements, n);
      at.set(n, seg ? ventNearestEnd(elements, seg, attach) : attach);
    }

    const isVentPipe = (n: Node) => ventSegOf(elements, n)?.systemId === system.id;
    const beyond = new Map<Node, { readonly served: VentServedConnection[]; readonly farFt: number }>();
    for (let i = tree.order.length - 1; i >= 0; i--) {
      const n = tree.order[i];
      if (n === undefined) continue;
      const own = served.get(n);
      const list: VentServedConnection[] = own ? [own] : [];
      let far = own ? (d0.get(n) ?? 0) : 0;
      for (const k of tree.children.get(n) ?? []) {
        const b = beyond.get(k);
        if (!b) continue;
        list.push(...b.served);
        far = Math.max(far, b.farFt);
      }
      beyond.set(n, { served: list, farFt: far });
    }

    const drainSegmentOf = new Map<Node, RunSegment>();
    const stackClass = new Set<Node>();
    for (let i = tree.order.length - 1; i >= 0; i--) {
      const n = tree.order[i];
      if (n === undefined) continue;
      if (!inSystem(n)) {
        // Root VTR terminal part carries whatever its connected vent piping carries.
        if (n === rootNode && n.includes("#")) {
          const part = elements[pipeNodeId(n)];
          if (part?.kind === "part" && isVentTerminalPart(elements, part) && (tree.children.get(n) ?? []).some((k) => stackClass.has(k))) {
            stackClass.add(n);
          }
        }
        continue;
      }
      const b = beyond.get(n);
      if (!b || b.served.length === 0) continue;
      const carriesStackVent = (tree.children.get(n) ?? []).some((k) => stackClass.has(k));
      const onStack = b.served.some((s) => s.onStack);
      const seg = isVentPipe(n) ? (ventSegOf(elements, n) as RunSegment) : null;
      if (!seg) {
        if (carriesStackVent || onStack) stackClass.add(n);
        continue;
      }
      const drain = commonDrainSegment(elements, b.served);
      if (drain) drainSegmentOf.set(n, drain);
      const isStack = drain !== null && isVerticalVentSeg(drain) && stacks.own(drain.id) !== null;
      const ventStackRun = isVerticalVentSeg(seg) && b.served.some((s) => s.stack !== null) && stacks.own(n) !== null;
      if (carriesStackVent || onStack || (isVerticalVentSeg(seg) && isStack) || ventStackRun) stackClass.add(n);
    }

    const nodeInfo = new Map<Node, VentStackNodeInfo>();
    for (const n of tree.order) {
      if (!stackClass.has(n)) continue;
      const b = beyond.get(n);
      if (!b || b.served.length === 0) continue;
      nodeInfo.set(n, buildNodeInfo(b.served, at));
    }

    components.push({
      nodes,
      rootNode,
      noTerminal,
      valveEnds,
      tree,
      served,
      at,
      d0,
      beyond,
      stackClass,
      nodeInfo,
      drainSegmentOf,
    });
  }
  return components;
}

const EMPTY_INDEX: VentStackIndex = {
  byElement: new Map(),
  byStackKey: new Map(),
  ventedByDrainStack: new Map(),
  canonicalNonPartServers: [],
};

const indexCache = new WeakMap<Elements, VentStackIndex>();

function mergeNodeInfos(infos: readonly VentStackNodeInfo[]): VentStackNodeInfo | null {
  if (infos.length === 0) return null;
  if (infos.length === 1) return infos[0] ?? null;
  const byKey = new Map<string, StackView>();
  let maxDfu: number | null = null;
  let kind: VentStackKind = "vent_stack";
  for (const info of infos) {
    for (const s of info.servedStacks) byKey.set(s.key, s);
    if (info.ventedDfu !== null && (maxDfu === null || info.ventedDfu > maxDfu)) maxDfu = info.ventedDfu;
    if (info.kind === "vent_header") kind = "vent_header";
    else if (info.kind === "stack_vent" && kind !== "vent_header") kind = "stack_vent";
  }
  const servedStacks = sortStacks(byKey.values());
  if (servedStacks.length >= 2) kind = "vent_header";
  return { kind, servedStacks, ventedDfu: maxDfu };
}

function stackSignature(stacks: readonly StackView[]): string {
  return stacks.map((s) => s.key).join("\u0000");
}

/** Build or read the cached vent-stack index for `elements` (once per immutable model state). */
export function ventStackIndex(elements: Elements): VentStackIndex {
  const hit = indexCache.get(elements);
  if (hit) return hit;

  const ventSystems: MepSystem[] = [];
  for (const s of elementsOfKind(elements, "mep_system")) {
    if (s.systemKind === "vent") ventSystems.push(s);
  }
  if (ventSystems.length === 0) {
    indexCache.set(elements, EMPTY_INDEX);
    return EMPTY_INDEX;
  }

  const views = sanitaryWalkViews(elements);
  const stacks = stackFinderFor(elements);
  const byElement = new Map<ElementId, VentStackNodeInfo>();
  const componentList: VentComponentWalk[] = [];

  for (const system of ventSystems) {
    const comps = walkVentSystemComponents(elements, system, views, stacks);
    for (const comp of comps) {
      componentList.push(comp);
      for (const [node, info] of comp.nodeInfo) {
        const elId = (node.includes("#") ? pipeNodeId(node) : node) as ElementId;
        const prev = byElement.get(elId);
        byElement.set(elId, prev ? (mergeNodeInfos([prev, info]) ?? info) : info);
      }
      // Secondary VTR terminals (not chosen as rootNode) inherit from their connected vent segment.
      for (const node of comp.nodes) {
        if (!node.includes("#") || node === comp.rootNode) continue;
        const part = elements[pipeNodeId(node)];
        if (part?.kind !== "part" || !isVentTerminalPart(elements, part)) continue;
        const parentNode = comp.tree.parent.get(node);
        const parentInfo = parentNode ? comp.nodeInfo.get(parentNode) : undefined;
        if (parentInfo) {
          const prev = byElement.get(part.id);
          byElement.set(part.id, prev ? (mergeNodeInfos([prev, parentInfo]) ?? parentInfo) : parentInfo);
        }
      }
    }
  }

  // Aggregate across each vertical vent StackView so every piece of a multi-segment vent stack agrees.
  const byStackKey = new Map<ElementId, VentStackNodeInfo>();
  const memberToStackKey = new Map<ElementId, ElementId>();
  for (const s of stacksOf(elements).stacks) {
    const sys = elements[s.systemId];
    if (sys?.kind !== "mep_system" || sys.systemKind !== "vent") continue;
    const members = [...s.chain.pieces, ...s.chain.offsets, ...s.chain.fittings];
    const infos: VentStackNodeInfo[] = [];
    for (const id of members) {
      memberToStackKey.set(id, s.key);
      const info = byElement.get(id);
      if (info) infos.push(info);
    }
    const merged = mergeNodeInfos(infos);
    if (merged) byStackKey.set(s.key, merged);
  }

  // Build reverse index (drainage stack -> canonical vent stacks, standalone vent headers & VTRs).
  const ventedBy = new Map<ElementId, ElementId[]>();
  const canonicalNonPartSet = new Set<ElementId>();
  const pushVentedBy = (drainKey: ElementId, serverId: ElementId) => {
    const list = ventedBy.get(drainKey);
    if (!list) ventedBy.set(drainKey, [serverId]);
    else if (!list.includes(serverId)) list.push(serverId);
  };

  // 1. VTR parts and tall vertical vent stacks.
  for (const [elId, info] of byElement) {
    if (elements[elId]?.kind === "part") {
      for (const ds of info.servedStacks) pushVentedBy(ds.key, elId);
    }
  }
  for (const [stackKey, info] of byStackKey) {
    canonicalNonPartSet.add(stackKey);
    for (const ds of info.servedStacks) pushVentedBy(ds.key, stackKey);
  }

  // 2. Short stack vents (< 8 ft, e.g. roof stack vents) and horizontal 904.5 headers not already owned by a tall vertical vent stack.
  for (const comp of componentList) {
    // Group stackClass segments not in a vertical vent StackView by their exact served-stack signature.
    const bySig = new Map<string, { readonly info: VentStackNodeInfo; readonly segs: RunSegment[] }>();
    for (const node of comp.tree.order) {
      if (!comp.stackClass.has(node) || node.includes("#")) continue;
      const seg = ventSegOf(elements, node);
      if (!seg) continue;
      if (memberToStackKey.has(seg.id)) continue;
      const info = comp.nodeInfo.get(node);
      if (!info || info.servedStacks.length === 0) continue;
      const sig = stackSignature(info.servedStacks);
      // Skip if a tall vertical vent stack in this component already covers the same served stack set.
      let coveredByStack = false;
      for (const [sk, skInfo] of byStackKey) {
        if (comp.nodes.has(sk) && stackSignature(skInfo.servedStacks) === sig) {
          coveredByStack = true;
          break;
        }
      }
      if (coveredByStack) continue;
      const entry = bySig.get(sig);
      if (entry) entry.segs.push(seg);
      else bySig.set(sig, { info, segs: [seg] });
    }
    for (const { info, segs } of bySig.values()) {
      // Prefer a vertical segment (e.g. a roof stack vent / VTR riser) over a horizontal connector, else the outlet-most segment (first in BFS order).
      const rep = segs.find((s) => isVerticalVentSeg(s)) ?? segs[0];
      if (!rep) continue;
      canonicalNonPartSet.add(rep.id);
      for (const ds of info.servedStacks) pushVentedBy(ds.key, rep.id);
    }
  }

  // Deterministic ordering on reverse lists: vertical stacks / headers first, then VTR parts, by id.
  for (const list of ventedBy.values()) list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const index: VentStackIndex = {
    byElement,
    byStackKey,
    ventedByDrainStack: ventedBy,
    canonicalNonPartServers: [...canonicalNonPartSet].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
  };
  indexCache.set(elements, index);
  return index;
}

function hasVentConnectorLink(elements: Elements, part: PartInstance): boolean {
  if (!part.links) return false;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return false;
  return type.definition.connectors.some((c) => c.domain === "pipe" && c.systemKind === "vent" && part.links?.[c.id] !== undefined);
}

/** Find the co-located vertical vent StackView for a vent `riser_segment`, if any. */
function coLocatedVentStackKey(elements: Elements, riserX: number, riserY: number): ElementId | null {
  let bestDist = CO_LOCATED_TOL_MM;
  let bestKey: ElementId | null = null;
  for (const s of stacksOf(elements).stacks) {
    const sys = elements[s.systemId];
    if (sys?.kind !== "mep_system" || sys.systemKind !== "vent") continue;
    for (const id of s.chain.pieces) {
      const seg = elements[id];
      if (seg?.kind !== "run_segment") continue;
      const dist = Math.hypot((seg.start.x + seg.end.x) / 2 - riserX, (seg.start.y + seg.end.y) / 2 - riserY);
      if (dist <= bestDist) {
        bestDist = dist;
        bestKey = s.key;
      }
      break;
    }
  }
  return bestKey;
}

/**
 * Stack-level vent info for any element (a vent stack, stack vent, 904.5 vent header pipe or
 * fitting, VTR part, or co-located vent riser segment). Returns null for non-vent elements,
 * disconnected vents, and non-stack branch/individual/relief vents.
 */
export function ventStackInfoOf(elements: Elements, elementId: string): VentStackNodeInfo | null {
  const el = elements[elementId];
  if (!el) return null;
  if (el.kind === "riser_segment") {
    if (el.service !== "vent") return null;
    const key = coLocatedVentStackKey(elements, el.position.x, el.position.y);
    return key ? (ventStackIndex(elements).byStackKey.get(key) ?? null) : null;
  }
  if (el.kind === "run_segment" || el.kind === "run_fitting") {
    const sys = elements[el.systemId];
    if (sys?.kind !== "mep_system" || sys.systemKind !== "vent") return null;
    const idx = ventStackIndex(elements);
    const chain = stackChainAt(elements, el.id);
    if (chain) return idx.byStackKey.get(chain.key) ?? idx.byElement.get(el.id) ?? null;
    return idx.byElement.get(el.id) ?? null;
  }
  if (el.kind === "part") {
    if (!hasVentConnectorLink(elements, el)) return null;
    return ventStackIndex(elements).byElement.get(el.id) ?? null;
  }
  return null;
}

/** The vented DFU carried by a stack vent, vent stack, 904.5 vent header or VTR; null otherwise. */
export function ventedDfuOf(elements: Elements, elementId: string): number | null {
  return ventStackInfoOf(elements, elementId)?.ventedDfu ?? null;
}

/** Canonical element ids (`StackView.key`) of the drainage stack(s) served by a vent stack, vent header or VTR. */
export function ventServedStacksOf(elements: Elements, elementId: string): readonly ElementId[] {
  const info = ventStackInfoOf(elements, elementId);
  return info ? info.servedStacks.map((s) => s.key) : [];
}

/** Canonical element ids of the vent stack(s), vent header(s) and VTR(s) serving a drainage stack. */
export function stackVentedByOf(elements: Elements, elementId: string): readonly ElementId[] {
  const el = elements[elementId];
  if (!el) return [];
  if (el.kind === "riser_segment") {
    if (el.service !== "sanitary") return [];
    let bestDist = CO_LOCATED_TOL_MM;
    let bestKey: ElementId | null = null;
    for (const s of stacksOf(elements).stacks) {
      const sys = elements[s.systemId];
      if (sys?.kind !== "mep_system" || primaryQuantity(sys.systemKind) !== "dfu") continue;
      const first = elements[s.chain.pieces[0] ?? ""];
      if (first?.kind !== "run_segment") continue;
      const dist = Math.hypot((first.start.x + first.end.x) / 2 - el.position.x, (first.start.y + first.end.y) / 2 - el.position.y);
      if (dist <= bestDist) {
        bestDist = dist;
        bestKey = s.key;
      }
    }
    return bestKey ? (ventStackIndex(elements).ventedByDrainStack.get(bestKey) ?? []) : [];
  }
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return [];
  const sys = elements[el.systemId];
  if (sys?.kind !== "mep_system" || primaryQuantity(sys.systemKind) !== "dfu") return [];
  const chain = stackChainAt(elements, el.id);
  if (!chain) return [];
  return ventStackIndex(elements).ventedByDrainStack.get(chain.key) ?? [];
}

/**
 * Plumbing vent `serves` walk (`SERVES_RULE_POINT`): a vent stack, 904.5 vent header or VTR
 * serves the drainage stack(s) connected to it, so both `vents_stacks` and generic `serves` /
 * `served_by` resolve the same served drainage stacks without double-counting loads.
 */
export const VENT_SERVES_RULE: ServesRuleDef = {
  id: "vent_stacks",
  rank: 20,
  served: (elements, id) => ventServedStacksOf(elements, id),
  servers: (elements) => ventStackIndex(elements).canonicalNonPartServers,
};
