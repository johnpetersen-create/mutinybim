// SPDX-License-Identifier: Apache-2.0
import { NEC_EDITIONS, isNecEdition, necEdition, parseConductorSize, resolveNecEdition, sizeIndex, sizeLabel, type NecEdition } from "@permitzip/bim-calc";
import { elementsOfKind, linkAdapterId, type ConductorSet, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { necRulesFor, necRuleSets } from "../calc/aggregation-rules";
import { distributionOf } from "../connections/systems";
import { sizeCircuitInput } from "../calc/size-circuit";
import { equipmentGround } from "../calc/nec";
import { electricalLinkDesign } from "../catalog/feeder-types";
import { readModelElectricalCodeRecord } from "../connections/recorded-code";

// A panel may have a schedule edition even before the project's Code Study.
// Never choose between conflicting editions or displace a recorded code.
function wireEdition(model: ModelState, panelId: string): NecEdition | null {
  const { adoption, jurisdiction } = readModelElectricalCodeRecord(model);
  if (adoption || jurisdiction) {
    const result = resolveNecEdition({ ...(adoption ? { projectAdoption: adoption } : {}), ...(jurisdiction ? { jurisdiction } : {}) });
    if (result.ok) return result.edition;
    if (adoption) return null;
  }
  let edition: NecEdition | null = null;
  for (const view of elementsOfKind(model.elements, "view")) {
    const form = view.props?.formSchedule;
    if (form?.kind !== "panel" || form.elementId !== panelId) continue;
    // Resolve only registered rule sets, including occupancy and optional profiles.
    const rules = necRuleSets().find(row => row.id === form.rules);
    if (!rules) continue;
    const year = NEC_EDITIONS.find(y => rules.id === "nec-" + y || rules.id.startsWith("nec-" + y + "-"));
    if (!year) continue;
    if (edition && edition.edition !== year) return null;
    edition = necEdition(year);
  }
  return edition;
}

// Adapter design records are open, including values loaded from older files.
function wireSize(raw: unknown) {
  return typeof raw === "string" ? parseConductorSize(raw) : null;
}

/** Single-set branch override for voltage drop. Start at the breaker's minimum,
 * never the last override. Preserve a deliberately larger equipment ground.
 * An omitted edition allows inference. Null means the host found an unsupported code. */
export function branchWireForVoltageDrop(model: ModelState, link: ServiceLink, phaseSize: string, material: ConductorSet["material"], ratingA: number | null, edition?: NecEdition | null) {
  if (link.role !== "branch" || linkAdapterId(link) !== "electrical") return { refused: "Choose an electrical branch circuit." };
  const source = model.elements[link.source.elementId];
  const output = source?.kind === "part" ? distributionOf(model.elements, source)?.system : null;
  if (!output) return { refused: "Include the source equipment and its type with a readable output voltage." };
  if (!sizeCircuitInput.shape.voltage_v.safeParse(output.lineToLine).success) return { refused: "Check this branch separately. Circuit sizing only covers systems up to 1000 V." };
  const design = electricalLinkDesign(link);
  const old = design?.conductors;
  if (old?.groundRole === "ssbj") return { refused: "A supply-side bonding jumper cannot be sized as an equipment grounding conductor." };
  if (design?.feederType || (old && old.sets !== 1)) return { refused: "Check the ground separately for a wire type or parallel sets." };
  if (!ratingA || !sizeCircuitInput.shape.ocpd_a.safeParse(ratingA).success) return { refused: "Enter the breaker rating in whole amps from 1 to 6000 to size the equipment ground." };
  if ((material !== "cu" && material !== "al") || (old && old.material !== "cu" && old.material !== "al")) {
    return { refused: "Check the conductor material before changing wire." };
  }
  const nec = edition === undefined ? wireEdition(model, link.source.elementId) : edition;
  if (!isNecEdition(nec)) return { refused: "Choose an NEC edition to size the equipment ground." };
  const base = necRulesFor(nec).conductorsFor?.(ratingA, material);
  const minimum = base && parseConductorSize(base.phaseSize);
  const phase = wireSize(phaseSize);
  if (!base?.groundSize || !minimum || !phase) return { refused: "Check the breaker and wire size against the NEC tables." };
  if (sizeIndex(phase) < sizeIndex(minimum)) return { refused: "The selected wire is smaller than the breaker minimum of " + sizeLabel(minimum) + "." };
  const ground = equipmentGround(nec, ratingA, material === "cu" ? "copper" : "aluminum", minimum, phase);
  if (!ground) return { refused: "No equipment ground was found for this breaker." };
  const before = wireSize(old?.phaseSize);
  const neutral = wireSize(old?.neutralSize);
  if ((old && !before) || (old?.neutralSize !== undefined && !neutral)) return { refused: "Check the existing phase and neutral sizes before changing wire." };
  const prior = wireSize(old?.groundSize);
  if (old?.groundSize !== undefined && !prior) return { refused: "Check the existing equipment ground size before changing wire." };
  const groundSize = prior && sizeIndex(prior) > sizeIndex(ground.size) ? prior : ground.size;
  // The manual set replaces the breaker default, including the return conductor.
  // Carry the panel's one-pole neutral into takeoff and fill. Keep an independent size.
  const lineToNeutral = link.members.length > 0 && link.source.positions.length === 1 && output.lineToNeutral !== null;
  const neutralSize = neutral ? (neutral === before ? phase : old?.neutralSize) : (lineToNeutral ? phase : undefined);
  const conductors = { sets: 1, material, phaseSize: phase, ...(neutralSize ? { neutralSize } : {}), groundSize, ...(old?.groundRole && { groundRole: old.groundRole }) } satisfies ConductorSet;
  return { conductors, edition: nec.edition, minimum, tableGround: ground.tableSize };
}
