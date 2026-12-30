// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { linkAdapterId, linkServing, type ModelState, type PartInstance, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import { distributionOf, distributionSupplyLink, electricalConnectorIds, fedDistributionOf, isGeneratorAccessory } from "./systems";
import { deviceSupplyLink, loadsThroughHost, supplyHostOf, SUPPLY_FROM_HOST_KEY } from "./host-supply";
import { isDemolished } from "./loads";
import { standbyKindOf } from "./standby-role";
import { emergencyModeOf } from "./outage";

const id = z.string().min(1).max(200).regex(/\S/);
const supplyPathInput = z.strictObject({
  sourceId: id,
  loadIds: z.array(id).min(1).max(100).refine(ids => new Set(ids).size === ids.length, "Give each load ID once."),
});
export type SupplyPathSpec = z.infer<typeof supplyPathInput>;

/** Steps are ordered from the named source toward the requested part. A
 * host step is not a wire, and a link step is not a physical cable route. */
export type SupplyPathStep =
  | { readonly kind: "service_link"; readonly linkId: string; readonly fromPartId: string; readonly sourcePort: string; readonly toPartId: string; readonly memberPort: string }
  | { readonly kind: "host_supply"; readonly hostPartId: string; readonly partId: string; readonly memberPort: string };

export type SupplyPathReason =
  | "incomplete_scope" | "source_not_supported" | "same_source_and_load" | "part_not_readable"
  | "unsupported_distribution" | "unsupported_standby" | "generator_accessory_boundary"
  | "ambiguous_input" | "unsupported_port" | "inconsistent_link" | "host_supply_unassessed" | "cycle"
  | "no_modeled_branch" | "upstream_ends_before_source" | "unreadable_record";

export type SupplyPathRow =
  | { readonly loadId: string; readonly status: "connected"; readonly steps: readonly SupplyPathStep[] }
  | { readonly loadId: string; readonly status: "not_supplied" | "unassessed"; readonly stoppedAt: string; readonly reason: SupplyPathReason };

export interface SupplyPathReport {
  readonly modelId: string;
  readonly revision: number;
  readonly sourceId: string;
  readonly scope: "complete" | "incomplete";
  readonly rows: readonly SupplyPathRow[];
  readonly basis: string;
}

type Elements = ModelState["elements"];
type Incoming = { readonly link: ServiceLink; readonly memberPort: string };
type Inputs = { readonly ok: true; readonly rows: readonly Incoming[] } | { readonly ok: false; readonly reason: SupplyPathReason };
const BASIS = "Declared native service-link and seated host connectivity only, from the named distribution output on this working model. Single-path radial chains, non-demolished placed records only; no supply inference upstream of the named boundary; not energized state, availability, voltage, transfer position, capacity, protection, physical routing or installation approval.";

// Native part/type/level/link records have no soft-delete field. Reject a
// malformed stored deletion marker defensively without treating it as a native property.
const hasDeletedMarker = (record: object): boolean => "deleted" in record && Boolean(record.deleted);

function activePart(elements: Elements, partId: string): PartInstance | null {
  const part = elements[partId];
  if (part?.kind !== "part" || hasDeletedMarker(part) || part.planned !== undefined || isDemolished(elements, part)) return null;
  const type = elements[part.typeId];
  const level = elements[part.levelId];
  return type?.kind === "part_type" && !hasDeletedMarker(type) && level?.kind === "level" && !hasDeletedMarker(level) ? part : null;
}

/** Look for forward memberships as well as the normal part.served lookup.
 * A missing reciprocal record is not proof of absence. Only electrical
 * claims (and records asserting an electrical port) participate. */
function indexMembers(elements: Elements) {
  const incoming = new Map<string, Incoming[]>();
  for (const link of Object.values(elements)) {
    if (link.kind !== "service_link" || hasDeletedMarker(link)) continue;
    for (const member of link.members) {
      const entry = incoming.get(member.elementId) ?? [];
      entry.push({ link, memberPort: member.connector });
      incoming.set(member.elementId, entry);
    }
  }
  return incoming;
}

function directInputs(elements: Elements, incoming: ReadonlyMap<string, readonly Incoming[]>, part: PartInstance, ports: readonly string[]): Inputs {
  if (new Set(ports).size !== ports.length) return { ok: false, reason: "ambiguous_input" };
  const rows = (incoming.get(part.id) ?? []).filter(({ link, memberPort }) => linkAdapterId(link) === "electrical" || ports.includes(memberPort));
  const bad = (): Inputs => ({ ok: false, reason: "inconsistent_link" });
  const seen = new Set<string>();
  for (const { link, memberPort } of rows) {
    if (linkAdapterId(link) !== "electrical" || isDemolished(elements, link) || (link.role !== "branch" && link.role !== "feeder") ||
        (link.role === "feeder" && link.members.length !== 1) || !ports.includes(memberPort) || seen.has(memberPort) || linkServing(elements, part.id, memberPort)?.id !== link.id) return bad();
    seen.add(memberPort);
  }
  for (const [port, linkId] of Object.entries(part.served ?? {})) {
    const link = elements[linkId];
    // An unknown stored link cannot establish that the port has no supply.
    if (link?.kind !== "service_link" || hasDeletedMarker(link)) return bad();
    if (linkAdapterId(link) !== "electrical" && !ports.includes(port)) continue;
    if (!rows.some(row => row.link.id === link.id && row.memberPort === port)) return bad();
  }
  return rows.length > 1 ? { ok: false, reason: "ambiguous_input" } : { ok: true, rows };
}

function serviceStep(elements: Elements, from: PartInstance, to: PartInstance, { link, memberPort }: Incoming): SupplyPathStep | null {
  const info = distributionOf(elements, from);
  if (!info || link.source.elementId !== from.id || link.source.port !== info.port ||
      (from.feeds ?? []).filter(x => x === link.id).length !== 1 ||
      linkServing(elements, to.id, memberPort)?.id !== link.id) return null;
  return { kind: "service_link", linkId: link.id, fromPartId: from.id, sourcePort: link.source.port, toPartId: to.id, memberPort };
}

const hasOwnPower = (elements: Elements, part: PartInstance): boolean => {
  const mode = emergencyModeOf(elements, part);
  return mode === "battery_pack" || mode === "self_powered";
};

function supplyRow(elements: Elements, incoming: ReadonlyMap<string, readonly Incoming[]>, sourceId: string, loadId: string): SupplyPathRow {
  const fail = (stoppedAt: string, reason: SupplyPathReason, status: "not_supplied" | "unassessed" = "unassessed"): SupplyPathRow =>
    ({ loadId, status, stoppedAt, reason });
  if (sourceId === loadId) return fail(loadId, "same_source_and_load");
  const source = activePart(elements, sourceId);
  const sourceInfo = source && distributionOf(elements, source);
  if (!source || !sourceInfo) return fail(sourceId, "source_not_supported");
  if (sourceInfo.kind === "generator" || sourceInfo.kind === "transfer_switch" || standbyKindOf(elements, source) ||
      hasOwnPower(elements, source)) return fail(sourceId, "unsupported_standby");
  if (sourceInfo.alternateInput) return fail(sourceId, "ambiguous_input");
  const sourceInputs = directInputs(elements, incoming, source, electricalConnectorIds(elements, source));
  if (!sourceInputs.ok) return fail(sourceId, sourceInputs.reason);
  const sourceInput = sourceInputs.rows[0];
  if (!sourceInput && source.values[SUPPLY_FROM_HOST_KEY] === true) return fail(sourceId, "host_supply_unassessed");
  if (sourceInput) {
    if (distributionSupplyLink(elements, source, sourceInfo)?.id !== sourceInput.link.id ||
        fedDistributionOf(elements, sourceInput.link)?.id !== source.id) return fail(sourceId, "unsupported_distribution");
    const upstream = activePart(elements, sourceInput.link.source.elementId);
    if (!upstream || !serviceStep(elements, upstream, source, sourceInput)) return fail(sourceId, "inconsistent_link");
    if (upstream.id === sourceId) return fail(sourceId, "cycle");
    const upstreamInfo = distributionOf(elements, upstream);
    if (upstreamInfo?.kind === "generator" || upstreamInfo?.kind === "transfer_switch" || upstreamInfo?.alternateInput ||
        standbyKindOf(elements, upstream) || hasOwnPower(elements, upstream)) return fail(sourceId, "unsupported_standby");
  }
  const seen = new Set<string>();
  const backwards: SupplyPathStep[] = [];
  let current = loadId;
  for (;;) {
    if (seen.has(current)) return fail(current, "cycle");
    seen.add(current);
    const part = activePart(elements, current);
    if (!part) return fail(current, "part_not_readable");
    const info = distributionOf(elements, part);
    const ports = electricalConnectorIds(elements, part);
    // The existing accessory boundary is independent of a valid input port:
    // a branch to a generator is never proof of its output supply.
    if ((incoming.get(part.id) ?? []).some(row => isGeneratorAccessory(row.link, info)))
      return fail(current, "generator_accessory_boundary");
    const inputs = directInputs(elements, incoming, part, ports);
    if (!inputs.ok) return fail(current, inputs.reason);
    const entry = inputs.rows[0];
    if (info?.kind === "generator" || info?.kind === "transfer_switch" || standbyKindOf(elements, part) ||
        hasOwnPower(elements, part)) return fail(current, "unsupported_standby");
    if (info?.alternateInput) return fail(current, "ambiguous_input");
    if (current === sourceId) {
      if (sourceInput && seen.has(sourceInput.link.source.elementId)) return fail(current, "cycle");
      return { loadId, status: "connected", steps: backwards.reverse() };
    }
    const type = elements[part.typeId];
    if (type?.kind !== "part_type") return fail(current, "part_not_readable");
    if (!info && type.definition.category === "electrical_equipment") return fail(current, "unsupported_distribution");
    if (!ports.length) return fail(current, "unsupported_port");
    if (!info && ports.length !== 1) return fail(current, "ambiguous_input");
    if (entry) {
      if (info && (distributionSupplyLink(elements, part, info)?.id !== entry.link.id ||
          fedDistributionOf(elements, entry.link)?.id !== part.id)) return fail(current, "unsupported_distribution");
      if (!info && (entry.link.role !== "branch" || deviceSupplyLink(elements, part, entry.memberPort)?.id !== entry.link.id)) return fail(current, "inconsistent_link");
      const from = activePart(elements, entry.link.source.elementId);
      if (!from) return fail(entry.link.source.elementId, "part_not_readable");
      const step = serviceStep(elements, from, part, entry);
      if (!step) return fail(current, "inconsistent_link");
      backwards.push(step);
      current = from.id;
      continue;
    }
    if (part.values[SUPPLY_FROM_HOST_KEY] === true) {
      if (info || ports.length !== 1 || !ports[0]) return fail(current, "host_supply_unassessed");
      const host = supplyHostOf(elements, part);
      if (!host || seen.has(host.id) || !activePart(elements, host.id) || host.values[SUPPLY_FROM_HOST_KEY] === true)
        return fail(current, "host_supply_unassessed");
      const hostPorts = electricalConnectorIds(elements, host);
      const hostDirect = directInputs(elements, incoming, host, hostPorts);
      if (!hostDirect.ok || hostPorts.length !== 1 || hostDirect.rows.length !== 1)
        return fail(current, "host_supply_unassessed");
      const hostEntry = hostDirect.rows[0];
      const supplied = deviceSupplyLink(elements, part, ports[0]);
      if (!hostEntry || supplied?.id !== hostEntry.link.id || !loadsThroughHost(elements, host).some(p => p.id === part.id))
        return fail(current, "host_supply_unassessed");
      backwards.push({ kind: "host_supply", hostPartId: host.id, partId: part.id, memberPort: ports[0] });
      current = host.id;
      continue;
    }
    return fail(current, info ? "upstream_ends_before_source" : "no_modeled_branch", "not_supplied");
  }
}

/** Read-only, named-source positive connectivity. A missing record may mean
 * a partial read, so the host must explicitly supply complete scope. */
export function modeledSupplyPaths(model: ModelState, input: unknown, scope?: PackReadScope): SupplyPathReport | { readonly refused: string } {
  const parsed = supplyPathInput.safeParse(input);
  if (!parsed.success) return { refused: "Give one sourceId and one to 100 distinct loadIds." };
  const { sourceId, loadIds } = parsed.data;
  const complete = scope?.complete === true && ["part", "part_type", "service_link", "level"].every(kind => scope.holdsAll(kind));
  const base = { modelId: model.modelId, revision: model.revision, sourceId, basis: BASIS };
  if (!complete) return { ...base, scope: "incomplete", rows: loadIds.map(loadId => ({ loadId, status: "unassessed", stoppedAt: loadId, reason: "incomplete_scope" })) };
  let incoming: ReturnType<typeof indexMembers>;
  try { incoming = indexMembers(model.elements); }
  catch { return { ...base, scope: "complete", rows: loadIds.map(loadId => ({ loadId, status: "unassessed", stoppedAt: loadId, reason: "unreadable_record" })) }; }
  return { ...base, scope: "complete", rows: loadIds.map(loadId => {
    try { return supplyRow(model.elements, incoming, sourceId, loadId); }
    catch { return { loadId, status: "unassessed", stoppedAt: loadId, reason: "unreadable_record" }; }
  }) };
}
