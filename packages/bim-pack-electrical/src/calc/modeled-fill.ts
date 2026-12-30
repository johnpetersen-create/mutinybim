import { z } from "zod";
import { necCite, necNameOnly, noTablesForCode, parseConductorSize, resolveNecEdition, type NecEdition } from "@permitzip/bim-calc";
import {
  fittingBody, isKnownServiceRole, isLiveElement, linkAdapterId, readRecordedCode, samePoint, sameSize,
  segmentLength3, serviceLinksByRun, straightPiece, type ModelState, type RunPoint, type RunSegment, type ServiceLink,
} from "@permitzip/bim-kernel";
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
  const { conductors, conductorsFrom, feederType } = linkConstruction(elements, link);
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
  // Only the catalog set can declare absence. An override replaces the entire
  // set, and old or imported snapshots may not have passed the current writer.
  const declared = conductorsFrom === "feeder_type" ? feederType.conductors.neutralCount : undefined;
  if (declared !== undefined && (declared !== 0 || positions.length === 1 || conductors.neutralSize !== undefined)) {
    return "Check the zero-neutral declaration against the pole count and neutral size.";
  }
  if (!phase || !ground) return "Confirm the phase and ground inventory and sizes.";
  if (!neutral && declared !== 0) return "Confirm the neutral size or specify zero neutrals on a two- or three-pole feeder type without a conductor override.";
  const wires: FillConductor[] = [{ role: "phase", size: phase, insulation, count: positions.length }];
  if (neutral) wires.push({ role: "neutral", size: neutral, insulation, count: 1 });
  wires.push({ role: "EGC", size: ground, insulation, count: 1 });
  return wires;
}

/** Conditional Table 310.15(C)(1) screen for the same complete sets used for
 * fill. Count each phase and each 1P return. EGCs occupy space only. For a
 * multipole circuit, pole count alone cannot resolve 310.15(E) neutral duty. */
function carryingScreen(nec: NecEdition, count: number, unresolvedNeutralLinkIds: readonly string[]) {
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

// NEC Chapter 9 Table 1, Note 4. Allow for coordinate round-off at 24 in.
const SHORT_MM = 24 * 25.4 + 1e-6;

/** Follow a reciprocal two-port EMT bend. A part or open end stops the proof. */
function adjacentLeg(elements: Elements, leg: RunSegment, side: "start" | "end", tangent: RunPoint): RunSegment | "end" | "unknown" {
  const ref = leg.links[side];
  if (!ref) return "end";
  const joint = elements[ref.elementId];
  if (!isLiveElement(joint)) return "unknown";
  if (joint.kind === "part") {
    const back = joint.links?.[ref.port];
    return back?.elementId === leg.id && back.port === side ? "end" : "unknown";
  }
  if (joint.kind !== "run_fitting" || joint.domain !== "conduit" || joint.fittingType !== "elbow" ||
      joint.family !== "conduit.bend" || joint.host || joint.ports.length !== 2 ||
      joint.systemId !== leg.systemId || joint.levelId !== leg.levelId) return "unknown";
  const incoming = joint.ports.find(p => p.id === ref.port);
  const outgoing = joint.ports.find(p => p.id !== ref.port);
  if (incoming?.link?.elementId !== leg.id || incoming.link.port !== side || !sameSize(leg.size, incoming.size) ||
      !outgoing?.link || (outgoing.link.port !== "start" && outgoing.link.port !== "end")) return "unknown";
  const next = elements[outgoing.link.elementId];
  if (next?.kind !== "run_segment" || next === leg) return "unknown";
  const back = next.links[outgoing.link.port];
  if (back?.elementId !== joint.id || back.port !== outgoing.id) return "unknown";
  const body = fittingBody(elements, joint);
  const face = body.faces[ref.port];
  if (!face || !(body.radiusMm && body.radiusMm > 0) || !samePoint(tangent, face.center, 0.01)) return "unknown";
  return next;
}

/** Credit straight pieces only, with both bend cutbacks removed. Each leg
 * must already carry the same assignments. Never infer missing conductors. */
function continuousEmt(elements: Elements, assignments: ReturnType<typeof serviceLinksByRun>) {
  const verified = new Map<string, boolean>();
  return (first: RunSegment, links: readonly ServiceLink[]) => {
    const cached = verified.get(first.id);
    if (cached !== undefined) return cached;
    const pending = new Set([first]);
    function check() {
      let straightMm = 0;
      let ends = 0;
      for (const leg of pending) {
        if (verified.get(leg.id) === false) return false;
        const assigned = assignments.get(leg.id);
        // serviceLinksByRun emits each link once per segment, in model order.
        if (!assigned || assigned.length !== links.length || assigned.some((link, i) => link !== links[i])) return false;
        if (!isLiveElement(leg) || leg.flex || leg.branches.length || leg.domain !== "conduit" ||
            leg.levelId !== first.levelId || leg.systemId !== first.systemId || !sameSize(first.size, leg.size)) return false;
        const line = straightPiece(elements, leg);
        if (!(line.lengthMm > 0) || !Number.isFinite(line.lengthMm)) return false;
        straightMm += line.lengthMm;
        for (const side of ["start", "end"] as const) {
          const next = adjacentLeg(elements, leg, side, line[side]);
          if (next === "unknown") return false;
          if (next === "end") ends++;
          else pending.add(next);
        }
      }
      return ends === 2 && straightMm > SHORT_MM;
    }
    const ok = check();
    for (const leg of pending) verified.set(leg.id, ok);
    return ok;
  };
}

/**
 * One reader per complete model snapshot or lint pass. Index assignments once
 * and visit each segment's own links. Trace only explicit bends for short legs.
 * NEC Chapter 9 Tables 1, 4 and 5. Check built-in data against the adopted edition.
 */
export function conduitFillReader(model: Pick<ModelState, "elements">) {
  const { elements } = model;
  const assignments = serviceLinksByRun(elements);
  const partOfLongRun = continuousEmt(elements, assignments);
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
    // A rigid leg runs to the tangent face, not the modeled bend center.
    // Apply the same cutbacks before deciding it proves the length by itself.
    const lengthMm = conduitType !== "emt" || segment.flex || (!segment.links.start && !segment.links.end)
      ? segmentLength3(segment)
      : straightPiece(elements, segment).lengthMm;
    if (!Number.isFinite(lengthMm) || lengthMm <= 0) return unknown("Confirm the modeled segment length.");
    if (lengthMm <= SHORT_MM && conduitType !== "emt") {
      return unknown("For segments up to 24 inches, check possible nipple exceptions separately.");
    }
    if (lengthMm <= SHORT_MM && !partOfLongRun(segment, links)) {
      return unknown("Cannot confirm more than 24 inches of continuous EMT. Check the bends, assignments and possible nipple exceptions.");
    }
    const conductors: FillConductor[] = [];
    let carrying = 0;
    const phaseOnlyLinkIds: string[] = [];
    const unresolvedNeutralLinkIds: string[] = [];
    for (const link of links) {
      const wires = inventory(elements, link);
      if (typeof wires === "string") return unknown(`${link.id}: ${wires}`);
      conductors.push(...wires);
      const poles = link.source.positions.length;
      carrying += poles;
      if (!wires.some(w => w.role === "neutral")) phaseOnlyLinkIds.push(link.id);
      else if (poles === 1) carrying++;
      else unresolvedNeutralLinkIds.push(link.id);
    }
    const result = installedConduitFill(nec, conduitType, trade.metric, conductors);
    if (result.status === "unverified") return { ...unknown(result.reason), conduitType };
    return { ...subject, conduitType, ...result, phaseOnlyLinkIds, adjustment: carryingScreen(nec, carrying, unresolvedNeutralLinkIds) };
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
