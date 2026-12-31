// SPDX-License-Identifier: Apache-2.0
import { serviceById, type BimElement, type DiagramLinkEdge, type ElementId, type UnitSystem } from "@permitzip/bim-kernel";
import { mechanicalLogicalLinks, type MechanicalLogicalLink } from "../connections/couplings";

// Established diagram abbreviations can differ from a plan's inline labels.
const SCHEMATIC_CODE: Readonly<Record<string, string>> = {
  supply_air: "SA",
  return_air: "RA",
  exhaust_air: "EA",
  outside_air: "OA",
  relief_air: "RLA",
  transfer_air: "TA",
  "mechanical.transfer_air": "TA",
  chilled_water_supply: "CWS",
  chilled_water_return: "CWR",
  heating_water_supply: "HWS",
  heating_water_return: "HWR",
  hydronic_supply: "HYS",
  hydronic_return: "HYR",
  condensate: "CD",
  refrigerant: "REF",
};

/** Routed pipes and logical links must use the same code on both schematics. */
export function schematicServiceCode(systemKind: string): string {
  return serviceById(systemKind)?.lineCode || SCHEMATIC_CODE[systemKind] || systemKind.toUpperCase().slice(0, 4);
}

interface SchematicLink {
  readonly entry: MechanicalLogicalLink;
  readonly index: number;
  readonly control: boolean;
}

/** Keep the original member index for stable edge ids when links are hidden. */
export function visibleSchematicLinks(elements: Readonly<Record<string, BimElement>>, hidden: ReadonlySet<string>, showControls: boolean, units: UnitSystem): SchematicLink[] {
  const links: SchematicLink[] = [];
  mechanicalLogicalLinks(elements, units).forEach((entry, index) => {
    const control = entry.kind === "control" || entry.kind === "signal";
    if (control && !showControls) return;
    if (hidden.has(entry.link.id) || hidden.has(entry.sourceId) || hidden.has(entry.targetId)) return;
    if (elements[entry.sourceId]?.kind !== "part" || elements[entry.targetId]?.kind !== "part") return;
    links.push({ entry, index, control });
  });
  return links;
}

interface PathEnd {
  readonly id: string;
  readonly port?: string;
}

const endKey = (id: string, port: string | undefined): string => `${id}#${port ?? ""}`;

/** Whether the routed runs join two ports on one service, straight or through the parts in line between them. */
function pathsThroughParts(edges: readonly DiagramLinkEdge[]): (from: PathEnd, to: PathEnd, service: string) => boolean {
  const next = new Map<string, DiagramLinkEdge[]>();
  for (const edge of edges) {
    const list = next.get(edge.fromNodeId);
    if (list) list.push(edge);
    else next.set(edge.fromNodeId, [edge]);
  }
  // One link can name many members, so each port's reach is walked once.
  const reach = new Map<string, ReadonlySet<string>>();
  function reachOf(from: PathEnd, service: string): ReadonlySet<string> {
    const found = new Set<string>();
    const seen = new Set([from.id]);
    const queue = (next.get(from.id) ?? []).filter((e) => endKey("", e.fromPortId) === endKey("", from.port));
    for (const edge of queue) {
      if (edge.service !== service) continue;
      found.add(endKey(edge.toNodeId, edge.toPortId));
      if (seen.has(edge.toNodeId)) continue;
      seen.add(edge.toNodeId);
      queue.push(...(next.get(edge.toNodeId) ?? []));
    }
    return found;
  }
  return (from, to, service) => {
    const key = `${service}:${endKey(from.id, from.port)}`;
    const found = reach.get(key) ?? reachOf(from, service);
    reach.set(key, found);
    return found.has(endKey(to.id, to.port));
  };
}

/** Grow the diagram from routed and logical equipment, then draw each reachable control link once. */
export function appendSchematicLinks(links: readonly SchematicLink[], options: {
  readonly elements: Readonly<Record<string, BimElement>>;
  readonly partIds: Set<ElementId>;
  readonly reads: Set<ElementId>;
  readonly edges: DiagramLinkEdge[];
  readonly routedKeySet: ReadonlySet<string>;
  readonly includesService: (entry: MechanicalLogicalLink) => boolean;
  readonly serviceCode: (service: string) => string;
}): void {
  const { elements, partIds, reads, edges, routedKeySet, includesService, serviceCode } = options;
  const neighbours = new Map<ElementId, ElementId[]>();
  function connect(from: ElementId, to: ElementId): void {
    const list = neighbours.get(from);
    if (list) list.push(to);
    else neighbours.set(from, [to]);
  }
  const included: SchematicLink[] = [];
  for (const link of links) {
    const { entry, control } = link;
    if (control) {
      // Sensors feed a controller, which in turn drives equipment. Walk both directions.
      connect(entry.sourceId, entry.targetId);
      connect(entry.targetId, entry.sourceId);
    } else {
      if (!includesService(entry)) continue;
      partIds.add(entry.sourceId);
      partIds.add(entry.targetId);
    }
    included.push(link);
  }
  // The physical graph already includes the equipment in scope. A shared
  // controller can bring in sensors, but cannot reconnect an excluded plant.
  function isControlDevice(id: ElementId): boolean {
    const part = elements[id];
    const type = part?.kind === "part" ? elements[part.typeId] : undefined;
    if (type?.kind !== "part_type") return false;
    const { sections, connectors } = type.definition;
    if (sections?.length && sections.every((s) => s.role === "controls" || s.role === "sensor")) return true;
    return !connectors.some((c) => c.domain === "duct" || c.domain === "pipe");
  }
  // Each part enters the queue once even when controls form feedback loops.
  if (neighbours.size > 0) {
    const queue = [...partIds];
    for (const id of queue) {
      for (const next of neighbours.get(id) ?? []) {
        if (partIds.has(next) || !isControlDevice(next)) continue;
        partIds.add(next);
        queue.push(next);
      }
    }
  }
  const runsThrough = pathsThroughParts(edges);
  for (const { entry, index, control } of included) {
    if (control && (!partIds.has(entry.sourceId) || !partIds.has(entry.targetId))) continue;
    reads.add(entry.link.id);
    // Drawn the way it runs. The link's own ends say what serves what.
    const { from, to } = entry.flow;
    const dupKey = `${from.id}#${from.port ?? ""}->${to.id}#${to.port ?? ""}:${entry.service}`;
    if (!control && routedKeySet.has(dupKey)) continue;
    // The runs already reach it through a damper, box or pump: a second line would read as a second duct. A bypass is one.
    if (!control && entry.kind !== "bypass" && runsThrough(from, to, entry.service)) continue;
    const code = control ? "CTL" : serviceCode(entry.service);
    const label = entry.label ? (control ? entry.label : `${code} ${entry.label}`) : code;
    edges.push({
      id: `edge:link:${entry.link.id}:${index}`,
      fromNodeId: from.id,
      ...(from.port !== undefined ? { fromPortId: from.port } : {}),
      toNodeId: to.id,
      ...(to.port !== undefined ? { toPortId: to.port } : {}),
      service: entry.service,
      kind: entry.kind,
      label,
      ...(entry.load ? { load: entry.load } : {}),
      elementIds: [entry.link.id],
      selects: entry.link.id,
      ...(entry.dashed ? { dashed: true } : {}),
    });
  }
}
