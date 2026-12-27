// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  builtinPartType, elementsOfKind, executeCommand, linkAdapterId, linkDesign, serviceHasMember, serviceLinkName,
  type Command, type ModelState, type PartInstance, type ServiceLink,
} from "@permitzip/bim-kernel";
import { disconnectStarter, distributionOf } from "./systems";

type Batch = Extract<Command, { type: "batch_edits" }>;
type Step = Batch["commands"][number];
const id = z.string().trim().min(1);
export const disconnectPlanInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("insert"), equipment: id, disconnectId: id.optional(), mark: id.optional(),
    typeId: id.optional(), fused: z.boolean().optional(), sourceId: id.optional(), positions: z.array(z.number().int().positive()).optional(),
    ratingA: z.number().positive().optional(), downstreamLinkId: id.optional(),
    dxMm: z.number().finite().optional(), dyMm: z.number().finite().optional(), heightMm: z.number().finite().optional(),
  }).strict(),
  z.object({ action: z.literal("remove"), equipment: id }).strict(),
]);
type Request = z.output<typeof disconnectPlanInput>;

class DisconnectProblem extends Error {}

/** One load can have other services. Never guess which of two power inputs to reroute. */
function electricalFeed(model: ModelState, part: PartInstance) {
  const links = Object.values(part.served ?? {}).map(linkId => {
    const link = model.elements[linkId];
    if (link?.kind !== "service_link" || !serviceHasMember(link, part.id)) {
      throw new DisconnectProblem("Include all service links to this equipment before changing its disconnect.");
    }
    return link;
  });
  const feeds = links.filter((link) => linkAdapterId(link) === "electrical");
  const link = feeds[0];
  if (!link) return undefined;
  const ends = link.members.filter((member) => member.elementId === part.id);
  const member = ends[0];
  if (feeds.length !== 1 || ends.length !== 1 || !member) {
    throw new DisconnectProblem(`Equipment "${part.mark || part.id}" has multiple electrical inputs. Review its feeds before changing a disconnect.`);
  }
  return { link, member };
}

function breakerRating(link: ServiceLink): number | undefined {
  const design = linkDesign(link, "electrical");
  if (design === undefined) return undefined;
  if (design && typeof design === "object" && !Array.isArray(design)) {
    if (!("ratingA" in design) || design.ratingA === undefined) return undefined;
    if (typeof design.ratingA === "number" && Number.isFinite(design.ratingA) && design.ratingA > 0) return design.ratingA;
  }
  throw new DisconnectProblem(`Check the breaker rating on ${link.id} before inserting a disconnect.`);
}

/** Preflight the editor default without running a placement every render. */
export function disconnectStarterProblem(model: ModelState, part: PartInstance): string | null {
  try {
    const upstream = electricalFeed(model, part)?.link;
    const starter = disconnectStarter(model.elements, upstream?.source.elementId ?? null, (upstream && breakerRating(upstream)) ?? 30, false, part.id);
    return "refused" in starter ? starter.refused : null;
  } catch (error) {
    if (error instanceof DisconnectProblem) return error.message;
    throw error;
  }
}

function freeId(model: ModelState, base: string) {
  let result = base;
  for (let n = 2; model.elements[result]; n++) result = base + "-" + n;
  return result;
}

function insert(model: ModelState, part: PartInstance, feed: ReturnType<typeof electricalFeed>,
  spec: Extract<Request, { action: "insert" }>) {
  const upstream = feed?.link;
  const breakerA = upstream && breakerRating(upstream);
  const ratingA = spec.ratingA ?? breakerA ?? 30;
  const dedicated = upstream?.members.length === 1;
  // A rating asked for sizes the switch. It never changes the breaker the equipment already has.
  const circuitA = breakerA ?? ratingA;
  const switchA = Math.max(ratingA, circuitA);
  const sourceId = upstream?.source.elementId ?? spec.sourceId;
  let typeId = spec.typeId;
  if (typeId === undefined) {
    const starter = disconnectStarter(model.elements, sourceId ?? null, switchA, spec.fused, part.id);
    if ("refused" in starter) throw new DisconnectProblem(starter.refused);
    typeId = starter.typeId;
  }
  const name = part.mark.trim() || part.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "eq";
  const disconnectId = spec.disconnectId ?? freeId(model, `disc-${slug}`);
  const mark = spec.mark ?? `SD-${name}`;
  const stored = model.elements[typeId];
  const definition = stored?.kind === "part_type" ? stored.definition : builtinPartType(typeId)?.definition;
  if (!definition) throw new DisconnectProblem(`Include disconnect type "${typeId}" in the model or choose a library switch.`);
  const fields = new Set(definition.instanceParams.map(p => p.name));
  const place: Step = {
    type: "place_part", typeId, partId: disconnectId, mark, levelId: part.levelId,
    ...(stored ? {} : { partType: definition }),
    position: { x: Math.round(part.position.x + (spec.dxMm ?? -900)), y: Math.round(part.position.y + (spec.dyMm ?? 0)) },
    offsetMm: Math.round(spec.heightMm ?? (part.offsetMm || 1200)),
    values: { ...(fields.has("panel_name") ? { panel_name: mark } : {}), ...(fields.has("serves") ? { serves: name } : {}) },
  };
  // Resolve the actual instance, including formula-driven ratings and custom types.
  const trial = executeCommand(model, place);
  if (!trial.ok) throw new DisconnectProblem(trial.error.message);
  const disc = trial.model.elements[disconnectId];
  const info = disc?.kind === "part" ? distributionOf(trial.model.elements, disc) : null;
  if (info?.kind !== "disconnect") throw new DisconnectProblem(`"${typeId}" is not a disconnect switch. Choose a disconnect part type.`);
  if (info.busA === null || info.busA < switchA) throw new DisconnectProblem(`Choose a disconnect switch rated at least ${switchA} A. Check the selected type's switch rating.`);

  const notes: string[] = [];
  if (info.ocpdRole === "integral_ocpd" && info.mainA !== null && info.mainA !== ratingA) {
    const device = info.fused ? "fuses" : "breaker";
    notes.push(`${mark} has ${info.mainA} A ${device}, ${info.mainA > ratingA ? "above" : "below"} the ${ratingA} A for ${name}. Check them against its nameplate, or pass typeId with the ${device} it needs.`);
  }

  const commands: Step[] = [place];
  const member = feed?.member;
  if (upstream) commands.push({ type: "remove_link_members", linkId: upstream.id, elementIds: [part.id] });
  let upstreamLinkId: string | null = null;
  if (upstream && dedicated) {
    // Keep the actual link, its design, breaker positions, port and physical assignments.
    upstreamLinkId = upstream.id;
    commands.push({ type: "add_link_members", linkId: upstream.id, members: [{ elementId: disconnectId }], inferRoleWhenEmpty: true });
  } else if (sourceId) {
    upstreamLinkId = freeId(model, `ckt-${sourceId}-to-${disconnectId}`);
    commands.push({ type: "create_service_link", linkId: upstreamLinkId, sourceId,
      ...(spec.positions ? { positions: spec.positions } : {}), members: [{ elementId: disconnectId }],
      description: `${name} (via ${mark})`, electrical: { ratingA: circuitA } });
    if (upstream) notes.push(`${name} shared circuit ${serviceLinkName(model.elements, upstream)}. It is now on its own ${circuitA} A circuit through ${mark}.`);
  }
  const downstreamLinkId = spec.downstreamLinkId ?? freeId(model, `ckt-${disconnectId}-to-${slug}`);
  commands.push({ type: "create_service_link", linkId: downstreamLinkId, sourceId: disconnectId,
    members: [member ?? { elementId: part.id }], description: `${name} local feed`, electrical: { ratingA } });
  const command: Batch = { type: "batch_edits", label: `Add local disconnect ${mark}`, commands };
  return { command, result: { disconnectId, mark, typeId, upstreamLinkId, downstreamLinkId, notes } };
}

function remove(model: ModelState, feed: ReturnType<typeof electricalFeed>) {
  if (!feed) throw new DisconnectProblem("This equipment is not fed from a local disconnect.");
  const { link: downstream, member } = feed;
  const disc = model.elements[downstream.source.elementId];
  if (disc?.kind !== "part" || distributionOf(model.elements, disc)?.kind !== "disconnect") {
    throw new DisconnectProblem("Include the local disconnect and its type and check that it feeds this equipment.");
  }
  const upstream = electricalFeed(model, disc)?.link;
  if (downstream.members.length !== 1 || (upstream && upstream.members.length !== 1)
    || disc.feeds?.length !== 1 || disc.feeds[0] !== downstream.id
    || Object.values(disc.served ?? {}).some(id => id !== upstream?.id)) {
    throw new DisconnectProblem("This switch serves other connections. Review them before removing the disconnect.");
  }
  const commands: Step[] = [];
  const restoredLinkId = upstream?.id ?? null;
  if (restoredLinkId) commands.push({ type: "remove_link_members", linkId: restoredLinkId, elementIds: [disc.id] });
  commands.push({ type: "delete_elements", ids: [downstream.id, disc.id], policy: "cascade" });
  if (restoredLinkId) {
    commands.push({ type: "add_link_members", linkId: restoredLinkId, members: [member], inferRoleWhenEmpty: true });
    const runs = downstream.realizedBy;
    if (runs?.length) {
      const realizedBy = [...new Set([...(upstream?.realizedBy ?? []), ...runs])];
      commands.push({ type: "edit_service_link", linkId: restoredLinkId, realizedBy });
    }
  }
  const command: Batch = { type: "batch_edits", label: `Remove local disconnect ${disc.mark || disc.id}`, commands };
  return { command, result: { removedDisconnectId: disc.id, restoredLinkId } };
}

/** A read-only proposal for the editor and BIMScript. Apply through normal host permissions and undo. */
export function planDisconnect(model: ModelState, input: Request) {
  const found = model.elements[input.equipment];
  const name = input.equipment.trim().toLowerCase();
  const matches = found?.kind === "part" ? [found] : name ? elementsOfKind(model.elements, "part").filter(p => p.mark.trim().toLowerCase() === name) : [];
  const part = matches[0];
  if (!part) return { refused: `Equipment "${input.equipment}" was not found in the model.` };
  if (matches.length !== 1) return { refused: `Multiple parts are marked "${input.equipment}". Specify an equipment ID.` };
  try {
    const feed = electricalFeed(model, part);
    return input.action === "insert" ? insert(model, part, feed, input) : remove(model, feed);
  } catch (error) {
    if (error instanceof DisconnectProblem) return { refused: error.message };
    throw error;
  }
}
