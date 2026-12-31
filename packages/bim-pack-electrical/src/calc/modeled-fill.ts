import { z } from "zod";
import { INSULATION_TEMP_C, necCite, necNameOnly, noTablesForCode, parseConductorSize, resolveNecEdition, type NecEdition } from "@permitzip/bim-calc";
import {
  fittingBody, isKnownServiceRole, isLiveElement, linkAdapterId, linkDesign, readRecordedCode, samePoint, sameSize,
  segmentLength3, serviceLinksByRun, straightPiece, type ModelState, type RunPoint, type RunSegment, type ServiceLink,
} from "@permitzip/bim-kernel";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-kernel/packs";
import { modelCodeOutsideNec } from "../connections/recorded-code";
import { electricalLinkDesign, linkConstruction } from "../catalog/feeder-types";
import { PVC_SCHEDULE } from "../conduit/installation";
import { conduitProduct, conduitTradeSize } from "../conduit/products";
import { adjustmentFactor, conductorAmpacity, installedConduitFill, protection, type FillConductor } from "./nec";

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
  wires.push({ role: conductors.groundRole === "ssbj" ? "SSBJ" : "EGC", size: ground, insulation, count: 1 });
  return wires;
}

/** Conditional Table 310.15(C)(1) screen for the same complete sets used for
 * fill. Count each phase and each 1P return. EGCs occupy space only. For a
 * multipole circuit, pole count alone cannot resolve 310.15(E) neutral duty. */
function carryingScreen(nec: NecEdition, count: number, unresolvedNeutralLinkIds: readonly string[], extras: readonly Extra[]) {
  count += extras.reduce((sum, row) => sum + row.currentCarrying, 0);
  const basis = {
    cite: necCite(nec, "ccc_adjustment"),
    assumptions: "All assigned sets simultaneous. Count phases and single-pole returns. Exclude equipment grounds. No exceptions applied." +
      (extras.length ? " Include declared simultaneous counts for extra conductors." : ""),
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

const thermalInput = z.strictObject({
  ambientC: z.number().min(-40).max(85),
  terminalC: z.union([z.literal(60), z.literal(75)]),
});
type Thermal = z.infer<typeof thermalInput>;
type AssignedSet = { link: ServiceLink; wires: FillConductor[] };

/** Compare the installed current paths to the link trip. A catalog rating
 * cannot stand in for an absent protective device. Travelers and switched
 * hots use the phase construction and already contribute to the count. */
function installedAmpacity(elements: Elements, nec: NecEdition, thermal: Thermal, currentCarrying: number, sets: AssignedSet[]) {
  const links = sets.map(({ link, wires }) => {
    const linkId = link.id;
    const breakerA = electricalLinkDesign(link)?.ratingA;
    const metal = linkConstruction(elements, link).conductors?.material;
    if (!breakerA || breakerA <= 0 || (metal !== "cu" && metal !== "al")) {
      return { linkId, status: "unverified" as const, reason: "Confirm the link trip rating and conductor material." };
    }
    const material = metal === "cu" ? "copper" as const : "aluminum" as const;
    const paths = [];
    for (const { role, size, insulation } of wires) {
      if (role !== "phase" && role !== "neutral") continue;
      const a = conductorAmpacity(nec, {
        size, material, insulationTempC: INSULATION_TEMP_C[insulation], terminalTempC: thermal.terminalC,
        ambientC: thermal.ambientC, currentCarrying,
      });
      if (a.allowable === null) return { linkId, status: "unverified" as const, reason: "No applicable ampacity or correction table entry." };
      // Conservative comparison only. No next-size-up allowance.
      const device = protection(nec, size, material, a.allowable, breakerA, true);
      paths.push({
        role, size, insulation, baseA: a.base, ambientFactor: a.ambientFactor, adjustmentFactor: a.adjustmentFactor,
        correctedA: a.corrected, terminalLimitA: a.terminalLimit, allowableA: a.allowable,
        deficitA: Math.max(0, breakerA - a.allowable), protected: device.ok, reason: device.reason,
        citations: [...a.cite, ...device.cite].map(c => c.text),
      });
    }
    return { linkId, breakerA, material, paths, status: paths.every(p => p.protected) ? "meets_trip" as const : "review_trip" as const };
  });
  return {
    ...thermal, currentCarrying, links,
    scope: "Segment only. Shared ambient and lowest terminal ratings. Check actual loads, other spans, special equipment, exceptions and adopted tables separately.",
  };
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
  // A valid short chain can support an ordinary comparison. An unresolved
  // connection, assignment or cutback cannot establish even that basis.
  type LengthProof = "long" | "short" | false;
  const verified = new Map<string, LengthProof>();
  return (first: RunSegment, links: readonly ServiceLink[]) => {
    const cached = verified.get(first.id);
    if (cached !== undefined) return cached;
    const pending = new Set([first]);
    function check(): LengthProof {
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
      if (ends !== 2) return false;
      return straightMm > SHORT_MM ? "long" : "short";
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
  const extrasByLink = new Map<ServiceLink, ReturnType<typeof extraInventory>>();
  const lengthProof = continuousEmt(elements, assignments);
  const nec = recordedNec(elements);
  const outsideNec = modelCodeOutsideNec(model);
  return (segmentId: string, thermal?: Thermal) => {
    const segment = elements[segmentId];
    const links = segment?.kind === "run_segment" ? assignments.get(segment.id) ?? [] : [];
    const subject = { segmentId, linkIds: links.map((l) => l.id), edition: nec?.edition ?? null };
    const unknown = (reason: string) => ({
      ...subject, status: "unverified" as const, reason, adjustment: { status: "unverified" as const, reason },
    });
    if (segment?.kind !== "run_segment" || segment.domain !== "conduit" || segment.size.shape !== "conduit") return unknown("Select a modeled conduit segment.");
    const { conduitType: material, tradeSizeMm } = segment.size;
    // Use the installed segment, never the feeder's proposed schedule, for internal area.
    const schedule = segment.values?.[PVC_SCHEDULE];
    if (material !== "pvc" && schedule !== undefined) return unknown("Clear the PVC schedule on this non-PVC segment.");
    const conduitType = material !== "pvc" ? material : schedule === "40" ? "pvc40" : schedule === "80" ? "pvc80" : "pvc";
    if (conduitProduct(conduitType)?.isCable) return unknown("Cable assemblies require their own dimensions and rules.");
    if (conduitType === "pvc") return unknown("The modeled PVC segment has no recorded schedule (40 or 80).");
    if (conduitType !== "emt" && conduitType !== "fmc" && conduitType !== "pvc40" && conduitType !== "pvc80") return unknown(`No installed Table 4 data for ${conduitType.toUpperCase()}.`);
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
    const proof = lengthMm <= SHORT_MM ? lengthProof(segment, links) : "long";
    if (!proof) {
      return unknown("Cannot confirm more than 24 inches of continuous EMT. Check the bends, assignments and possible nipple exceptions.");
    }
    const sets: AssignedSet[] = [];
    const conductors: FillConductor[] = [];
    const extraConductors: (Extra & { linkId: string })[] = [];
    let carrying = 0;
    const phaseOnlyLinkIds: string[] = [];
    const unresolvedNeutralLinkIds: string[] = [];
    for (const link of links) {
      const wires = inventory(elements, link);
      if (typeof wires === "string") return unknown(`${link.id}: ${wires}`);
      if (thermal) sets.push({ link, wires });
      conductors.push(...wires);
      const poles = link.source.positions.length;
      carrying += poles;
      if (!wires.some(w => w.role === "neutral")) phaseOnlyLinkIds.push(link.id);
      else if (poles === 1) carrying++;
      else unresolvedNeutralLinkIds.push(link.id);
      if (hasExtraConductors(link)) {
        if (!extrasByLink.has(link)) extrasByLink.set(link, extraInventory(elements, link));
        const additions = extrasByLink.get(link);
        if (typeof additions === "string") return unknown(`${link.id}: ${additions}`);
        if (!additions) continue;
        for (const extra of additions.bySegment.get(segmentId) ?? []) {
          conductors.push({ ...additions.phase, role: extra.role, count: extra.count });
          extraConductors.push({ linkId: link.id, ...extra });
        }
      }
    }
    // NEC Ch. 9 Table 1 Note 4 and 310.15(C)(1) exceptions require separate
    // review. A short length alone establishes neither eligibility nor a violation.
    if (proof === "short") {
      const ordinary = installedConduitFill(nec, "emt", trade.metric, conductors);
      if (ordinary.status === "unverified") return unknown(ordinary.reason);
      const { status, ...fill } = ordinary;
      const reason = `Ordinary fill uses ${fill.areaIn2.toFixed(4)} in² against ${fill.allowedIn2.toFixed(4)} in². ` +
        "Straight EMT totals at most 24 inches. Check full length and nipple eligibility. No exception applied.";
      return {
        ...unknown(reason),
        ordinaryScreen: {
          ...fill, inventory: conductors, phaseOnlyLinkIds, extraConductors, exceptionApplied: false,
          comparison: status === "within_limit" ? "within_ordinary_limit" : "above_ordinary_limit",
          adjustment: carryingScreen(nec, carrying, unresolvedNeutralLinkIds, extraConductors),
        },
      } as const;
    }
    const result = installedConduitFill(nec, conduitType, trade.metric, conductors);
    if (result.status === "unverified") return { ...unknown(result.reason), conduitType } as const;
    const adjustment = carryingScreen(nec, carrying, unresolvedNeutralLinkIds, extraConductors);
    return {
      ...subject, conduitType, ...result, phaseOnlyLinkIds, extraConductors, adjustment,
      ...(thermal && adjustment.status === "screen"
        ? { ampacity: installedAmpacity(elements, nec, thermal, adjustment.currentCarrying, sets) } : {}),
    } as const;
  };
}

const id = z.string().min(1).max(200).refine(value => value.trim() === value);
const row = z.object({
  segmentId: id,
  role: z.enum(["traveler", "switched_hot", "spare"]),
  count: z.number().int().positive().max(1000),
  currentCarrying: z.number().int().nonnegative(),
}).strict().refine(r => {
  if (r.role === "spare") return r.currentCarrying === 0;
  if (r.role === "switched_hot") return r.currentCarrying === r.count;
  return r.currentCarrying > 0 && r.currentCarrying <= r.count;
});
const additions = z.object({ version: z.literal(1), rows: z.array(row).min(1).max(10000) }).strict();
type Extra = z.infer<typeof row>;

function rawExtras(link: ServiceLink): unknown {
  const design = linkDesign(link, "electrical");
  return design && typeof design === "object" && "extraConductors" in design ? design.extraConductors : undefined;
}

/** QTO must invalidate even when a previously unreadable span becomes measurable. */
export function hasExtraConductors(link: ServiceLink): boolean {
  return rawExtras(link) !== undefined;
}

/** Same construction as the phase on one complete assigned set. A whole-link
 * replacement keeps a repeated edit idempotent. Never ignore a stale row. */
export function extraInventory(elements: Elements, link: ServiceLink) {
  const raw = rawExtras(link);
  if (raw === undefined) return null;
  const parsed = additions.safeParse(raw);
  if (!parsed.success) return "Check the extra conductor roles, counts and simultaneous current-carrying counts.";
  const wires = inventory(elements, link);
  if (typeof wires === "string") return wires;
  const phase = wires.find(w => w.role === "phase");
  if (!phase) return "Confirm phase construction before adding extra conductors.";
  const assigned = new Set<string>(link.realizedBy);
  const bySegment = new Map<string, Extra[]>();
  let lengthMm = 0;
  for (const extra of parsed.data.rows) {
    const segment = elements[extra.segmentId];
    if (!assigned.has(extra.segmentId) || !isLiveElement(segment) || segment.kind !== "run_segment" || segment.domain !== "conduit" ||
        segment.size.shape !== "conduit" || conduitProduct(segment.size.conduitType)?.isCable) {
      return "Assign each extra conductor to a conduit segment on this link. Remove stale rows after reassigning runs.";
    }
    const rows = bySegment.get(segment.id) ?? [];
    if (rows.some(previous => previous.role === extra.role)) return "Give one extra conductor count per role and segment.";
    rows.push(extra);
    bySegment.set(segment.id, rows);
    const length = segmentLength3(segment);
    if (!Number.isFinite(length) || length <= 0) return "Check the length of each segment carrying extra conductors.";
    lengthMm += length * extra.count;
  }
  return { bySegment, phase, lengthMm };
}

const editInput = z.object({ linkId: id, rows: z.array(row).max(10000) }).strict();
export const EXTRA_CONDUCTOR_PLAN: PackReadDef = {
  id: "electrical.extra_conductors",
  label: "Plan extra phase-size conductors on assigned conduit segments",
  run({ elements }, input, scope) {
    if (!["service_link", "service_catalog", "run_segment"].every(kind => scope?.holdsAll(kind))) {
      return { refused: "Include service_link, service_catalog and run_segment in reads.kinds or use reads.all." };
    }
    const parsed = editInput.safeParse(input);
    if (!parsed.success) return { refused: "Give linkId and rows with segmentId, role, positive count and currentCarrying. Count all switched hots, at least one traveler and no spares." };
    const { linkId, rows } = parsed.data;
    const link = elements[linkId];
    if (link?.kind !== "service_link" || linkAdapterId(link) !== "electrical" || link.trade !== "electrical") {
      return { refused: "Choose an electrical circuit or feeder." };
    }
    const current = linkDesign(link, "electrical");
    if (current !== undefined && (!current || typeof current !== "object" || Array.isArray(current))) {
      return { refused: "Check the electrical design before editing extra conductors." };
    }
    const electrical: Record<string, unknown> = { ...current };
    if (rows.length) electrical.extraConductors = { version: 1, rows };
    else delete electrical.extraConductors;
    const design = { electrical };
    const result = extraInventory(elements, { ...link, design });
    if (typeof result === "string") return { refused: result };
    return { command: { type: "edit_service_link", linkId, design } };
  },
};

const fillInput = z.object({ segmentId: z.string().trim().min(1).max(200), thermal: thermalInput.optional() }).strict();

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
    if (!parsed.success) return { refused: "Provide one conduit segmentId. Optional thermal requires ambientC (-40 to 85) and terminalC (60 or 75)." };
    const issue = conduitFillReadIssue(scope);
    if (issue) return { refused: issue };
    return conduitFillReader(model)(parsed.data.segmentId, parsed.data.thermal);
  },
};
