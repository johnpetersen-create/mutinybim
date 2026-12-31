// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { necEdition, parseConductorSize, sizeIndex } from "@permitzip/bim-calc";
import { determinationSlot, elementsOfKind, isDeterminationRecord, linkAdapterId, recordSlots, serviceLinkName, type BimElement, type Command, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import { meetsVoltageDropTarget } from "../calc/nec";
import { electricalLinkDesign } from "../catalog/feeder-types";
import { distributionOf } from "../connections/systems";
import type { MinimumConductors } from "../connections/rules";
import { linkLoad } from "./link-load";

type Elements = ModelState["elements"];
type Rating = 15 | 20 | 30;
const key = "electrical.branch_wire.v1";
const sizes = ["14", "12", "10", "8", "6"];
export interface BranchWireSettings {
  readonly copper: Readonly<Record<Rating, string>>;
  readonly dropPct: number;
}

export const DEFAULT_BRANCH_WIRE_SETTINGS: BranchWireSettings = {
  copper: { 15: "14", 20: "12", 30: "10" },
  dropPct: 3,
};

export function branchCopperChoices(rating: Rating): readonly string[] {
  return sizes.slice(sizes.indexOf(DEFAULT_BRANCH_WIRE_SETTINGS.copper[rating]));
}
const gauge = (rating: Rating) => z.string().refine(value => branchCopperChoices(rating).includes(value), "Choose a supported copper size at or above the breaker minimum.");
export const branchWireSettingsSchema = z.object({
  copper: z.object({ 15: gauge(15), 20: gauge(20), 30: gauge(30) }).strict(),
  dropPct: z.number().positive().max(10),
}).strict();

function current(elements: Elements) {
  for (const el of elementsOfKind(elements, "determination" as BimElement["kind"])) {
    if (!isDeterminationRecord(el)) continue;
    const d = el.determination;
    if (d.status === "recorded" && d.key === key && d.subject.kind === "model") return el;
  }
  return null;
}

const cache = new WeakMap<Elements, { readonly settings: BranchWireSettings; readonly readId: string }>();
function wireDecision(elements: Elements) {
  const cached = cache.get(elements);
  if (cached) return cached;
  const decision = current(elements);
  const raw = decision?.determination.value;
  let settings = DEFAULT_BRANCH_WIRE_SETTINGS;
  if (typeof raw === "string") {
    try {
      settings = branchWireSettingsSchema.parse(JSON.parse(raw));
    } catch {
      // A malformed imported decision cannot lower the minimum or break a sheet.
    }
  }
  const result = { settings, readId: decision?.id ?? determinationSlot("model", key) };
  if (recordSlots(elements)) cache.set(elements, result);
  return result;
}

export function readBranchWireSettings(elements: Elements): BranchWireSettings {
  return wireDecision(elements).settings;
}

/** Name the record a calculated quantity depends on, even before the first decision. */
export function branchWireReadId(elements: Elements, rating: number | undefined): string | undefined {
  return supported(rating) ? wireDecision(elements).readId : undefined;
}

export function branchWireSettingsCommand(elements: Elements, settings: BranchWireSettings, meta: {
  readonly id: string; readonly decidedBy: string; readonly decidedAt: string; readonly reasoning: string;
}): Command {
  const { id, ...decision } = meta;
  const body = { ...decision, value: JSON.stringify(branchWireSettingsSchema.parse(settings)), inputs: [], confidence: "high" as const };
  const prior = current(elements);
  return prior
    ? { type: "supersede_determination", determinationId: prior.id, newDeterminationId: id, ...body }
    : { type: "record_determination", determinationId: id, subject: { kind: "model" }, key, ...body };
}

function supported(rating: number | undefined): rating is Rating {
  return rating === 15 || rating === 20 || rating === 30;
}

function larger(original: string, preferred: string): string {
  const a = parseConductorSize(original);
  const b = parseConductorSize(preferred);
  return a && b && sizeIndex(b) > sizeIndex(a) ? preferred : original;
}

/** Apply after resolving the code, never in the code tables or to an explicit wire set. */
export function projectBranchMinimum(elements: Elements, link: ServiceLink, rating: number, minimum: MinimumConductors | null | undefined) {
  if (!minimum || link.role !== "branch" || !link.members.length || !supported(rating)) return minimum;
  const preferred = readBranchWireSettings(elements).copper[rating];
  const phaseSize = larger(minimum.phaseSize, preferred);
  if (phaseSize === minimum.phaseSize) return minimum;
  // In this copper range the standard minimum phase and EGC start at the same area.
  return { ...minimum, phaseSize, groundSize: larger(minimum.groundSize ?? phaseSize, phaseSize) };
}

/** Keep the printed estimate on the same side of the target as the calculation. */
export function branchVoltageDropText(pct: number, target: number): string {
  const meets = meetsVoltageDropTarget(pct, target);
  for (const decimals of [2, 4, 6]) {
    const text = pct.toFixed(decimals);
    if ((pct === 0 || Number(text) > 0) && meetsVoltageDropTarget(Number(text), target) === meets) return text + "%";
  }
  return pct + "%";
}

interface WireReview {
  readonly linkId: string;
  readonly name: string;
  readonly ratingA: number;
  readonly baseline: string;
  readonly actual: string;
  readonly dropPct: number | null;
  readonly issues: readonly string[];
}

/** Far-end connected-load screen. Never infer a route or size from breaker current. */
export function reviewBranchWires(model: ModelState): readonly WireReview[] {
  const rows: WireReview[] = [];
  for (const link of elementsOfKind(model.elements, "service_link")) {
    const row = reviewBranchWire(model, link);
    if (row) rows.push(row);
  }
  return rows;
}

export function reviewBranchWire(model: ModelState, link: ServiceLink): WireReview | null {
  const { elements } = model;
  if (link.role !== "branch" || !link.members.length || linkAdapterId(link) !== "electrical") return null;
  const design = electricalLinkDesign(link);
  const ratingA = design?.ratingA;
  const set = design?.conductors;
  if (!supported(ratingA) || (set && (set.material !== "cu" || set.sets !== 1))) return null;
  const settings = readBranchWireSettings(elements);
  const baseline = settings.copper[ratingA];
  const stated = set?.phaseSize ?? baseline;
  const size = parseConductorSize(stated);
  const actual = size ?? stated;
  const issues: string[] = [];
  if (!size) issues.push("Check unrecognized conductor size.");
  else if (actual !== baseline) issues.push(larger(actual, baseline) !== actual
    ? "Below project minimum. Check breaker protection and ampacity."
    : "Larger than project default. Confirm voltage drop, derating or equipment requirement.");
  if (set?.groundRole === "ssbj") {
    issues.push("A supply-side bonding jumper is recorded. Verify the equipment grounding path separately.");
  } else if (set && (!set.groundSize || larger(set.groundSize, actual) !== set.groundSize)) {
    issues.push("Verify equipment grounding path and proportional sizing.");
  }
  const source = elements[link.source.elementId];
  const system = source?.kind === "part" ? distributionOf(elements, source)?.system : null;
  const poles = link.source.positions.length;
  const volts = poles === 1 ? system?.lineToNeutral : poles === 2 || poles === 3 ? system?.lineToLine : null;
  const length = design?.lengthFt;
  let dropPct: number | null = null;
  if (!length || length <= 0) issues.push("Enter one-way run length to check voltage drop.");
  else {
    const load = linkLoad(model, link.id);
    if (size && volts && load && !load.incomplete && load.inventory.va > 0) {
      const area = necEdition("2020").tables.CIRCULAR_MILS[size];
      dropPct = 100 * (poles === 3 ? 1 : 2) * 12.9 * length * load.inventory.va / (area * volts * volts);
      if (!meetsVoltageDropTarget(dropPct, settings.dropPct)) issues.push("Estimated voltage drop exceeds project target. Verify actual routing and load distribution.");
    } else issues.push("Check load, voltage and wire size before estimating voltage drop.");
  }
  return { linkId: link.id, name: serviceLinkName(elements, link), ratingA, baseline, actual, dropPct, issues };
}
