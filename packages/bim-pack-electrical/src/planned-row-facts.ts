import { connectionTypeOf, linkAdapterId, linkDesign, paramValue, partConnectionTypeName, resolveConnectors, serviceLinkName, typicalMultiplier, type ElectricalLinkDesign, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-kernel/packs";
import { hasAssignedLoad, linkLoad } from "./circuiting/link-load";
import { electricalLoadOf, isDemolished } from "./connections/loads";
import { electricalConnections, isCircuitableLoad } from "./connections/panel";
import { distributionOf, electricalName } from "./connections/systems";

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

/** Motor horsepower left unresolved under connected-load-only rules (no explicit VA/W/MCA/FLA and no NEC motor table). */
function unresolvedMotorHpOf(elements: ModelState["elements"], member: { readonly elementId: string; readonly connector: string }): number {
  const part = elements[member.elementId];
  if (part?.kind !== "part") return 0;
  const type = elements[part.typeId];
  if (type?.kind !== "part_type") return 0;
  const connectors = resolveConnectors(type.definition, part.values).filter((c) => c.domain === "electrical");
  const connector = connectors.find((c) => c.id === member.connector);
  const ctValue = partConnectionTypeName(elements, part);
  const ct = ctValue !== null && (connectors.length === 0 || connectors[0]?.id === member.connector) ? connectionTypeOf(elements, ctValue) : null;
  const hpFromParam = (name: string): number | null => {
    const v = paramValue(type.definition, part.values, name);
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  };
  return (ct?.motorHp && ct.motorHp > 0 ? ct.motorHp : null) ?? (connector?.motorHp && connector.motorHp > 0 ? connector.motorHp : null) ?? hpFromParam("motor_hp") ?? hpFromParam("hp") ?? 0;
}

interface LinkLoadCompleteness {
  missingMembers: boolean;
  unquantified: number;
  unresolvedMotorHp: number;
}

/**
 * Checks whether a circuit or feeder's connected load can be totalled cleanly
 * from this model slice: every served member (and downstream panel/circuit for
 * a feeder) must be present, and no active member may rely solely on motor HP
 * (which needs an NEC edition's full-load current table).
 */
function inspectLinkLoad(elements: ModelState["elements"], link: ServiceLink, visited = new Set<string>(), scale = 1): LinkLoadCompleteness {
  const out: LinkLoadCompleteness = { missingMembers: false, unquantified: 0, unresolvedMotorHp: 0 };
  if (visited.has(link.id)) return out;
  visited.add(link.id);
  // A scheduled breaker with no inventory does not establish a zero load.
  if (link.members.length === 0) out.unquantified++;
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
    if (link.role === "feeder") {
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
        }
      }
      if (!hasDownstream && !hasAssignedLoad(elements, member.id)) out.unquantified++;
    } else if (!isDemolished(elements, member) && electricalLoadOf(elements, link, m, "").from === "none") {
      const hp = unresolvedMotorHpOf(elements, m);
      out.unresolvedMotorHp += hp * mult;
      // Explicit zero is distinct from a parameter definition defaulting to zero.
      if (!hp && !["load_va", "va", "load", "load_w", "watts", "input_w"].some((key) => (member.values[key] ?? type.definition.typeValues[key]) === 0)) {
        out.unquantified++;
      }
    }
  }
  return out;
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
      const state = inspectLinkLoad(model.elements, el);
      const load = state.missingMembers ? null : linkLoad(model, el.id);
      const design = linkDesign(el, "electrical") as ElectricalLinkDesign | undefined;
      const hp = Math.round(state.unresolvedMotorHp * 100) / 100;
      const complete = !!load && !state.unquantified && !state.unresolvedMotorHp;
      const loadFacts: Record<string, string | number> = state.missingMembers
        ? { connected_load: "not shown (partial area slice; read without level/zone filter for full load)" }
        : state.unquantified
          ? { connected_load: "unknown (missing load data)", unquantified_loads: state.unquantified }
          : !load
            ? {}
            : state.unresolvedMotorHp > 0
              ? {
                  connected_load:
                    Math.round(load.inventory.va) > 0
                      ? `${Math.round(load.inventory.va)} VA + ${hp} hp motor load (pass nec_edition to electrical.loads for motor table VA)`
                      : `${hp} hp motor load (pass nec_edition to electrical.loads for motor table VA)`,
                }
              : { connected_load_va: Math.round(load.inventory.va) };
      return {
        facts: {
          role: el.role === "branch" ? "branch circuit" : el.role,
          ...sourceWords(model, el),
          ...(typeof design?.ratingA === "number" ? { breaker_a: design.ratingA } : {}),
          connected_load_complete: complete,
          ...loadFacts,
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
