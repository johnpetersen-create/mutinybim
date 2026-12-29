import { z } from "zod";
import { necCite, necNameOnly, noTablesForCode, parseConductorSize, resolveNecEdition, type NecEdition } from "@permitzip/bim-calc";
import { isKnownServiceRole, linkAdapterId, readRecordedCode, segmentLength3, serviceLinksByRun, type ModelState, type ServiceLink } from "@permitzip/bim-kernel";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-kernel/packs";
import { modelCodeOutsideNec } from "../connections/recorded-code";
import { linkConstruction } from "../catalog/feeder-types";
import { conduitProduct, conduitTradeSize } from "../conduit/products";
import { adjustmentFactor, installedConduitFill, type FillConductor } from "./nec";

type Elements = ModelState["elements"];

// A jurisdiction alone does not identify the adopted local amendments. Do not
// promote draft, superseded, ambiguous or non-NEC records to governing editions.
export function recordedNec(elements: Elements): NecEdition | null {
  const record = readRecordedCode(elements, "electrical");
  // The printable label omits local amendments. Built-in tables cover only
  // the base code, and both the label and structured inputs must agree.
  if (!record || record.code?.amendment) return null;
  const { label: name, edition, code } = record;
  const years = new Set<string>();
  for (const instrument of [name, code?.instrument]) {
    if (instrument === undefined) continue;
    const nec = necNameOnly(instrument);
    if (!nec) return null;
    if (nec.year) years.add(nec.year);
  }
  for (const text of [edition, code?.edition]) {
    if (text === undefined) continue;
    const label = text.trim();
    const year = /^(?:19|20)\d{2}$/.test(label) ? label : necNameOnly(label)?.year;
    if (!year) return null;
    years.add(year);
  }
  if (years.size !== 1) return null;
  const resolved = resolveNecEdition({ projectAdoption: { codeName: name, edition: code?.edition ?? edition ?? name, status: "confirmed" } });
  return resolved.ok ? resolved.edition : null;
}

/** One complete set per link. A segment assignment alone cannot tell us
 * which parallel set, shared neutral or shared ground occupies a raceway. */
function inventory(elements: Elements, link: ServiceLink): FillConductor[] | string {
  if (linkAdapterId(link) !== "electrical" || link.trade !== "electrical" || !isKnownServiceRole(link.role)) return "The assignment is not an electrical circuit or feeder.";
  const { conductors, feederType } = linkConstruction(elements, link);
  if (!conductors) return "The assigned link has no conductor inventory.";
  if (conductors.sets !== 1) return "Parallel sets need explicit allocation to individual raceways.";
  const positions = link.source.positions;
  if (!positions.length || positions.length > 3 || positions.some((p) => !Number.isSafeInteger(p) || p < 1) || new Set(positions).size !== positions.length) return "Breaker positions are missing or ambiguous.";
  if (typeof feederType?.insulation !== "string") return "No recorded conductor insulation for the assigned link.";
  if (positions.length !== feederType.poles) return "The breaker and feeder type disagree on pole count.";
  const insulation = feederType.insulation.trim().toUpperCase();
  if (insulation !== "THHN" && insulation !== "XHHW-2") return "Unsupported insulation or cable assembly.";
  const size = (value: unknown) => typeof value === "string" ? parseConductorSize(value) : null;
  const phase = size(conductors.phaseSize);
  const neutral = size(conductors.neutralSize);
  const ground = size(conductors.groundSize);
  if (!phase || !neutral || !ground) return "Confirm the phase, neutral and ground inventory and sizes.";
  return [
    { role: "phase", size: phase, insulation, count: positions.length },
    { role: "neutral", size: neutral, insulation, count: 1 },
    { role: "EGC", size: ground, insulation, count: 1 },
  ];
}

/** Conditional Table 310.15(C)(1) screen for the same complete sets used for
 * fill. Count each phase and each 1P return. EGCs occupy space only. For a
 * multipole circuit, pole count alone cannot resolve 310.15(E) neutral duty. */
function carryingScreen(nec: NecEdition, links: readonly ServiceLink[]) {
  let count = 0;
  const unresolvedNeutralLinkIds: string[] = [];
  for (const link of links) {
    const poles = link.source.positions.length;
    count += poles;
    if (poles === 1) count++;
    else unresolvedNeutralLinkIds.push(link.id);
  }
  const basis = {
    cite: necCite(nec, "ccc_adjustment"),
    assumptions: "All assigned sets simultaneous. Count phases and single-pole returns. Exclude equipment grounds. No exceptions applied.",
    review: "Check route continuity, exceptions, ambient correction and terminal limits separately. Final ampacity unverified.",
  };
  const at = (currentCarrying: number) => ({ currentCarrying, factor: adjustmentFactor(nec, currentCarrying) });
  if (unresolvedNeutralLinkIds.length) {
    return {
      ...basis, status: "neutral_review" as const, currentCarrying: null, factor: null,
      reason: "Confirm supply configuration, unbalanced current and nonlinear loads under 310.15(E).",
      unresolvedNeutralLinkIds, minimumCount: at(count), maximumCount: at(count + unresolvedNeutralLinkIds.length),
    };
  }
  return { ...basis, status: "screen" as const, ...at(count) };
}

/**
 * One reader per complete model snapshot or lint pass. Index assignments once
 * and visit each segment's own links. No topology or route inference.
 * NEC Chapter 9 Tables 1, 4 and 5. Check built-in data against the adopted edition.
 */
export function conduitFillReader(model: Pick<ModelState, "elements">) {
  const { elements } = model;
  const assignments = serviceLinksByRun(elements);
  const nec = recordedNec(elements);
  const outsideNec = modelCodeOutsideNec(model);
  return (segmentId: string) => {
    const segment = elements[segmentId];
    const links = segment?.kind === "run_segment" ? assignments.get(segment.id) ?? [] : [];
    const subject = { segmentId, linkIds: links.map((l) => l.id), edition: nec?.edition ?? null };
    const unknown = (reason: string) => ({
      ...subject, status: "unverified" as const, reason, adjustment: { status: "unverified" as const, reason },
    });
    if (segment?.kind !== "run_segment" || segment.domain !== "conduit" || segment.size.shape !== "conduit") return unknown("Select a modeled conduit segment.");
    const { conduitType, tradeSizeMm } = segment.size;
    if (conduitProduct(conduitType)?.isCable) return unknown("Cable assemblies require their own dimensions and rules.");
    if (conduitType === "pvc") return unknown("The modeled PVC segment has no recorded schedule (40 or 80).");
    if (conduitType !== "emt" && conduitType !== "fmc") return unknown(`No installed Table 4 data for ${conduitType.toUpperCase()}.`);
    const trade = conduitTradeSize(tradeSizeMm);
    if (!trade) return unknown("Unlisted trade size.");
    if (!links.length) return unknown("No circuits or feeders assigned to this segment.");
    if (outsideNec) return unknown(noTablesForCode(outsideNec));
    if (!nec) return unknown("Confirm one supported NEC edition in the Code Study. Check local amendments separately.");
    const lengthMm = segmentLength3(segment);
    if (!Number.isFinite(lengthMm) || lengthMm <= 0) return unknown("Confirm the modeled segment length.");
    // Unit conversion and subtracting model coordinates can put exactly 609.6 mm just over the limit.
    if (lengthMm <= 24 * 25.4 + 1e-6) {
      return unknown("For segments up to 24 inches, check possible nipple exceptions separately.");
    }
    const conductors: FillConductor[] = [];
    for (const link of links) {
      const wires = inventory(elements, link);
      if (typeof wires === "string") return unknown(`${link.id}: ${wires}`);
      conductors.push(...wires);
    }
    const result = installedConduitFill(nec, conduitType, trade.metric, conductors);
    if (result.status === "unverified") return { ...unknown(result.reason), conduitType };
    return { ...subject, conduitType, ...result, adjustment: carryingScreen(nec, links) };
  };
}

const fillInput = z.object({ segmentId: z.string().trim().min(1).max(200) }).strict();

/** A slice without all service links could mistake a shared conduit for an empty one. */
export function conduitFillReadIssue(scope?: PackReadScope): string | null {
  const missing = ["run_segment", "service_link", "service_catalog", "determination"].filter((kind) => !scope?.holdsAll(kind));
  return missing.length ? `Conduit fill needs complete reads of ${missing.join(", ")}. Include them in reads.kinds or use reads.all.` : null;
}

export const MODELED_CONDUIT_FILL_READ: PackReadDef = {
  id: "electrical.conduit_fill",
  label: "Check modeled conduit fill and current-carrying conductor adjustment by segmentId (NEC Chapter 9 and 310.15)",
  run(model, input, scope) {
    const parsed = fillInput.safeParse(input);
    if (!parsed.success) return { refused: "Provide one conduit segmentId." };
    const issue = conduitFillReadIssue(scope);
    if (issue) return { refused: issue };
    return conduitFillReader(model)(parsed.data.segmentId);
  },
};
