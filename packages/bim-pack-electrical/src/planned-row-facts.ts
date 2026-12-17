import { linkAdapterId, linkDesign, serviceLinkName, typicalMultiplier, type ElectricalLinkDesign, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { hasAssignedLoad, linkLoad } from "./circuiting/link-load";
import type { LinkLoad } from "./connections/engine";
import { electricalLoadOf, isDemolished } from "./connections/loads";
import { electricalConnections, isCircuitableLoad } from "./connections/panel";
import { distributionOf, electricalName, feedsDistribution } from "./connections/systems";

/**
 * What the electrical add-on says about a planned row in the Not placed yet
 * list (a pack read the tool server merges into the row, see
 * `notPlacedYet` in @permitzip/bim-mcp): its circuit as the list's Circuit
 * button reads it, its name or "none yet", and nothing for a part with no
 * electrical load. A row with no circuit yet is counted as waiting.
 */
export const ELECTRICAL_PLANNED_ROW_FACTS: PackReadDef = {
  id: "electrical.planned_row_facts",
  label: "A planned part's circuit",
  run(model: ModelState, input: unknown) {
    const elementId = typeof input === "object" && input !== null && "elementId" in input ? (input as { elementId: unknown }).elementId : null;
    if (typeof elementId !== "string") return null;
    const part = model.elements[elementId];
    if (part?.kind !== "part" || !isCircuitableLoad(model.elements, part)) return null;
    const circuit = electricalConnections(model.elements, elementId).find((c) => c.circuit)?.circuit?.name ?? "none yet";
    return { facts: { circuit }, ...(circuit === "none yet" ? { waiting: "waiting_for_a_circuit" } : {}) };
  },
};

const SOURCE_WORDS: Readonly<Record<string, string>> = { panelboard: "panel", transfer_switch: "transfer switch", tap_box: "tap box" };

function elementIdOf(input: unknown): string | null {
  const id = typeof input === "object" && input !== null && "elementId" in input ? (input as { elementId: unknown }).elementId : null;
  return typeof id === "string" ? id : null;
}

/** "panel LP-1" and "slots 1, 3": a circuit's source and positions in the words a panel schedule uses. */
function sourceWords(model: ModelState, link: ServiceLink): { source: string; positions?: string } {
  const part = model.elements[link.source.elementId];
  const info = part?.kind === "part" ? distributionOf(model.elements, part) : null;
  const source = part?.kind === "part" ? `${info ? `${SOURCE_WORDS[info.kind] ?? info.kind} ` : ""}${electricalName(model.elements, part)}` : link.source.elementId;
  const slots = [...link.source.positions].sort((a, b) => a - b);
  return { source, ...(slots.length > 0 ? { positions: `${slots.length === 1 ? "slot" : "slots"} ${slots.join(", ")}` } : {}) };
}

interface LinkLoadCompleteness {
  missingMembers: boolean;
  unquantified: number;
  unresolvedMotorHp: number;
  /** What lacks load data, in words: "RTU-1 (no VA, watts or MCA)", "panel LP-2 (no circuits and no assigned load)". */
  missing: string[];
}

/** At most this many missing items are named; the rest are counted. */
const MISSING_NAMED = 5;

/** "unknown: RTU-1 has no VA, watts or MCA" — what is missing, so the reader knows what to record. */
function unknownText(state: LinkLoadCompleteness): string {
  const named = state.missing.slice(0, MISSING_NAMED);
  const more = state.missing.length - named.length;
  return named.length === 0 ? "unknown (missing load data)" : `unknown (missing load data: ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""})`;
}

/**
 * Checks whether a circuit or feeder's connected load can be totalled cleanly
 * from this model slice: every served member (and downstream panel/circuit for
 * a feeder) must be present, and no active member may rely solely on motor HP
 * (which needs an NEC edition's full-load current table).
 */
function inspectLinkLoad(elements: ModelState["elements"], link: ServiceLink, visited = new Set<string>(), scale = 1): LinkLoadCompleteness {
  const out: LinkLoadCompleteness = { missingMembers: false, unquantified: 0, unresolvedMotorHp: 0, missing: [] };
  if (visited.has(link.id)) return out;
  visited.add(link.id);
  // A spare branch carries zero. A feeder without a destination lacks evidence.
  if (link.role === "feeder" && link.members.length === 0) {
    out.unquantified++;
    out.missing.push(`${serviceLinkName(elements, link)} feeds nothing`);
  }
  // A bus link (a cross-bus to a switchboard section) carries the section's loads, like a feeder.
  const feeds = feedsDistribution(elements, link);
  const source = elements[link.source.elementId];
  if (source?.kind !== "part") {
    out.missingMembers = true;
    return out;
  }
  for (const m of link.members) {
    const member = elements[m.elementId];
    if (!member) {
      out.missingMembers = true;
      continue;
    }
    if (member.kind !== "part") continue;
    const type = elements[member.typeId];
    if (type?.kind !== "part_type") {
      out.missingMembers = true;
      continue;
    }
    const mult = scale * typicalMultiplier(elements, member, source).count;
    if (feeds) {
      let hasDownstream = false;
      for (const subId of member.feeds ?? []) {
        const sub = elements[subId];
        if (!sub) {
          out.missingMembers = true;
          continue;
        }
        if (sub.kind === "service_link" && linkAdapterId(sub) === "electrical") {
          hasDownstream = true;
          const nested = inspectLinkLoad(elements, sub, visited, mult);
          if (nested.missingMembers) out.missingMembers = true;
          out.unquantified += nested.unquantified;
          out.unresolvedMotorHp += nested.unresolvedMotorHp;
          out.missing.push(...nested.missing);
        }
      }
      if (!hasDownstream && !isDemolished(elements, member) && !hasAssignedLoad(elements, member.id)) {
        out.unquantified++;
        out.missing.push(`${electricalName(elements, member)} has no circuits and no assigned load`);
      }
    } else {
      const load = electricalLoadOf(elements, link, m, "");
      if (load.demolished || load.from !== "none") continue;
      if (load.unresolvedMotorHp) out.unresolvedMotorHp += load.unresolvedMotorHp * mult;
      else {
        out.unquantified++;
        out.missing.push(`${electricalName(elements, member)} on ${serviceLinkName(elements, link)} has no VA, watts, MCA or connection type load`);
      }
    }
  }
  return out;
}

/** Single-row queries and panel inventory share evidence without exposing sizing. */
export function connectedLoadFacts(model: ModelState, link: ServiceLink, known?: LinkLoad) {
  const state = inspectLinkLoad(model.elements, link);
  const unknown = { connected_load_complete: false };
  if (state.missingMembers) return { ...unknown, connected_load: "not shown (partial area slice; read without level/zone filter for full load)" };
  if (state.unquantified) return { ...unknown, connected_load: unknownText(state), unquantified_loads: state.unquantified };
  const load = known ?? linkLoad(model, link.id);
  if (!load) return unknown;
  const va = Math.round(load.inventory.va);
  if (state.unresolvedMotorHp > 0) {
    const hp = Math.round(state.unresolvedMotorHp * 100) / 100;
    return { ...unknown, connected_load: `${va > 0 ? va + " VA + " : ""}${hp} hp motor load (pass nec_edition to electrical.loads for motor table VA)` };
  }
  if (load.incomplete) {
    const fed = load.feeds ? model.elements[load.feeds] : undefined;
    const where = fed?.kind === "part" ? `the circuits and feeders below ${electricalName(model.elements, fed)}` : `the devices on ${load.name}`;
    return { ...unknown, connected_load: `unknown (missing load data: check ${where} with electrical.load_inventory)` };
  }
  return { connected_load_complete: true, connected_load_va: va };
}

/**
 * What the electrical add-on says about a row of the agent's element read (a
 * pack read the tool server merges over the row, see `withDesignFacts` and
 * the summary's served-from list in @permitzip/bim-mcp). A circuit or feeder:
 * what it is, its panel and slots, its breaker and its connected load (the
 * panel view's engine, 100% of connected). A device that can go on a circuit:
 * the circuit it is on with its panel and slot, or "none yet".
 */
export const ELECTRICAL_ELEMENT_ROW_FACTS: PackReadDef = {
  id: "electrical.element_row_facts",
  label: "A circuit's panel, slots and load; the circuit a device is on",
  run(model: ModelState, input: unknown) {
    const elementId = elementIdOf(input);
    const el = elementId ? model.elements[elementId] : undefined;
    if (el?.kind === "service_link") {
      if (linkAdapterId(el) !== "electrical") return null;
      const design = linkDesign(el, "electrical") as ElectricalLinkDesign | undefined;
      return {
        facts: {
          role: el.role === "branch" ? "branch circuit" : el.role,
          ...sourceWords(model, el),
          ...(typeof design?.ratingA === "number" ? { breaker_a: design.ratingA } : {}),
          ...connectedLoadFacts(model, el),
        },
      };
    }
    if (el?.kind !== "part" || !isCircuitableLoad(model.elements, el)) return null;
    const on = electricalConnections(model.elements, el.id).find((c) => c.circuit)?.circuit;
    const link = on ? model.elements[on.linkId] : undefined;
    if (link?.kind !== "service_link") return { facts: { circuit: "none yet" } };
    const where = sourceWords(model, link);
    return { facts: { circuit: `${serviceLinkName(model.elements, link)}: ${where.source}${where.positions ? `, ${where.positions}` : ""}` } };
  },
};
