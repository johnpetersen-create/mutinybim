import { paramValue, resolveConnectors, resolveDim, type ConnectorRole, type PartConnector } from "../parts";
import { sectionFlowConnectedConnectors } from "../part-model/sections";
import type { BimElement, ElementId, ModelState, PartInstance } from "../types";
import { partConnectionTypeLoad } from "../load-points/model";
import { runEndOf } from "../requirements/anchor";
import { componentBeyond, couplingRoleFor, endHasLoadPoint, isCouplerPart, loadPointLoads, loadPointNeighbours } from "../load-points/walk-loads";
import { adapterForService } from "../connections/model";
import { balancedSegmentPeaks } from "./balanced-flow";
import { declaredLoadPointDemand, loadPointLoad, loadPointSystemKind, primaryQuantity } from "../load-points/model";
import { captureTree, flowForestOf, forestWith, setFlowForest, withOwn, type FlowTree } from "./flow-trees";
import { linkAt, linksOf, samePoint } from "./geometry";
import { hostedPortsAt } from "./hosted-double";
import { levelElevationOf } from "./levels-across";
import { isGravity } from "./pipe/design";
import type { PortRef, RunFitting, RunPoint } from "./types";
import { drainSystemKinds, serviceById } from "../services/registry";
import { packConnectorLoad } from "../fields/pack-parameters";
import { outfallOf } from "../networks/gravity-outfall";

type Elements = Record<string, BimElement>;

export interface ConnectorLoad {
  readonly value: number;
  /** False when a "load" connector has no declared flow, connection-type load, or fallback parameter. */
  readonly known: boolean;
  readonly role: ConnectorRole;
}

const SUPPLY_DELIVERY_SYSTEMS: ReadonlySet<string> = new Set([
  "supply_air",
  "domestic_cold_water",
  "domestic_hot_water",
  "hydronic_supply",
  "chilled_water_supply",
  "heating_water_supply",
  "compressed_air",
  "process_water",
]);

const RETURN_HYDRONIC_SYSTEMS: ReadonlySet<string> = new Set([
  "hydronic_return",
  "chilled_water_return",
  "heating_water_return",
]);

const EXTRA_DRAIN_SYSTEMS: ReadonlySet<string> = new Set([
  "condensate",
  "indirect_waste",
  "storm",
]);

const AIR_SUCTION_SYSTEMS: ReadonlySet<string> = new Set([
  "return_air",
  "exhaust_air",
]);

/** Services that carry water back to their source: a unit's outward port loads them, and the plant is the port they end at. */
export function isHydronicReturnKind(systemKind: string): boolean {
  return RETURN_HYDRONIC_SYSTEMS.has(systemKind);
}

const INPUT_PORT_RE = /^(primary|input|line|supply|normal|emergency|alternate|in|inlet)$/i;
const FALLBACK_LOAD_PARAMS: readonly string[] = ["fixture_units", "flow", "gpm"];
const INPUT_LOAD_PARAM_RE = /^(input_|demand_|load_)/i;

const EQUIP_CAT_M = "mechanical_equipment";
const EQUIP_CAT_E = "electrical_equipment";

function isDrainKind(systemKind: string): boolean {
  if (EXTRA_DRAIN_SYSTEMS.has(systemKind) || drainSystemKinds().has(systemKind)) return true;
  const row = serviceById(systemKind);
  return row !== null && row.regime === "gravity" && row.medium === "liquid";
}

/** Services for which routing treats an outward equipment port as a supply. */
export function isSupplyDeliveryKind(systemKind: string): boolean {
  if (SUPPLY_DELIVERY_SYSTEMS.has(systemKind)) return true;
  const row = serviceById(systemKind);
  return row !== null && row.regime === "pressure" && row.medium !== "air" && row.medium !== "liquid";
}

function isEquipmentInputPort(c: PartConnector): boolean {
  if (c.flowDirection === "in") return true;
  if (c.flowDirection === "out") return false;
  return INPUT_PORT_RE.test(c.id) || c.id.toLowerCase().endsWith("_in") || c.id.toLowerCase() === "feed" + "er";
}

/**
 * Network role of one connector on a part: `"source"` roots a system,
 * `"load"` draws from a system, `"passthrough"` continues one system inline.
 */
export function connectorRoleOf(elements: Readonly<Elements>, part: PartInstance, connectorId: string): ConnectorRole {
  const type = elements[part.typeId];
  if (!type || type.kind !== "part_type") return "load";
  const def = type.definition;
  const c = def.connectors.find((x) => x.id === connectorId);
  if (!c) return "load";
  // 1. Explicit declaration always wins.
  if (c.role !== undefined) return c.role;
  // 2. Network coupling: connector-scoped role (v2) or legacy outlet/load rule (v1).
  const couplingRole = couplingRoleFor(elements, part, connectorId);
  if (couplingRole !== null) return couplingRole;
  // 3. Inline pass-through accessories and explicitly paired inline parts.
  if (inlineThrough(elements, part, connectorId).length > 0) return "passthrough";
  // 4. Directed peer services can root at an endpoint without requiring a particular equipment category.
  if (c.flowDirection === "in" || c.flowDirection === "out") {
    const source = serviceById(c.systemKind)?.sourceDirection;
    if (source) return c.flowDirection === source ? "source" : "load";
  }
  // 5. Category-based inference for legacy and unannotated part definitions.
  const cat = def.category;
  if (cat === EQUIP_CAT_M) {
    const kind = c.systemKind;
    const dir = c.flowDirection;
    if (isDrainKind(kind)) return "load";
    if (isSupplyDeliveryKind(kind)) {
      if (dir === "in") return "load";
      if (dir === "out") return "source";
      if (dir === undefined && c.domain === "pipe") {
        const hasDeclaredLoad =
          c.flow !== undefined ||
          partConnectionTypeLoad(elements, part, c.id) !== null ||
          FALLBACK_LOAD_PARAMS.some((k) => {
            const v = paramValue(def, part.values, k);
            return typeof v === "number" && Number.isFinite(v) && v > 0;
          }) ||
          [...def.typeParams, ...def.instanceParams].some((p) => {
            if (!INPUT_LOAD_PARAM_RE.test(p.name)) return false;
            const v = paramValue(def, part.values, p.name);
            return typeof v === "number" && Number.isFinite(v) && v > 0;
          });
        const looksLikeInput =
          INPUT_PORT_RE.test(c.id) ||
          c.id.toLowerCase().endsWith("_in") ||
          (c.id === "inlet" && def.connectors.some((x) => x.id === "outlet" && x.systemKind === kind));
        return hasDeclaredLoad || looksLikeInput ? "load" : "source";
      }
    }
    if (isHydronicReturnKind(kind)) {
      if (dir === "out") return "load";
      if (dir === "in") return "source";
    }
    if (kind === "outside_air") {
      const hasOut = def.connectors.some((x) => x.systemKind === "outside_air" && x.flowDirection === "out");
      if (dir === "in" && !hasOut) return "load";
      if (dir === "out") return "source";
      if (dir === "in" && hasOut) return "passthrough";
    }
    if (AIR_SUCTION_SYSTEMS.has(kind)) {
      if (dir === "in") return "source";
      if (dir === "out") return "source";
    }
    // Legacy unannotated air ports: inlet paired with an outlet on the same kind is a load (e.g. VAV primary inlet).
    if (dir === undefined && (kind === "supply_air" || AIR_SUCTION_SYSTEMS.has(kind))) {
      if (c.id === "inlet" && def.connectors.some((x) => x.id === "outlet" && x.systemKind === kind)) return "load";
      return "source";
    }
    // Legacy unannotated pipe connector on equipment: load unless marked outward supply.
    if (c.domain === "pipe") return dir === "out" ? "source" : "load";
    // Non-pipe/air equipment port (e.g. power): load on input.
    if (kind !== "supply_air" && !AIR_SUCTION_SYSTEMS.has(kind) && kind !== "outside_air") return "load";
    return "source";
  }
  if (cat === EQUIP_CAT_E) {
    return isEquipmentInputPort(c) ? "load" : "source";
  }
  return "load";
}

/** True iff this specific connector roots a connected system. */
export function isSourceConnector(elements: Readonly<Elements>, part: PartInstance, connectorId: string): boolean {
  return connectorRoleOf(elements, part, connectorId) === "source";
}

/**
 * Parts that can feed a system (units, boards) rather than only load it.
 * @deprecated Prefer `connectorRoleOf`, `isSourceConnector`, or `isSourceNode`.
 */
export function isSource(elements: Readonly<Elements>, part: PartInstance): boolean {
  const type = elements[part.typeId];
  if (!type || type.kind !== "part_type") return false;
  const conns = type.definition.connectors;
  if (conns.length > 0) return conns.some((c) => connectorRoleOf(elements, part, c.id) === "source");
  const c = type.definition.category;
  return c === EQUIP_CAT_M || c === EQUIP_CAT_E;
}

/** What one linked connector of a part adds to the system, plus its resolved role and whether a load value was known. */
export function connectorLoadOf(elements: Readonly<Elements>, part: PartInstance, connectorId: string): ConnectorLoad {
  const role = connectorRoleOf(elements, part, connectorId);
  if (role !== "load") return { value: 0, known: true, role };
  const demand = declaredConnectorDemand(elements, part, connectorId);
  return { value: demand ?? 0, known: demand !== null, role };
}

/** Look up the demand declared for a connector without inferring its network role. */
export function declaredConnectorDemand(elements: Readonly<Elements>, part: PartInstance, connectorId: string): number | null {
  const type = elements[part.typeId];
  if (!type || type.kind !== "part_type") return null;
  const c = resolveConnectors(type.definition, part.values).find((x) => x.id === connectorId);
  if (c?.flow !== undefined) return c.flow;
  const fromType = partConnectionTypeLoad(elements, part, c?.systemKind ?? null);
  if (fromType !== null) return fromType;
  const quantity = c ? serviceById(c.systemKind)?.quantities[0] : undefined;
  // A design value kept in the pack parameter that carries this service's load (`PackParameter.connectorLoad`).
  const fromPack = packConnectorLoad(type.definition, part.values, quantity);
  if (fromPack !== null) return fromPack;
  const primary = quantity?.replace(/^load\./, "");
  const keys = primary ? [primary, ...FALLBACK_LOAD_PARAMS] : FALLBACK_LOAD_PARAMS;
  for (const k of keys) {
    const v = paramValue(type.definition, part.values, k);
    if (typeof v === "number") return v;
  }
  return null;
}

/** What one linked connector of a part adds to the system: its design flow, else its fallback load parameter. */
export function loadOf(elements: Readonly<Elements>, part: PartInstance, connectorId: string): number {
  return connectorLoadOf(elements, part, connectorId).value;
}

function samePt(a: RunPoint, b: RunPoint): boolean {
  return samePoint(a, b, 1e-6);
}

/** A branch fitting placed where its host says (null when unchanged or the host is gone). */
export function rederiveHosted(elements: Readonly<Elements>, f: RunFitting): RunFitting | null {
  if (!f.host) return null;
  const host = elements[f.host.segmentId];
  if (!host || host.kind !== "run_segment") return null;
  // Every opening follows (both branches of a double fitting: `hosted-double.ts`).
  const at = hostedPortsAt(elements, host, f.host, f.ports);
  // Inline accessories (valves, cleanouts) have no branch port: only their place on the pipe follows.
  if (f.ports.length === 0) return samePt(f.position, at.onAxis) ? null : { ...f, position: at.onAxis };
  if (samePt(f.position, at.onAxis) && f.ports.every((p, i) => {
    const now = at.ports[i];
    return now !== undefined && samePt(p.position, now.position) && samePt(p.direction, now.direction);
  })) return null;
  return { ...f, position: at.onAxis, ports: at.ports };
}

/**
 * Flow-through connectors on a part:
 * 1. Any part declaring `sectionLinks` passes flow to same-`systemKind` external
 *    connectors reachable through internal flow/return/bypass links (regardless
 *    of category).
 * 2. Inline accessories (`*_accessory`) and connectors with explicit
 *    `role: "passthrough"` pair connectors on the same `domain` and `systemKind`
 *    unless either port declares `"source"` / `"load"` or both carry the same
 *    directed `flowDirection` (`"in"` with `"in"`, or `"out"` with `"out"`).
 * 3. Connector-scoped coupling roles may identify a single, unambiguous
 *    legacy in/out path on sectionless parts without authored connector roles.
 * Parts still never join two distinct systems together, and equipment that
 * transforms or consumes flow does not pass through implicitly.
 */
function inlineThrough(elements: Readonly<Elements>, part: PartInstance, connectorId: string): string[] {
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return [];
  const connectors = type.definition.connectors;
  const me = connectors.find((c) => c.id === connectorId);
  if (!me) return [];
  if (type.definition.sectionLinks && type.definition.sectionLinks.length > 0) {
    const reachable = new Set(sectionFlowConnectedConnectors(type.definition.sectionLinks, connectorId));
    if (reachable.size > 0) {
      return connectors
        .filter((c) => c.id !== me.id && reachable.has(c.id) && c.systemKind === me.systemKind)
        .map((c) => c.id);
    }
  }
  if (me.role === "source" || me.role === "load") return [];
  const cat = type.definition.category;
  const isInlineAccessory = cat === "pipe_accessory" || cat.endsWith("_accessory");
  const explicitPass = me.role === "passthrough";
  const isDirected = (dir: PartConnector["flowDirection"]): dir is "in" | "out" => dir === "in" || dir === "out";
  if (isInlineAccessory || explicitPass) {
    return connectors
      .filter((c) => {
        if (c.id === me.id || c.domain !== me.domain || c.systemKind !== me.systemKind) return false;
        if (c.role === "source" || c.role === "load") return false;
        if (!isInlineAccessory && c.role !== "passthrough") return false;
        if (isDirected(me.flowDirection) && isDirected(c.flowDirection) && me.flowDirection === c.flowDirection) return false;
        return true;
      })
      .map((c) => c.id);
  }
  if (me.role !== undefined || !isDirected(me.flowDirection) || type.definition.sections?.length || type.definition.sectionLinks !== undefined) return [];
  // Resolve the same two ports from either side. A third same-stream port
  // (or a declared role on either port) requires explicit topology.
  const stream = connectors.filter((c) => c.domain === me.domain && c.systemKind === me.systemKind);
  if (stream.length !== 2) return [];
  const other = stream.find((c) => c.id !== me.id);
  if (!other || other.role !== undefined || other.flowDirection !== (me.flowDirection === "in" ? "out" : "in")) return [];
  return couplingRoleFor(elements, part, me.id) === "passthrough" &&
    couplingRoleFor(elements, part, other.id) === "passthrough" ? [other.id] : [];
}

/** Graph node: a run element, or one connector of a part (parts never join two systems together). */
export type RunGraphNode = string;
type Node = RunGraphNode;
export const partNode = (partId: string, connector: string): Node => `${partId}#${connector}`;

/** Reads that follow a takeoff onto another system's run (a relief line to the line it relieves) ask for it. */
export interface RunNeighbourOptions {
  /** Also cross a hosted takeoff whose run is on another system than its host. Absent: the walk stays on one system's piping. */
  readonly acrossSystems?: boolean;
}

/** Parts contribute one node per connector. Segments and fittings use their IDs directly. */
export function runNodeElementId(node: RunGraphNode): string {
  const hash = node.indexOf("#");
  return hash < 0 ? node : node.slice(0, hash);
}

/**
 * Fewest run graph edges between two elements, including the endpoint nodes.
 * This returns one path. Callers that require an unbranched run must inspect
 * its neighbours. It does not measure length or choose a system by proximity.
 */
export function shortestRunPath(elements: Readonly<Elements>, startId: string, endId: string, opts?: RunNeighbourOptions): readonly RunGraphNode[] | null {
  const start = elements[startId];
  if (!start || !elements[endId]) return null;
  const queue = start.kind === "part" ? Object.keys(start.links ?? {}).map((c) => partNode(startId, c)) : [startId];
  const from = new Map<RunGraphNode, RunGraphNode | null>(queue.map((n) => [n, null]));
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (node === undefined) continue;
    if (runNodeElementId(node) === endId) {
      const path: RunGraphNode[] = [];
      for (let at: RunGraphNode | null | undefined = node; at != null; at = from.get(at)) path.push(at);
      return path.reverse();
    }
    for (const next of runNeighbours(elements, node, opts)) {
      if (from.has(next)) continue;
      from.set(next, node);
      queue.push(next);
    }
  }
  return null;
}

/** An absent link is an open end. A stored link with no destination is a broken graph. */
function linkedElementId(el: BimElement, link: PortRef): ElementId {
  if (typeof link?.elementId !== "string" || !link.elementId) {
    const what = el.kind === "run_fitting" ? "Run fitting" : el.kind === "run_segment" ? "Run segment" : "Part";
    throw new Error(`${what} ${el.id} has a connection that doesn't say what it joins.`);
  }
  return link.elementId;
}

/**
 * What a run graph node joins. A takeoff hosted on another system's run, or an
 * end joined to one (a service a `SERVICE_BRANCH_POINT` row lets leave that
 * one), is a boundary: flow
 * sums, sizing and diagrams of either system stop there unless they pass
 * `acrossSystems`.
 */
export function runNeighbours(elements: Readonly<Elements>, node: Node, opts?: RunNeighbourOptions): Node[] {
  const hash = node.indexOf("#");
  if (hash >= 0) {
    const part = elements[node.slice(0, hash)];
    if (part?.kind !== "part") return [];
    const connector = node.slice(hash + 1);
    const link = part.links?.[connector];
    // Joined end to end (join_parts): the other part's connector, or the load point it serves.
    const out: Node[] = [];
    if (link) {
      const id = linkedElementId(part, link);
      const far = elements[id];
      out.push(far?.kind === "part" ? partNode(far.id, link.port) : id);
    }
    for (const other of inlineThrough(elements, part, connector)) out.push(partNode(part.id, other));
    return out;
  }
  const el = elements[node];
  if (!el) return [];
  if (el.kind === "load_point") {
    const at = runEndOf(el);
    if (at) return elements[at.elementId] ? [at.elementId] : [];
    // Served end to end by a part's connector (join_parts): its requirement is carried through that connector.
    const by = el.joinedTo;
    return by && elements[by.elementId]?.kind === "part" ? [partNode(by.elementId, by.port)] : [];
  }
  const out: Node[] = [];
  const across = opts?.acrossSystems === true;
  const ownSystem = el.kind === "run_segment" || el.kind === "run_fitting" ? el.systemId : undefined;
  for (const [, link] of linksOf(el)) {
    const id = linkedElementId(el, link);
    const other = elements[id];
    // Joined end to end to another system's run: the same boundary as a takeoff hosted on one.
    if (!across && ownSystem !== undefined && (other?.kind === "run_segment" || other?.kind === "run_fitting") && other.systemId !== ownSystem) continue;
    out.push(other?.kind === "part" ? partNode(other.id, link.port) : id);
  }
  if (el.kind === "run_segment") {
    for (const id of el.branches) {
      const takeoff = elements[id];
      if (across || takeoff?.kind !== "run_fitting" || takeoff.systemId === el.systemId) out.push(id);
    }
  }
  if (el.kind === "run_fitting" && el.host) {
    const host = elements[el.host.segmentId];
    if (across || host?.kind !== "run_segment" || host.systemId === el.systemId) out.push(el.host.segmentId);
  }
  if (el.kind === "run_segment" || el.kind === "run_fitting") out.push(...loadPointNeighbours(elements, el.id));
  return out;
}

/**
 * Re-derive routed runs around `seeds` (run elements or parts) in place:
 * branch fittings follow their hosts, then each touched system's segments
 * carry the sum of the loads beyond them, counted away from the system's
 * source (a unit or panel). Without a source, use the outfall for gravity
 * systems or the feed of an inline source for pressure systems. Otherwise
 * prefer a run end over the first element in the run.
 * Returns the ids it changed, sorted so every path reports the same order.
 */
export function deriveRuns(elements: Elements, seeds: Iterable<ElementId>, storedFlows?: ReadonlySet<string>): ElementId[] {
  return walkRuns(elements, [...seeds], null, storedFlows);
}

/** Which path `deriveRunsAfter` took, for tests that assert the full walk runs only when it must. */
export const runDeriveStats = { local: 0, full: 0 };

/**
 * `deriveRuns` after a command, given what it touched. When the command only
 * changed load-point values (same pipe end, same attached fixture) on systems
 * whose walk the base model kept, only the edited points' paths to the root are
 * refolded (flow-trees.ts), with the same numbers a full walk writes. Anything
 * else (a new or moved point, a pipe edit, a connection type, a water heater
 * joining two systems, no kept walk) walks the touched systems in full, as
 * before, and keeps those walks for the next edit.
 */
export function deriveRunsAfter(base: Readonly<Elements>, elements: Elements, touched: readonly ElementId[], seeds: Iterable<ElementId>, storedFlows?: ReadonlySet<string>): ElementId[] {
  const seedList = [...seeds];
  const forest = flowForestOf(base);
  const local = forest ? localLoadEdits(forest, base, elements, touched) : null;
  if (local) {
    runDeriveStats.local += 1;
    const changed = new Set<ElementId>(rederiveHostedAround(elements, seedList));
    const next: FlowTree[] = [];
    for (const [tree, ownChanges] of local) {
      const { tree: after, moved } = withOwn(tree, ownChanges);
      next.push(after);
      for (const n of moved) {
        const el = elements[n];
        if (el?.kind !== "run_segment") continue;
        const flow = Math.round((after.total.get(n) ?? 0) * 1000) / 1000;
        if (el.flow !== flow) {
          elements[n] = { ...el, flow };
          changed.add(el.id);
        }
      }
    }
    const replaced = new Set<FlowTree>(local.keys());
    setFlowForest(elements, forestWith(forest, (t) => !replaced.has(t), next));
    return [...changed].sort();
  }
  runDeriveStats.full += 1;
  const captured: FlowTree[] = [];
  const changed = walkRuns(elements, seedList, captured, storedFlows);
  // Kept walks stay valid only when this command changed nothing but load points outside them.
  const onlyLoads = touched.every((id) => elements[id]?.kind === "load_point" || (elements[id] === undefined && base[id]?.kind === "load_point"));
  const walkedNodes = new Set<string>(captured.flatMap((t) => t.order));
  const keep = (t: FlowTree): boolean => onlyLoads && !t.order.some((n) => walkedNodes.has(n)) && !touched.some((id) => t.index.has(id));
  setFlowForest(elements, forestWith(forest, keep, captured));
  return changed;
}

/**
 * The trees a load-point-only edit changes, with each tree's new own loads;
 * null when the edit can't be applied locally.
 */
function localLoadEdits(forest: NonNullable<ReturnType<typeof flowForestOf>>, base: Readonly<Elements>, elements: Readonly<Elements>, touched: readonly ElementId[]): Map<FlowTree, Map<string, number>> | null {
  if (touched.length === 0) return null;
  const out = new Map<FlowTree, Map<string, number>>();
  for (const id of touched) {
    const before = base[id];
    const now = elements[id];
    if (before?.kind !== "load_point" || now?.kind !== "load_point") return null;
    if (before.attachedPartId !== now.attachedPartId) return null;
    const a = runEndOf(before);
    const b = runEndOf(now);
    if ((a === null) !== (b === null)) return null;
    if (a && b && (a.elementId !== b.elementId || a.port !== b.port)) return null;
    // On no pipe: it never counted toward a flow.
    if (!b) continue;
    const tree = forest.treeOf.get(id);
    if (!tree || tree.coupled || !tree.index.has(b.elementId)) return null;
    let changes = out.get(tree);
    if (!changes) out.set(tree, (changes = new Map<string, number>()));
    changes.set(id, loadPointLoad(elements, now));
  }
  return out;
}

/** Branch fittings that follow a seed pipe (or are seeds) placed where their hosts say. */
function rederiveHostedAround(elements: Elements, seedList: readonly ElementId[]): ElementId[] {
  const changed: ElementId[] = [];
  const hostedCandidates = new Set<ElementId>();
  for (const id of seedList) {
    const el = elements[id];
    if (el?.kind === "run_fitting" && el.host) hostedCandidates.add(el.id);
    if (el?.kind === "run_segment") for (const b of el.branches) hostedCandidates.add(b);
  }
  for (const id of [...hostedCandidates].sort()) {
    const el = elements[id];
    if (el?.kind !== "run_fitting") continue;
    const next = rederiveHosted(elements, el);
    if (next) {
      elements[id] = next;
      changed.push(el.id);
    }
  }
  return changed;
}

function walkRuns(elements: Elements, seedList: readonly ElementId[], capture: FlowTree[] | null, storedFlows: ReadonlySet<string> | undefined): ElementId[] {
  const changed = new Set<ElementId>(rederiveHostedAround(elements, seedList));

  const visited = new Set<Node>();
  const pending: Node[] = [];
  for (const id of seedList) {
    const el = elements[id];
    if (!el) continue;
    if (el.kind === "run_segment" || el.kind === "run_fitting" || el.kind === "load_point") pending.push(el.id);
    else if (el.kind === "part") for (const c of Object.keys(el.links ?? {})) pending.push(partNode(el.id, c));
  }
  while (pending.length > 0) {
    const start = pending.shift();
    if (start === undefined || visited.has(start)) continue;
    const before = visited.size;
    for (const id2 of flowComponent(elements, start, visited, capture, storedFlows)) changed.add(id2);
    // A coupler (a water heater) joins its two systems: the pipe feeding it carries what the other side serves.
    if (visited.size > before) for (const n of [...visited].slice(before)) {
      const hash = n.indexOf("#");
      if (hash < 0) continue;
      const part = elements[n.slice(0, hash)];
      if (part?.kind !== "part" || !isCouplerPart(elements, part)) continue;
      for (const c of Object.keys(part.links ?? {})) if (!visited.has(partNode(part.id, c))) pending.push(partNode(part.id, c));
    }
  }
  return [...changed].sort();
}

/** A cap, a segment with a loose end, or a fitting with an unconnected port. An open end with a load point is a fixture, not a loose end. */
function isRunEnd(elements: Readonly<Elements>, node: Node): boolean {
  if (node.includes("#")) return false;
  const el = elements[node];
  if (el?.kind === "run_segment") return (!el.links.start && !endHasLoadPoint(elements, el.id, "start")) || (!el.links.end && !endHasLoadPoint(elements, el.id, "end"));
  if (el?.kind === "run_fitting") return el.fittingType === "cap" || el.ports.some((p) => !p.link && !endHasLoadPoint(elements, el.id, p.id));
  return false;
}

/** A complete, reciprocal tree. A spanning walk alone hides links around a loop. */
export function isRunTree(elements: Readonly<Elements>, nodes: readonly Node[]): boolean {
  const root = nodes[0];
  if (!root) return false;
  const remaining = new Set(nodes);
  remaining.delete(root);
  const todo: { node: Node; parent?: Node }[] = [{ node: root }];
  for (const { node, parent } of todo) {
    let back = false;
    for (const next of runNeighbours(elements, node)) {
      if (next === parent && !back) {
        back = true;
        continue;
      }
      if (!remaining.delete(next)) return false;
      todo.push({ node: next, parent: node });
    }
    if (parent !== undefined && !back) return false;
  }
  return todo.length === nodes.length;
}

/** A source connector on a part (a unit, board or coupler outlet): where a system is fed from. */
export function isSourceNode(elements: Readonly<Elements>, node: Node): boolean {
  const hash = node.indexOf("#");
  if (hash < 0) return false;
  const part = elements[node.slice(0, hash)];
  return part?.kind === "part" && isSourceConnector(elements, part, node.slice(hash + 1));
}

/**
 * The inlet ports of the inline sources on a component (a utility meter): parts whose connection role feeds this
 * service and that pass it straight through. Null when a source's own ports leave the way through in doubt.
 */
function inlineSupplyInlets(elements: Readonly<Elements>, nodes: readonly Node[], kind: string): Map<Node, PartInstance> | null {
  const inlets = new Map<Node, PartInstance>();
  const service = serviceById(kind);
  if (service?.regime !== "pressure" || !service.sourceRoles?.length) return inlets;
  const adapter = adapterForService(kind);
  if (!adapter) return inlets;
  for (const node of nodes) {
    const hash = node.indexOf("#");
    if (hash < 0) continue;
    const part = elements[node.slice(0, hash)];
    if (part?.kind !== "part") continue;
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") continue;
    const port = type.definition.connectors.find((c) => c.id === node.slice(hash + 1));
    if (port?.systemKind !== kind || port.flowDirection !== "in") continue;
    const through = inlineThrough(elements, part, port.id);
    if (!through.length) continue;
    const source = adapter.source(elements, part);
    // A logical link can fall back to an available port even when the part
    // supplies a different service. Only a declared role establishes a feed.
    if (!source?.sourceRole || !service.sourceRoles.includes(source.sourceRole)) continue;
    if (source.port !== port.id && !through.includes(source.port)) continue;
    if (connectorRoleOf(elements, part, port.id) !== "passthrough") continue;
    // Several directed outlets are unambiguous if each has this one inlet.
    for (const id of through) {
      const out = type.definition.connectors.find((c) => c.id === id);
      const back = inlineThrough(elements, part, id);
      if (out?.flowDirection !== "out" || out.domain !== port.domain || back.length !== 1 || back[0] !== port.id) return null;
      if (connectorRoleOf(elements, part, id) !== "passthrough") return null;
    }
    inlets.set(node, part);
  }
  return inlets;
}

/**
 * A source outlet counts once. Inline sources with a common feed count once
 * together, represented by their first inlet in the supplied node order.
 * This describes the feeds, not the share of demand carried by any of them.
 */
export function supplySourceNodes(elements: Readonly<Elements>, nodes: readonly RunGraphNode[], kind: string): RunGraphNode[] {
  const sources = nodes.filter((n) => isSourceNode(elements, n));
  const inlets = inlineSupplyInlets(elements, nodes, kind);
  if (!inlets?.size) return sources;

  // Stop at each meter instead of walking through it. Inlets reached from
  // one another without crossing a meter share the same service pipe.
  // Reaching an outlet (including an upstream meter's) means that service
  // already has a source. Walk each such group once, even on a loop.
  const outlets = new Set<Node>(sources);
  for (const [node, part] of inlets) {
    for (const id of inlineThrough(elements, part, node.slice(part.id.length + 1))) outlets.add(partNode(part.id, id));
  }
  const visited = new Set<Node>();
  for (const start of inlets.keys()) {
    if (visited.has(start)) continue;
    const group = new Set<Node>([start]);
    let fed = false;
    for (const node of group) {
      if (outlets.has(node)) {
        fed = true;
        continue;
      }
      const part = inlets.get(node);
      if (part) visited.add(node);
      for (const next of runNeighbours(elements, node)) {
        if (!part || !next.startsWith(`${part.id}#`)) group.add(next);
      }
    }
    if (!fed) sources.push(start);
  }
  return sources;
}

/** An inline source stays connected across both ports. Start upstream of it
 * so the service feeding its inlet carries the same loads as its outlet. */
function inlineSupplyRoot(elements: Readonly<Elements>, nodes: readonly Node[], kind: string): Node | undefined {
  const inlets = inlineSupplyInlets(elements, nodes, kind);
  if (!inlets) return;
  const first = inlets.entries().next().value;
  if (!first || !isRunTree(elements, nodes)) return;
  const [node, part] = first;
  const upstream = componentBeyond(elements, part.id, node, (n) => runNeighbours(elements, n));
  const ends = upstream.filter((n) => {
    const feed = inlets.get(n);
    return feed ? !feed.links?.[n.slice(feed.id.length + 1)] : isRunEnd(elements, n);
  });
  const root = ends[0];
  if (!root || ends.length !== 1) return;
  if (inlets.size > 1) {
    // A regulator and a meter may be in series. Both must face away from
    // the same feed. Opposed supplies keep the existing unrooted fallback.
    const seen = new Set([root]);
    for (const n of seen) {
      for (const next of runNeighbours(elements, n)) {
        if (seen.has(next)) continue;
        const feed = inlets.get(next);
        if (feed && n.startsWith(`${feed.id}#`)) return;
        seen.add(next);
      }
    }
  }
  return root;
}

/** The node of a record that `outfallOf` reads as a gravity outfall: lowest invert, then sort order; an unset invert comes last. */
function registeredOutfallNode(elements: Readonly<Elements>, nodes: readonly RunGraphNode[]): RunGraphNode | undefined {
  let best: { n: RunGraphNode; invert: number } | undefined;
  const seen = new Map<string, number | null>();
  for (const n of nodes) {
    const hash = n.indexOf("#");
    const id = hash < 0 ? n : n.slice(0, hash);
    let invert = seen.get(id);
    if (invert === undefined) {
      const el = elements[id];
      const o = el ? outfallOf(el, elements) : null;
      invert = o ? o.invertMm ?? Number.POSITIVE_INFINITY : null;
      seen.set(id, invert);
    }
    if (invert !== null && (!best || invert < best.invert || (invert === best.invert && n < best.n))) best = { n, invert };
  }
  return best?.n;
}

/**
 * Where a gravity run drains to. Prefer a record a gravity outfall row reads (an
 * add-on's outfall part or structure), lowest invert first, so finishing a run at
 * its outfall never turns the count toward a high open end. Otherwise the lowest open end in
 * project coordinates, then the lowest segment end. Ties go to the first node
 * in sort order; segment ends tie within 0.5 mm.
 */
export function gravityOutfallNode(elements: Readonly<Elements>, nodes: readonly RunGraphNode[]): RunGraphNode | undefined {
  const outfall = registeredOutfallNode(elements, nodes);
  if (outfall !== undefined) return outfall;
  let best: { n: RunGraphNode; z: number; open: boolean } | undefined;
  for (const n of nodes) {
    const el = elements[n];
    if (el?.kind !== "run_segment") continue;
    const elevation = levelElevationOf(elements, el.levelId);
    for (const end of ["start", "end"] as const) {
      // A load point occupies its end even when there is no link.
      const open = !el.links[end] && !endHasLoadPoint(elements, el.id, end);
      const z = elevation + el[end].z;
      if (!best || (open && !best.open) || (open === best.open && z < best.z - 0.5)) best = { n, z, open };
    }
  }
  return best?.n;
}

/** A node-level walk alone cannot see a link pointing to the wrong port. */
function returnsTo(elements: Readonly<Elements>, id: string, port: string, link: PortRef | undefined, requireLink: boolean): boolean {
  if (!link) return !requireLink;
  const other = elements[link.elementId];
  if (!other) return false;
  const back = other.kind === "load_point" && link.port === "load" ? other.joinedTo : linkAt(other, link.port);
  return back?.elementId === id && back.port === port;
}

function readableRunNode(elements: Readonly<Elements>, node: Node, requireLinks = false): boolean {
  const hash = node.indexOf("#");
  if (hash >= 0) {
    const part = elements[node.slice(0, hash)];
    if (part?.kind !== "part") return false;
    const type = elements[part.typeId];
    const port = node.slice(hash + 1);
    return type?.kind === "part_type" && type.definition.connectors.some(c => c.id === port)
      && returnsTo(elements, part.id, port, part.links?.[port], requireLinks);
  }
  const el = elements[node];
  if (el?.kind === "load_point") {
    const at = runEndOf(el);
    return at ? !!elements[at.elementId] : returnsTo(elements, el.id, "load", el.joinedTo, requireLinks);
  }
  if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") return false;
  if (elements[el.systemId]?.kind !== "mep_system") return false;
  return el.kind === "run_segment"
    ? returnsTo(elements, el.id, "start", el.links.start, requireLinks) && returnsTo(elements, el.id, "end", el.links.end, requireLinks)
    : (!requireLinks || el.ports.length > 0) && el.ports.every(p => returnsTo(elements, el.id, p.id, p.link, requireLinks));
}

/** Is this run node fully connected? Segments and fittings need a return
 * link on every port. Equipment is checked at the requested connector only.
 * This is a local topology check, independent of the service or design flow. */
export function runNodeConnected(elements: Readonly<Elements>, node: Node): boolean {
  return readableRunNode(elements, node, true);
}

/** Walk once from a known root, including point loads and network coupling overrides. */
export function runLoadTree(elements: Readonly<Elements>, root: Node) {
  const { order, parent, points, incomplete } = walkRunLoads(elements, root, false);
  return { order, parent, points, incomplete };
}

/** Check path integrity only when keeping the walk or answering an upstream query. */
function walkRunLoads(elements: Readonly<Elements>, root: Node, checkPath: boolean) {
  let incomplete = false;
  let pathInvalid = false;
  const parent = new Map<Node, Node | null>([[root, null]]);
  const order: Node[] = [];
  const queue: Node[] = [root];
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    if (n === undefined) break;
    order.push(n);
    // Verify each reverse edge while already visiting the node. Loads
    // still use the same spanning walk, even when no unique path exists.
    if (checkPath && !pathInvalid && !readableRunNode(elements, n)) pathInvalid = true;
    let back = checkPath ? parent.get(n) : null;
    for (const m of runNeighbours(elements, n).sort()) {
      if (parent.has(m)) {
        if (back === m) back = null;
        else if (checkPath) pathInvalid = true;
        continue;
      }
      if (!m.includes("#") && !elements[m]) {
        incomplete = true;
        continue;
      }
      parent.set(m, n);
      queue.push(m);
    }
    if (back != null) pathInvalid = true;
  }
  const rootEl = elements[root.includes("#") ? root.slice(0, root.indexOf("#")) : root];
  const systemEl = rootEl?.kind === "run_segment" || rootEl?.kind === "run_fitting" ? elements[rootEl.systemId] : undefined;
  const points = loadPointLoads(elements, { order, parent }, systemEl?.kind === "mep_system" ? systemEl.systemKind : systemKindNear(elements, order), (n) => runNeighbours(elements, n));
  return { order, parent, points, incomplete, incompletePath: incomplete || pathInvalid };
}

/** An additive supply tree can use design flows stated on all source ports.
 * No equal shares, generic equipment ratings or pressure assumptions. When
 * evidence is incomplete, demand is the known subtotal and peaks stay null. */
export function parallelSupplyBalance(elements: Readonly<Elements>, tree: ReturnType<typeof runLoadTree>) {
  const { order, points } = tree;
  const kind = systemKindNear(elements, order);
  const service = kind ? serviceById(kind) : null;
  const fixed = kind && isSupplyDeliveryKind(kind) && service?.regime === "pressure" &&
    service.connector === "pipe" && service.flowUnit === "GPM" && service.quantities.length === 1 && service.quantities[0] === "load.gpm_fixed";
  const net = new Map<Node, number>();
  let demand = 0, supply = 0, sources = 0;
  let complete = !tree.incomplete && !points.alsoRead.length;
  let declared = true;
  for (const n of order) {
    const el = elements[n];
    if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
      if (isRunEnd(elements, n) && !(el.kind === "run_fitting" && el.fittingType === "cap")) complete = false;
      continue;
    }
    if (el?.kind === "load_point") {
      if (primaryQuantity(loadPointSystemKind(elements, el)) !== primaryQuantity(kind)) { complete = false; continue; }
      const flow = declaredLoadPointDemand(elements, el);
      if (flow === null || flow < 0 || !Number.isFinite(flow)) complete = false;
      else { demand += flow; net.set(n, flow); }
      continue;
    }
    const hash = n.indexOf("#");
    const part = elements[n.slice(0, hash)];
    const type = part?.kind === "part" ? elements[part.typeId] : null;
    if (hash < 0 || part?.kind !== "part" || type?.kind !== "part_type" || isCouplerPart(elements, part)) {
      complete = false;
      continue;
    }
    const id = n.slice(hash + 1);
    const port = type.definition.connectors.find(c => c.id === id);
    if (port?.domain !== "pipe" || port.systemKind !== kind) { complete = false; continue; }
    const role = connectorRoleOf(elements, part, id);
    if (role === "passthrough" || (role === "load" && points.attachedParts.has(part.id))) continue;
    if (role === "source") sources++;
    if (points.own.has(n) || runNeighbours(elements, n).length !== 1) complete = false;
    // resolveDim falls back to zero on an absent parameter. Only an explicit
    // numeric design flow can establish that an outlet is idle.
    const spec = port.flow;
    const value = spec === undefined || (typeof spec === "object" && "param" in spec && typeof paramValue(type.definition, part.values, spec.param) !== "number")
      ? null : resolveDim(type.definition, part.values, spec);
    const valid = value !== null && Number.isFinite(value) && value >= 0;
    if (role === "source") {
      if (!valid || port.flowDirection === "in" || !part.links?.[id]) declared = false;
      else { supply += value; net.set(n, -value); }
    } else {
      // For supply balance, never compare a fallback such as a unit count
      // with an explicitly scheduled volume rate.
      const load = spec === undefined ? declaredConnectorDemand(elements, part, id) : value;
      if (load === null || !Number.isFinite(load) || load < 0) complete = false;
      else { demand += load; net.set(n, load); }
      if (!valid) declared = false;
    }
  }
  const balanced = Number.isFinite(demand + supply) && Math.abs(demand - supply) <= Number.EPSILON * order.length * Math.max(demand, supply);
  const peaks = fixed && sources >= 2 && declared && complete && balanced && isRunTree(elements, order)
    ? balancedSegmentPeaks(elements, order, tree.parent, net) : null;
  return { demand, complete, peaks };
}

/** Pick the same root for flow derivation and reads of an existing network. */
function flowRoot(elements: Readonly<Elements>, start: Node, visited: Set<Node>): Node | undefined {
  const nodes: Node[] = [];
  const stack: Node[] = [start];
  visited.add(start);
  while (stack.length > 0) {
    const n = stack.pop();
    if (n === undefined) break;
    nodes.push(n);
    for (const m of runNeighbours(elements, n)) {
      if (visited.has(m) || (!m.includes("#") && !elements[m])) continue;
      visited.add(m);
      stack.push(m);
    }
  }
  nodes.sort();
  const sourceNode = nodes.find((n) => isSourceNode(elements, n));
  // Without a unit or panel, a run still carries load. For gravity systems, a high
  // open stub must not take the outlet's load just because its id sorts first.
  const kind = sourceNode ? null : systemKindNear(elements, nodes);
  const outfall = kind && isGravity(kind) ? gravityOutfallNode(elements, nodes) : undefined;
  const supply = kind && !outfall ? inlineSupplyRoot(elements, nodes, kind) : undefined;
  return sourceNode ?? outfall ?? supply ?? nodes.find((n) => isRunEnd(elements, n)) ?? nodes.find((n) => !n.includes("#")) ?? nodes[0];
}

/**
 * The segment nearest the flow root on each requested node's own path.
 * A complete path without a segment maps to null. Incomplete paths are omitted.
 * On a warm tree visit only the union of requested paths, sharing their ancestors.
 * On a cold snapshot build the same rooted tree as derivation once per component.
 */
export function upstreamRunSegments(elements: Readonly<Elements>, starts: readonly RunGraphNode[]): ReadonlyMap<RunGraphNode, ElementId | null> {
  const cached = flowForestOf(elements)?.treeOf;
  const built = new Map<Node, Pick<FlowTree, "parent" | "incomplete">>();
  const memo = new Map<Node, ElementId | null>();
  const result = new Map<Node, ElementId | null>();
  for (const start of starts) {
    let tree = cached?.get(start) ?? built.get(start);
    if (!tree) {
      const root = flowRoot(elements, start, new Set());
      if (root === undefined) continue;
      const walk = walkRunLoads(elements, root, true);
      tree = { parent: walk.parent, incomplete: walk.incompletePath };
      for (const node of walk.order) built.set(node, tree);
    }
    if (tree.incomplete || !tree.parent.has(start)) continue;

    const path: Node[] = [];
    let node: Node | null = start;
    while (node !== null && !memo.has(node)) {
      path.push(node);
      node = tree.parent.get(node) ?? null;
    }
    let segment = node === null ? null : memo.get(node) ?? null;
    for (const ancestor of path.reverse()) {
      const el = elements[ancestor];
      if (segment === null && el?.kind === "run_segment") segment = el.id;
      memo.set(ancestor, segment);
    }
    result.set(start, segment);
  }
  return result;
}

/**
 * Of `segmentIds`, those on a system whose saved flows this copy keeps
 * (`ModelState.storedFlows`): not everything on it was read, so nothing here
 * can say what the segment carries after an edit. Empty on a whole model.
 */
export function segmentsKeepingStoredFlow(model: Pick<ModelState, "elements" | "storedFlows">, segmentIds: readonly string[]): string[] {
  const { elements, storedFlows } = model;
  if (!storedFlows || storedFlows.size === 0) return [];
  const keeps = new Map<Node, boolean>();
  for (const id of segmentIds) {
    if (keeps.has(id) || !elements[id]) continue;
    const seen = new Set<Node>();
    flowRoot(elements, id, seen);
    const kept = [...seen].some((n) => storedFlows.has(n));
    for (const n of seen) keeps.set(n, kept);
  }
  return segmentIds.filter((id) => keeps.get(id) === true);
}

/** One connected system: walk it, pick the root, sum loads below each node, write segment flows. */
function flowComponent(elements: Elements, start: Node, visited: Set<Node>, capture: FlowTree[] | null, storedFlows: ReadonlySet<string> | undefined): ElementId[] {
  const root = flowRoot(elements, start, visited);
  if (root === undefined) return [];

  const walk = walkRunLoads(elements, root, capture !== null);
  const { order, parent, points, incompletePath } = walk;
  // Not everything on this system was read, so a sum of what is here is too low. Keep the saved flows, and
  // keep no walk: the next edit would refold it.
  if (storedFlows && (order.some((n) => storedFlows.has(n)) || points.alsoRead.some((id) => storedFlows.has(id)))) return [];
  let shared = false;
  const sum = new Map<Node, number>();
  const ownOf = capture ? new Map<Node, number>() : null;
  let coupled = points.alsoRead.length > 0;
  for (let i = order.length - 1; i >= 0; i--) {
    const n = order[i];
    if (n === undefined) continue;
    const hash = n.indexOf("#");
    let own = points.own.get(n) ?? 0;
    if (hash >= 0) {
      const part = elements[n.slice(0, hash)];
      if (n !== root && part?.kind === "part" && !points.attachedParts.has(part.id) && !points.own.has(n)) {
        const load = connectorLoadOf(elements, part, n.slice(hash + 1));
        own += load.value;
        if (load.role === "source") shared = true;
      }
      if (capture && part?.kind === "part" && isCouplerPart(elements, part)) coupled = true;
    }
    if (ownOf) ownOf.set(n, own);
    const total = (sum.get(n) ?? 0) + own;
    sum.set(n, total);
    const up = parent.get(n);
    if (up !== null && up !== undefined) sum.set(up, (sum.get(up) ?? 0) + total);
  }
  // One changed load can invalidate the balance on all source legs, even those
  // outside its path to the root. Keep single-source edits on the local path.
  const peaks = shared ? parallelSupplyBalance(elements, walk).peaks : null;
  if (capture && ownOf) {
    const tree = captureTree(order, parent, ownOf, sum, coupled || shared, incompletePath);
    capture.push(peaks ? { ...tree, peaks } : tree);
  }
  const changed: ElementId[] = [];
  for (const n of order) {
    const el = elements[n];
    if (el?.kind !== "run_segment") continue;
    const carried = peaks ? Math.abs(peaks.get(n) ?? 0) : sum.get(n) ?? 0;
    const flow = Math.round(carried * 1000) / 1000;
    if (el.flow !== flow) {
      elements[n] = { ...el, flow };
      changed.push(el.id);
    }
  }
  return changed;
}

/** The system of the first run element in a walk (the root may be a part connector). */
function systemKindNear(elements: Readonly<Elements>, order: readonly Node[]): string | null {
  for (const n of order) {
    const el = elements[n];
    if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
      const system = elements[el.systemId];
      return system?.kind === "mep_system" ? system.systemKind : null;
    }
  }
  return null;
}
