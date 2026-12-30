// SPDX-License-Identifier: Apache-2.0
/**
 * The insulation the model's duct and pipe runs carry: length, and area on both of its faces, by system, kind,
 * thickness and size. Bare runs are listed too, so what has none is seen. Fittings are counted and not measured:
 * their shapes aren't cut and folded here. Waste is the caller's, and nothing is priced (#230).
 */
import { elementsOfKind, insulationIssue, isLiveElement, linerSurface, runAirway, runInsulationSchema, runOuterSize, runSizeSchema, segmentAxisLengthMm, sizeFitsDomain, sizeLabel, straightPiece, type BimElement, type RunElement, type RunInsulation, type RunInsulationKind, type RunSize } from "@permitzip/bim-kernel";

export interface RunInsulationOptions {
  /** Only these systems. Absent: every system with duct or pipe. */
  readonly systemIds?: readonly string[];
  /** Added to the measured length and areas: 0.1 is 10%. Absent: none is added, and the waste figures are null. */
  readonly wasteRatio?: number;
}

/** One size of one insulation on one system. */
export interface RunInsulationLine {
  readonly systemId: string;
  readonly system: string;
  readonly domain: "duct" | "pipe";
  readonly kind: RunInsulationKind;
  /** As the run names it. Null: no material was given. */
  readonly material: string | null;
  readonly rValue: number | null;
  readonly surface: "faced" | "spray_coated" | null;
  readonly thicknessMm: number;
  /** Printed size. Two different runs may round to the same label. */
  readonly size: string;
  /** The stored dimensions in mm and, for pipe, the product specification. */
  readonly runSize: RunSize;
  /** Straight duct or pipe between fitting faces. The areas are for this length. */
  readonly lengthM: number;
  /** The same runs along the centreline, through their fittings. */
  readonly centrelineM: number;
  /** On the metal: a wrap's inside, a liner's back. */
  readonly onMetalM2: number;
  /** The other face: a wrap's outside, or a liner's face to the air. */
  readonly exposedM2: number;
  /** Length and areas with the caller's waste. Null when none was given. */
  readonly withWaste: { readonly lengthM: number; readonly onMetalM2: number; readonly exposedM2: number } | null;
  readonly segmentIds: readonly string[];
}

export interface RunInsulationTakeoff {
  readonly lines: readonly RunInsulationLine[];
  /** Duct and pipe with no insulation stored, by system. Whether they need any isn't judged. */
  readonly bare: readonly { readonly systemId: string; readonly system: string; readonly domain: "duct" | "pipe"; readonly lengthM: number; readonly segmentIds: readonly string[] }[];
  /** Insulated fittings, by type. Their insulation isn't in `lines`. */
  readonly fittingsNotMeasured: readonly { readonly systemId: string; readonly system: string; readonly fittingType: string; readonly count: number; readonly ids: readonly string[] }[];
  /** Runs left out: being taken out, or with a size or length that can't be measured. */
  readonly notMeasured: readonly { readonly elementId: string; readonly reason: "demolished" | "no_size" }[];
}

/** Round a duct or pipe once, in mm. Null for a shape insulation doesn't go on. */
function girthMm(size: RunSize): number | null {
  switch (size.shape) {
    case "rect":
      return 2 * (size.width + size.height);
    case "round":
      return Math.PI * size.diameter;
    case "oval": {
      // Flat-oval: two flats and two half circles.
      const flat = Math.max(size.width, size.height), deep = Math.min(size.width, size.height);
      return 2 * (flat - deep) + Math.PI * deep;
    }
    default:
      return null;
  }
}

/** The insulation's two faces: against the metal, and away from it. A pipe's metal is its outside diameter, not its nominal size. */
function facesMm(size: RunSize, insulation: RunInsulation): readonly [number, number] | null {
  const onMetal = girthMm(runOuterSize(size, undefined));
  const exposed = girthMm(insulation.kind === "wrap" ? runOuterSize(size, insulation) : runAirway(size, insulation));
  return onMetal !== null && exposed !== null && onMetal > 0 && exposed > 0 ? [onMetal, exposed] : null;
}

interface Tally { lengthMm: number; centrelineMm: number; onMetalMm2: number; exposedMm2: number; ids: string[] }
const round = (v: number): number => Math.round(v * 1000) / 1000;
const inDomain = (el: Pick<RunElement, "domain">): el is { readonly domain: "duct" | "pipe" } => el.domain === "duct" || el.domain === "pipe";

/** Throws a `RangeError` saying which input is wrong. */
export function runInsulationTakeoff(elements: Readonly<Record<string, BimElement>>, options: RunInsulationOptions = {}): RunInsulationTakeoff {
  const { systemIds, wasteRatio } = options;
  if (wasteRatio !== undefined && !(Number.isFinite(wasteRatio) && wasteRatio >= 0 && wasteRatio <= 10)) throw new RangeError("Waste must be 0 to 1000 %.");
  for (const id of systemIds ?? []) {
    const system = typeof id === "string" && Object.hasOwn(elements, id) ? elements[id] : undefined;
    if (!isLiveElement(system) || system.kind !== "mep_system") throw new RangeError(`"${id}" isn't a system in this model.`);
  }
  const wanted = systemIds ? new Set(systemIds) : null;
  const nameOf = (systemId: string): string => { const s = elements[systemId]; return isLiveElement(s) && s.kind === "mep_system" ? s.name : systemId; };

  const lines = new Map<string, { readonly head: Omit<RunInsulationLine, "lengthM" | "centrelineM" | "onMetalM2" | "exposedM2" | "withWaste" | "segmentIds">; readonly tally: Tally }>();
  const bare = new Map<string, { readonly systemId: string; readonly domain: "duct" | "pipe"; lengthMm: number; ids: string[] }>();
  const notMeasured: RunInsulationTakeoff["notMeasured"][number][] = [];
  for (const seg of elementsOfKind(elements, "run_segment")) {
    if (!isLiveElement(seg) || !inDomain(seg) || (wanted && !wanted.has(seg.systemId))) continue;
    if (seg.phaseDemolished !== undefined) {
      if (seg.insulation) notMeasured.push({ elementId: seg.id, reason: "demolished" });
      continue;
    }
    // Validate both dimensions before computing a perimeter. One collapsed side
    // can still give a positive area, and a missing size cannot be labelled.
    const parsed = runSizeSchema.safeParse(seg.size);
    const { insulation } = seg;
    if (!parsed.success || !sizeFitsDomain(parsed.data, seg.domain)
      || (insulation && (!runInsulationSchema.safeParse(insulation).success || insulationIssue(parsed.data, insulation)))) {
      notMeasured.push({ elementId: seg.id, reason: "no_size" });
      continue;
    }
    const centrelineMm = segmentAxisLengthMm(seg);
    // What its fittings leave of it. Fittings that meet leave nothing.
    const lengthMm = Math.max(0, straightPiece(elements, seg).lengthMm);
    if (!Number.isFinite(lengthMm) || !Number.isFinite(centrelineMm)) {
      notMeasured.push({ elementId: seg.id, reason: "no_size" });
      continue;
    }
    if (!insulation) {
      const key = `${seg.systemId}\n${seg.domain}`;
      const row = bare.get(key) ?? { systemId: seg.systemId, domain: seg.domain, lengthMm: 0, ids: [] };
      row.lengthMm += lengthMm;
      row.ids.push(seg.id);
      bare.set(key, row);
      continue;
    }
    const faces = facesMm(seg.size, insulation);
    if (!faces) {
      notMeasured.push({ elementId: seg.id, reason: "no_size" });
      continue;
    }
    const size = sizeLabel(seg.size), material = insulation.material ?? null, rValue = insulation.rValue ?? null;
    // The printed label rounds to eighths of an inch. Use the actual dimensions
    // and product spec in schema order so distinct purchases never merge.
    const surface = linerSurface(insulation);
    const key = JSON.stringify([seg.systemId, seg.domain, insulation.kind, material, rValue, surface, insulation.thicknessMm, parsed.data]);
    let line = lines.get(key);
    if (!line) {
      line = { head: { systemId: seg.systemId, system: nameOf(seg.systemId), domain: seg.domain, kind: insulation.kind, material, rValue, surface, thicknessMm: insulation.thicknessMm, size, runSize: parsed.data }, tally: { lengthMm: 0, centrelineMm: 0, onMetalMm2: 0, exposedMm2: 0, ids: [] } };
      lines.set(key, line);
    }
    line.tally.lengthMm += lengthMm;
    line.tally.centrelineMm += centrelineMm;
    line.tally.onMetalMm2 += lengthMm * faces[0];
    line.tally.exposedMm2 += lengthMm * faces[1];
    line.tally.ids.push(seg.id);
  }

  const fittings = new Map<string, { readonly systemId: string; readonly fittingType: string; ids: string[] }>();
  for (const fit of elementsOfKind(elements, "run_fitting")) {
    if (!isLiveElement(fit) || !fit.insulation || !inDomain(fit) || fit.phaseDemolished !== undefined || (wanted && !wanted.has(fit.systemId))) continue;
    const key = `${fit.systemId}\n${fit.fittingType}`;
    const row = fittings.get(key) ?? { systemId: fit.systemId, fittingType: fit.fittingType, ids: [] };
    row.ids.push(fit.id);
    fittings.set(key, row);
  }

  const bySystem = (a: { system: string; systemId: string }, b: { system: string; systemId: string }) => a.system.localeCompare(b.system) || a.systemId.localeCompare(b.systemId);
  return {
    lines: [...lines.values()].map(({ head, tally }): RunInsulationLine => {
      const lengthM = tally.lengthMm / 1000, onMetalM2 = tally.onMetalMm2 / 1e6, exposedM2 = tally.exposedMm2 / 1e6;
      const k = 1 + (wasteRatio ?? 0);
      return {
        ...head, lengthM: round(lengthM), centrelineM: round(tally.centrelineMm / 1000), onMetalM2: round(onMetalM2), exposedM2: round(exposedM2),
        withWaste: wasteRatio === undefined ? null : { lengthM: round(lengthM * k), onMetalM2: round(onMetalM2 * k), exposedM2: round(exposedM2 * k) },
        segmentIds: tally.ids.sort(),
      };
    }).sort((a, b) => bySystem(a, b) || a.kind.localeCompare(b.kind) || a.thicknessMm - b.thicknessMm || b.lengthM - a.lengthM || a.size.localeCompare(b.size)),
    bare: [...bare.values()].map((b) => ({ systemId: b.systemId, system: nameOf(b.systemId), domain: b.domain, lengthM: round(b.lengthMm / 1000), segmentIds: b.ids.sort() })).sort((a, b) => bySystem(a, b) || a.domain.localeCompare(b.domain)),
    fittingsNotMeasured: [...fittings.values()].map((f) => ({ systemId: f.systemId, system: nameOf(f.systemId), fittingType: f.fittingType, count: f.ids.length, ids: f.ids.sort() })).sort((a, b) => bySystem(a, b) || a.fittingType.localeCompare(b.fittingType)),
    notMeasured: notMeasured.sort((a, b) => a.elementId.localeCompare(b.elementId)),
  };
}
