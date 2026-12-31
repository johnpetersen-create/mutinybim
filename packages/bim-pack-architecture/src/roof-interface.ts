// SPDX-License-Identifier: Apache-2.0
import {
  asElementId,
  builtinPartType,
  canonicalJson,
  clipPolygonToPieces,
  decomposePolygonConvex,
  FormulaError,
  handoffSourceReceipt,
  handoffValue,
  isLiveElement,
  isReadonlyArray,
  paramUnitBinding,
  paramValue,
  partBaseMm,
  partFootprint,
  placementOf,
  resolveConnectors,
  sha256HexOf,
  signedPolygonArea,
  type HandoffSnapshot,
  type HandoffSourcePin,
  type HandoffSourceReceipt,
  type HandoffValue,
  type ModelState,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measure, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import { asRoof, roofFaceAt, type RoofRecord } from "./kinds";

/**
 * A read-only rooftop equipment & roof interface handoff (#2348).
 *
 * Reads one modeled roof (gross plan area, openings deducted, net plan area,
 * elevation and slope/zones), declared access/clearance/service reservations,
 * and placed rooftop equipment footprints from part geometry, keeping what the
 * model says apart from what a pinned source says and what nobody has supplied
 * yet. Mass (kg) and gravity weight (kN) stay separate typed values; neither is
 * invented or silently converted. Not a structural load or capacity check.
 */

export type RoofReservationKind = "access" | "clearance" | "service" | "drainage" | "other";

export interface RoofInterfacePlanPoint {
  readonly x: Measure;
  readonly y: Measure;
}

export interface RoofInterfaceReservationInput {
  readonly id: string;
  readonly kind: RoofReservationKind;
  readonly label: string;
  /** Explicit plan area reserved on the roof, as a typed area measure. Give either `area` or `outline`. */
  readonly area?: Measure;
  /** Plan polygon corners reserved on the roof, in model plan lengths. Give either `area` or `outline`. */
  readonly outline?: readonly RoofInterfacePlanPoint[];
  /** Optional saved source pin supporting this reservation. */
  readonly source?: HandoffSourcePin;
}

export interface RoofInterfaceCurbInput {
  /** Curb or penetration detail reference as stated (e.g. "14 in insulated roof curb per detail M-501"). */
  readonly stated?: string;
  /** Optional 0-based index into the roof's modeled openings (`holes`) when the penetration is cut in the roof. */
  readonly openingIndex?: number;
  /** Optional saved source pin for the curb or roof-penetration detail. */
  readonly source?: HandoffSourcePin;
}

export interface RoofInterfaceQuantityInput {
  readonly value: Measure;
  readonly source: HandoffSourcePin;
}

export interface RoofInterfacePowerBasisInput {
  readonly note: string;
  readonly source?: HandoffSourcePin;
}

export interface RoofInterfaceInstallationInput {
  readonly id: string;
  readonly label: string;
  /** Placed rooftop equipment part ID in the saved model (e.g. "rtu-1"). */
  readonly partId: string;
  /** Optional curb / roof-penetration status or reference. */
  readonly curb?: RoofInterfaceCurbInput;
  /** Optional supplied operating mass (e.g. kg or lb) with its source pin. Kept separate from `weight`. */
  readonly mass?: RoofInterfaceQuantityInput;
  /** Optional supplied gravity weight / force (e.g. kN or lbf) with its source pin. Kept separate from `mass`. */
  readonly weight?: RoofInterfaceQuantityInput;
  /** Optional electrical / service requirement note and source pin. */
  readonly powerBasis?: RoofInterfacePowerBasisInput;
}

export interface RoofInterfaceInput {
  /** Modeled roof element ID (`architecture.roof`). */
  readonly roofId: string;
  /** Optional source pin for the roof layout / framing basis. */
  readonly roofSource?: HandoffSourcePin;
  /** Access, clearance, service or drainage reservations on this roof (up to 30). */
  readonly reserve?: readonly RoofInterfaceReservationInput[];
  /** Rooftop equipment / installations to report on this roof (1 to 30). */
  readonly installations: readonly RoofInterfaceInstallationInput[];
}

export interface RoofInterfaceRoofReceipt {
  readonly id: string;
  readonly state: "read" | "not_in_model" | "not_a_roof";
  readonly levelId: string | null;
  readonly levelElevation: HandoffValue<"length"> | null;
  readonly baseOffset: HandoffValue<"length"> | null;
  readonly thickness: HandoffValue<"length"> | null;
  readonly topElevation: HandoffValue<"length"> | null;
  readonly form: string | null;
  readonly slope: { readonly directionDeg: number; readonly rise: number } | null;
  readonly slopeZonesCount: number;
  readonly openingCount: number;
  readonly grossPlanArea: HandoffValue<"area"> | null;
  readonly openingsArea: HandoffValue<"area"> | null;
  readonly netPlanArea: HandoffValue<"area"> | null;
  readonly source: HandoffSourceReceipt | null;
}

export interface RoofInterfaceReservationReceipt {
  readonly id: string;
  readonly kind: RoofReservationKind;
  readonly label: string;
  readonly area: HandoffValue<"area"> | null;
  readonly outline: readonly { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[] | null;
  readonly source: HandoffSourceReceipt | null;
  readonly evidenced: boolean;
  readonly missing: readonly string[];
}

export interface RoofInterfaceElectricalConnectorReceipt {
  readonly connectorId: string;
  readonly voltage?: HandoffValue<"voltage">;
  readonly poles?: number;
}

export interface RoofInterfaceUntypedWeightParam {
  readonly name: string;
  readonly label: string;
  readonly rawValue: number;
}

export interface RoofInterfaceModeledEquipment {
  readonly partId: string;
  readonly state: "read" | "not_in_model" | "planned_not_placed" | "no_part_type";
  readonly mark: string | null;
  readonly typeId: string | null;
  readonly typeName: string | null;
  readonly levelId: string | null;
  readonly hostElementId: string | null;
  readonly at: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length">; readonly z: HandoffValue<"length"> } | null;
  readonly roofSurfaceZ: HandoffValue<"length"> | null;
  readonly footprint: readonly { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[];
  readonly footprintArea: HandoffValue<"area"> | null;
  readonly onRoofPlan: "inside" | "partial" | "outside" | "over_opening" | "unknown";
  readonly curbParam: string | null;
  readonly mass: HandoffValue<"mass"> | null;
  readonly weight: HandoffValue<"force"> | null;
  /** Bare numeric weight/operating-weight parameters without a unit binding; never treated as typed mass. */
  readonly untypedWeightParams: readonly RoofInterfaceUntypedWeightParam[];
  readonly electricalConnectors: readonly RoofInterfaceElectricalConnectorReceipt[];
  readonly mca: HandoffValue<"current"> | null;
  readonly mocp: HandoffValue<"current"> | null;
}

export interface RoofInterfaceSuppliedQuantity<K extends "mass" | "force"> {
  readonly value: HandoffValue<K> | null;
  readonly source: HandoffSourceReceipt;
  readonly evidenced: boolean;
}

export interface RoofInterfaceInstallationReceipt {
  readonly id: string;
  readonly label: string;
  readonly state: "unverified" | "ready_for_review";
  readonly modeled: RoofInterfaceModeledEquipment;
  readonly supplied: {
    readonly curb: {
      readonly stated: string | null;
      readonly openingIndex: number | null;
      readonly openingMatchesModel: boolean | null;
      readonly source: HandoffSourceReceipt | null;
      readonly evidenced: boolean;
    } | null;
    readonly mass: RoofInterfaceSuppliedQuantity<"mass"> | null;
    readonly weight: RoofInterfaceSuppliedQuantity<"force"> | null;
    readonly powerBasis: {
      readonly note: string;
      readonly source: HandoffSourceReceipt | null;
      readonly evidenced: boolean;
    } | null;
  };
  readonly missing: readonly string[];
}

export interface RoofInterfaceSummary {
  readonly netRoofPlanArea: HandoffValue<"area"> | null;
  readonly reservedPlanArea: HandoffValue<"area">;
  readonly reservationCount: number;
  readonly evidencedReservationCount: number;
  readonly equipmentFootprintArea: HandoffValue<"area">;
  readonly equipmentFootprintCount: number;
  readonly installationCount: number;
  /** Sum of pinned supplied masses (kg); null when no installation has a pinned mass. Never mixed with weight. */
  readonly evidencedMassTotal: HandoffValue<"mass"> | null;
  readonly evidencedMassRows: number;
  /** Sum of pinned supplied gravity weights (kN); null when no installation has a pinned weight. Never mixed with mass. */
  readonly evidencedWeightTotal: HandoffValue<"force"> | null;
  readonly evidencedWeightRows: number;
  readonly readyForReviewCount: number;
  readonly unverifiedCount: number;
}

export interface RoofInterfaceReport {
  readonly schema: "roof-interface-handoff/1";
  readonly purpose: "interface_handoff_only";
  readonly snapshot: HandoffSnapshot;
  readonly roof: RoofInterfaceRoofReceipt;
  readonly reservations: readonly RoofInterfaceReservationReceipt[];
  readonly installations: readonly RoofInterfaceInstallationReceipt[];
  readonly summary: RoofInterfaceSummary;
  readonly state: "unverified" | "ready_for_review";
  readonly missing: readonly string[];
  readonly digest: string;
}

export const ROOF_INTERFACE_MAX_RESERVATIONS = 30;
export const ROOF_INTERFACE_MAX_INSTALLATIONS = 30;
export const ROOF_INTERFACE_MAX_OUTLINE_POINTS = 64;

const RESERVATION_KINDS: ReadonlySet<string> = new Set<RoofReservationKind>(["access", "clearance", "service", "drainage", "other"]);
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value: Math.round(value * 1000) / 1000 });
const m2 = (value: number): HandoffValue<"area"> => ({ kind: "area", unit: "m2", value: Math.round(value * 1e6) / 1e6 });
const areaMm2 = (poly: readonly Vec2[]) => Math.abs(signedPolygonArea(poly));

function typedPositive<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  if (!value || typeof value !== "object" || "unit" in value || "units" in value) return undefined;
  const parsed = handoffValue(value, kind, unit);
  return parsed && parsed.value > 0 ? parsed : undefined;
}

function typedLength(value: Measure | undefined): HandoffValue<"length"> | undefined {
  if (!value || typeof value !== "object" || "unit" in value || "units" in value) return undefined;
  const parsed = handoffValue(value, "length", "mm");
  return parsed && Math.abs(parsed.value) <= 1e9 ? parsed : undefined;
}

function resolvePartType(model: ModelState, typeId: string): PartTypeElement | null {
  const stored = Object.hasOwn(model.elements, typeId) ? model.elements[typeId] : undefined;
  if (stored !== undefined) {
    return isLiveElement(stored) && stored.kind === "part_type" ? stored : null;
  }
  const builtin = builtinPartType(typeId);
  if (!builtin) return null;
  return {
    id: asElementId(typeId),
    kind: "part_type",
    version: 0,
    authoredRev: {},
    definition: builtin.definition,
  };
}

function readTypedPartParam<K extends Kind>(
  part: PartInstance,
  def: PartTypeDefinition,
  names: readonly string[],
  kind: K,
  unit: UnitCode,
): HandoffValue<K> | null {
  for (const name of names) {
    const param = def.instanceParams.find((p) => p.name === name) ?? def.typeParams.find((p) => p.name === name);
    const binding = paramUnitBinding(param?.unit);
    if (binding?.kind !== kind) continue;
    const raw = paramValue(def, part.values, name);
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      const converted = handoffValue(measure(kind, raw, binding.unit), kind, unit);
      if (converted) return converted;
    }
  }
  return null;
}

function readUntypedWeightParams(part: PartInstance, def: PartTypeDefinition): RoofInterfaceUntypedWeightParam[] {
  const out: RoofInterfaceUntypedWeightParam[] = [];
  const names = ["operating_weight", "weight", "base_weight_lb", "struct.operating_weight"];
  for (const name of names) {
    const param = def.instanceParams.find((p) => p.name === name) ?? def.typeParams.find((p) => p.name === name);
    const binding = paramUnitBinding(param?.unit);
    if (binding?.kind === "mass" || binding?.kind === "force") continue;
    const raw = paramValue(def, part.values, name);
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      out.push({ name, label: param?.label ?? name, rawValue: raw });
    }
  }
  return out;
}

function readCurbParam(part: PartInstance, def: PartTypeDefinition): string | null {
  for (const name of ["curb_size", "roof_curb", "curb"]) {
    const raw = paramValue(def, part.values, name);
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return null;
}

function footprintPositionOnRoof(footprint: readonly Vec2[], roof: RoofRecord): "inside" | "partial" | "outside" | "over_opening" | "unknown" {
  const fpArea = areaMm2(footprint);
  if (!(fpArea > 1)) return "unknown";
  const roofConvex = decomposePolygonConvex(roof.outline);
  if (!roofConvex.length) return "unknown";
  const inOutline = clipPolygonToPieces(footprint, roofConvex).reduce((sum, piece) => sum + areaMm2(piece), 0);
  if (inOutline <= 1) return "outside";
  let inHole = 0;
  for (const hole of roof.holes ?? []) {
    const holeConvex = decomposePolygonConvex(hole);
    if (!holeConvex.length) continue;
    inHole += clipPolygonToPieces(footprint, holeConvex).reduce((sum, piece) => sum + areaMm2(piece), 0);
  }
  if (inHole > 1) return "over_opening";
  if (inOutline >= fpArea - 1) return "inside";
  return "partial";
}

function readRoof(model: ModelState, roofId: string, roofSource?: HandoffSourcePin): {
  readonly receipt: RoofInterfaceRoofReceipt;
  readonly record: RoofRecord | null;
  readonly missing: string[];
} {
  const source = roofSource ? handoffSourceReceipt(model, roofSource) : null;
  const empty: RoofInterfaceRoofReceipt = {
    id: roofId,
    state: "not_in_model",
    levelId: null,
    levelElevation: null,
    baseOffset: null,
    thickness: null,
    topElevation: null,
    form: null,
    slope: null,
    slopeZonesCount: 0,
    openingCount: 0,
    grossPlanArea: null,
    openingsArea: null,
    netPlanArea: null,
    source,
  };
  const missing: string[] = [];
  if (source && source.status !== "pinned") missing.push(`The roof source pin is ${source.status}.`);
  const el = Object.hasOwn(model.elements, roofId) ? model.elements[roofId] : undefined;
  if (!isLiveElement(el)) {
    missing.push(`Roof ${roofId} isn't in the model.`);
    return { receipt: empty, record: null, missing };
  }
  const roof = asRoof(el);
  if (!roof) {
    missing.push(`Element ${roofId} isn't a modeled roof.`);
    return { receipt: { ...empty, state: "not_a_roof" }, record: null, missing };
  }
  const level = Object.hasOwn(model.elements, roof.levelId) ? model.elements[roof.levelId] : undefined;
  const hasLevel = isLiveElement(level) && level.kind === "level" && Number.isFinite(level.elevationMm);
  if (!hasLevel) missing.push(`Roof ${roofId} is on level ${roof.levelId}, which isn't in the model.`);

  const grossM2 = areaMm2(roof.outline) / 1e6;
  const holes = roof.holes ?? [];
  const openingsM2 = holes.reduce((sum, hole) => sum + areaMm2(hole) / 1e6, 0);
  const netM2 = Math.max(0, grossM2 - openingsM2);
  const form = roof.form ?? (roof.zones?.length ? "zoned" : roof.slope ? "sloped" : "flat");
  const levelZ = hasLevel ? level.elevationMm : null;
  const topZ = levelZ !== null ? levelZ + roof.baseOffsetMm + roof.thicknessMm : null;

  return {
    record: roof,
    missing,
    receipt: {
      id: roof.id,
      state: "read",
      levelId: hasLevel ? roof.levelId : null,
      levelElevation: levelZ !== null ? mm(levelZ) : null,
      baseOffset: mm(roof.baseOffsetMm),
      thickness: mm(roof.thicknessMm),
      topElevation: topZ !== null ? mm(topZ) : null,
      form,
      slope: roof.slope ? { directionDeg: roof.slope.directionDeg, rise: roof.slope.rise } : null,
      slopeZonesCount: roof.zones?.length ?? 0,
      openingCount: holes.length,
      grossPlanArea: m2(grossM2),
      openingsArea: m2(openingsM2),
      netPlanArea: m2(netM2),
      source,
    },
  };
}

/** Check input shape before reading the model. Returns a plain-word problem or null. */
export function roofInterfaceInputProblem(input: RoofInterfaceInput): string | null {
  if (!input || !text(input.roofId)) return "Name the roof element ID for the roof interface handoff.";
  const reserve = input.reserve ?? [];
  if (!isReadonlyArray(reserve) || reserve.length > ROOF_INTERFACE_MAX_RESERVATIONS) {
    return `List at most ${ROOF_INTERFACE_MAX_RESERVATIONS} roof reservations.`;
  }
  const resIds = new Set<string>();
  for (const r of reserve) {
    if (!r || !text(r.id) || !text(r.label) || !RESERVATION_KINDS.has(r.kind)) {
      return "Give each roof reservation an ID, a label, and a valid kind (access, clearance, service, drainage, other).";
    }
    if (resIds.has(r.id)) return `Roof reservation "${r.id}" is listed twice.`;
    resIds.add(r.id);
    const hasArea = r.area !== undefined;
    const hasOutline = r.outline !== undefined;
    if (hasArea === hasOutline) return `Roof reservation "${r.id}" must supply either area or outline, not both or neither.`;
    if (hasOutline && (!isReadonlyArray(r.outline) || r.outline.length < 3 || r.outline.length > ROOF_INTERFACE_MAX_OUTLINE_POINTS)) {
      return `Roof reservation "${r.id}" outline needs 3 to ${ROOF_INTERFACE_MAX_OUTLINE_POINTS} plan corners.`;
    }
  }
  if (!isReadonlyArray(input.installations) || input.installations.length === 0 || input.installations.length > ROOF_INTERFACE_MAX_INSTALLATIONS) {
    return `List 1 to ${ROOF_INTERFACE_MAX_INSTALLATIONS} rooftop installations.`;
  }
  const instIds = new Set<string>();
  const partIds = new Set<string>();
  for (const inst of input.installations) {
    if (!inst || !text(inst.id) || !text(inst.label) || !text(inst.partId)) {
      return "Give each rooftop installation an ID, a label, and a partId.";
    }
    if (instIds.has(inst.id)) return `Rooftop installation "${inst.id}" is listed twice.`;
    instIds.add(inst.id);
    if (partIds.has(inst.partId)) return `Part "${inst.partId}" is listed by two rooftop installations, including "${inst.id}".`;
    partIds.add(inst.partId);
    if (inst.curb?.openingIndex !== undefined && (!Number.isInteger(inst.curb.openingIndex) || inst.curb.openingIndex < 0)) {
      return `Installation "${inst.id}" curb openingIndex must be a non-negative integer.`;
    }
    if (inst.powerBasis && !text(inst.powerBasis.note)) {
      return `Give installation "${inst.id}" powerBasis a non-empty note.`;
    }
  }
  return null;
}

/** Read the roof interface handoff on a saved model. Call `roofInterfaceInputProblem` first. */
export function roofInterfaceReport(model: ModelState, input: RoofInterfaceInput): RoofInterfaceReport {
  const roofRead = readRoof(model, input.roofId.trim(), input.roofSource);
  const topMissing: string[] = [...roofRead.missing];

  let reservedAreaM2 = 0;
  let evidencedReservationCount = 0;
  const reservations: RoofInterfaceReservationReceipt[] = (input.reserve ?? []).map((r) => {
    const missing: string[] = [];
    const source = r.source ? handoffSourceReceipt(model, r.source) : null;
    let area: HandoffValue<"area"> | null = null;
    let outline: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[] | null = null;
    if (r.area !== undefined) {
      const parsed = typedPositive(r.area, "area", "m2");
      if (!parsed) missing.push(`Reservation "${r.id}" area isn't a positive area measure.`);
      else area = m2(parsed.value);
    } else if (r.outline !== undefined) {
      const pts: Vec2[] = [];
      let ok = true;
      for (const corner of r.outline) {
        const x = typedLength(corner?.x);
        const y = typedLength(corner?.y);
        if (!x || !y) { ok = false; break; }
        pts.push({ x: x.value, y: y.value });
      }
      const polyArea = ok ? areaMm2(pts) / 1e6 : 0;
      if (!ok || !(polyArea > 1e-6)) {
        missing.push(`Reservation "${r.id}" outline isn't a usable non-degenerate polygon with length units.`);
      } else {
        outline = pts.map((p) => ({ x: mm(p.x), y: mm(p.y) }));
        area = m2(polyArea);
      }
    }
    if (!source) missing.push(`No source pin was supplied for reservation "${r.id}".`);
    else if (source.status !== "pinned") missing.push(`Reservation "${r.id}" source pin is ${source.status}.`);
    const evidenced = area !== null && source?.status === "pinned";
    if (area) reservedAreaM2 += area.value;
    if (evidenced) evidencedReservationCount += 1;
    if (missing.length) topMissing.push(...missing);
    return { id: r.id.trim(), kind: r.kind, label: r.label.trim(), area, outline, source, evidenced, missing };
  });

  let equipmentFootprintM2 = 0;
  let equipmentFootprintCount = 0;
  let evidencedMassKg = 0;
  let evidencedMassRows = 0;
  let evidencedWeightKn = 0;
  let evidencedWeightRows = 0;
  let readyForReviewCount = 0;
  let unverifiedCount = 0;

  const installations: RoofInterfaceInstallationReceipt[] = input.installations.map((inst) => {
    const missing: string[] = [];
    const partId = inst.partId.trim();
    const rawEl = Object.hasOwn(model.elements, partId) ? model.elements[partId] : undefined;
    let modeled: RoofInterfaceModeledEquipment = {
      partId,
      state: "not_in_model",
      mark: null,
      typeId: null,
      typeName: null,
      levelId: null,
      hostElementId: null,
      at: null,
      roofSurfaceZ: null,
      footprint: [],
      footprintArea: null,
      onRoofPlan: "unknown",
      curbParam: null,
      mass: null,
      weight: null,
      untypedWeightParams: [],
      electricalConnectors: [],
      mca: null,
      mocp: null,
    };

    if (!isLiveElement(rawEl) || rawEl.kind !== "part") {
      missing.push(`Part ${partId} isn't in the model.`);
    } else {
      const part = rawEl;
      const typeEl = resolvePartType(model, part.typeId);
      const placement = placementOf(part);
      const hostElementId = part.host && "elementId" in part.host && typeof part.host.elementId === "string" ? part.host.elementId : null;
      if (!typeEl) {
        missing.push(`Part ${partId} has no available part type (${part.typeId}).`);
        modeled = { ...modeled, state: "no_part_type", mark: part.mark ?? null, typeId: part.typeId, hostElementId };
      } else {
        const def = typeEl.definition;
        const curbParam = readCurbParam(part, def);
        const modeledMass = readTypedPartParam(part, def, ["mass", "operating_mass", "operating_weight", "weight"], "mass", "kg");
        const modeledWeight = readTypedPartParam(part, def, ["gravity_weight", "weight_force"], "force", "kN");
        const untypedWeightParams = readUntypedWeightParams(part, def);
        const mca = readTypedPartParam(part, def, ["mca"], "current", "A");
        const mocp = readTypedPartParam(part, def, ["mocp"], "current", "A");

        const electricalConnectors: RoofInterfaceElectricalConnectorReceipt[] = [];
        const elecDefs = def.connectors.filter((c) => c.domain === "electrical");
        for (const c of elecDefs) {
          try {
            const resolved = resolveConnectors(def, part.values, c.id)[0];
            if (!resolved) continue;
            const v = resolved.voltage;
            electricalConnectors.push({
              connectorId: c.id,
              ...(v !== undefined && Number.isFinite(v) && v > 0 ? { voltage: { kind: "voltage" as const, value: v, unit: "V" as const } } : {}),
              ...(resolved.poles === undefined ? {} : { poles: resolved.poles }),
            });
          } catch (error) {
            if (!(error instanceof FormulaError)) throw error;
            missing.push(`Part ${partId} connector ${c.id} has a formula that could not be evaluated.`);
          }
        }

        if (placement.state !== "placed") {
          missing.push(`Part ${partId} is planned but not yet placed.`);
          modeled = {
            ...modeled,
            state: "planned_not_placed",
            mark: part.mark ?? null,
            typeId: part.typeId,
            typeName: def.typeName,
            hostElementId,
            curbParam,
            mass: modeledMass,
            weight: modeledWeight,
            untypedWeightParams,
            electricalConnectors,
            mca,
            mocp,
          };
        } else {
          const level = Object.hasOwn(model.elements, placement.levelId) ? model.elements[placement.levelId] : undefined;
          const hasLevel = isLiveElement(level) && level.kind === "level" && Number.isFinite(level.elevationMm);
          if (!hasLevel) missing.push(`Part ${partId} is on level ${placement.levelId}, which isn't in the model.`);
          const at = hasLevel
            ? { x: mm(placement.position.x), y: mm(placement.position.y), z: mm(partBaseMm(model, placement)) }
            : null;

          let footprintVecs: Vec2[] = [];
          try {
            footprintVecs = partFootprint(typeEl, part);
          } catch (error) {
            if (!(error instanceof FormulaError)) throw error;
            missing.push(`Part ${partId} geometry formula could not be evaluated for its footprint.`);
          }

          const fpM2 = footprintVecs.length >= 3 ? areaMm2(footprintVecs) / 1e6 : 0;
          const footprintArea = fpM2 > 1e-6 ? m2(fpM2) : null;
          if (footprintArea) {
            equipmentFootprintM2 += footprintArea.value;
            equipmentFootprintCount += 1;
          } else {
            missing.push(`Part ${partId} has no usable plan footprint from its geometry.`);
          }

          const onRoofPlan = roofRead.record && footprintVecs.length >= 3
            ? footprintPositionOnRoof(footprintVecs, roofRead.record)
            : "unknown";
          if (onRoofPlan === "outside") missing.push(`Part ${partId} footprint lies outside roof ${roofRead.receipt.id}.`);
          else if (onRoofPlan === "partial") missing.push(`Part ${partId} footprint extends past the edge of roof ${roofRead.receipt.id}.`);
          else if (onRoofPlan === "over_opening") missing.push(`Part ${partId} footprint overlaps an opening in roof ${roofRead.receipt.id}.`);

          let roofSurfaceZ: HandoffValue<"length"> | null = null;
          if (roofRead.record && hasLevel) {
            const face = roofFaceAt(roofRead.record, model.elements, placement.position);
            if (face && Number.isFinite(face.top)) roofSurfaceZ = mm(face.top);
          }

          modeled = {
            partId,
            state: "read",
            mark: part.mark ?? null,
            typeId: part.typeId,
            typeName: def.typeName,
            levelId: hasLevel ? placement.levelId : null,
            hostElementId,
            at,
            roofSurfaceZ,
            footprint: footprintVecs.map((p) => ({ x: mm(p.x), y: mm(p.y) })),
            footprintArea,
            onRoofPlan,
            curbParam,
            mass: modeledMass,
            weight: modeledWeight,
            untypedWeightParams,
            electricalConnectors,
            mca,
            mocp,
          };
        }
      }
    }

    // Supplied mass (kg) & weight (kN), kept strictly separate.
    let suppliedMass: RoofInterfaceSuppliedQuantity<"mass"> | null = null;
    if (inst.mass) {
      const source = handoffSourceReceipt(model, inst.mass.source);
      const val = typedPositive(inst.mass.value, "mass", "kg");
      const evidenced = val !== undefined && source.status === "pinned";
      suppliedMass = { value: val ?? null, source, evidenced };
      if (!val) missing.push(`Installation "${inst.id}" supplied mass isn't a positive mass measure.`);
      else if (source.status !== "pinned") missing.push(`Installation "${inst.id}" mass source pin is ${source.status}, so it isn't evidenced.`);
      if (evidenced && val) {
        if (modeled.mass && Math.abs(modeled.mass.value - val.value) > 1e-4) {
          missing.push(`Installation "${inst.id}" supplied mass (${val.value} kg) disagrees with modeled mass (${modeled.mass.value} kg).`);
        } else {
          evidencedMassKg += val.value;
          evidencedMassRows += 1;
        }
      }
    }

    let suppliedWeight: RoofInterfaceSuppliedQuantity<"force"> | null = null;
    if (inst.weight) {
      const source = handoffSourceReceipt(model, inst.weight.source);
      const val = typedPositive(inst.weight.value, "force", "kN");
      const evidenced = val !== undefined && source.status === "pinned";
      suppliedWeight = { value: val ?? null, source, evidenced };
      if (!val) missing.push(`Installation "${inst.id}" supplied weight isn't a positive force measure.`);
      else if (source.status !== "pinned") missing.push(`Installation "${inst.id}" weight source pin is ${source.status}, so it isn't evidenced.`);
      if (evidenced && val) {
        if (modeled.weight && Math.abs(modeled.weight.value - val.value) > 1e-4) {
          missing.push(`Installation "${inst.id}" supplied weight (${val.value} kN) disagrees with modeled weight (${modeled.weight.value} kN).`);
        } else {
          evidencedWeightKn += val.value;
          evidencedWeightRows += 1;
        }
      }
    }

    if (!inst.mass && !inst.weight) {
      if (modeled.untypedWeightParams.length > 0 && !modeled.mass && !modeled.weight) {
        missing.push(`No pinned mass or weight was supplied for "${inst.id}"; modeled parameter ${modeled.untypedWeightParams[0]?.name} has no unit binding and isn't treated as verified submittal weight.`);
      } else {
        missing.push(`No pinned equipment mass or weight was supplied for "${inst.id}".`);
      }
    }

    // Curb / penetration status.
    let suppliedCurb: RoofInterfaceInstallationReceipt["supplied"]["curb"] = null;
    if (inst.curb) {
      const source = inst.curb.source ? handoffSourceReceipt(model, inst.curb.source) : null;
      const stated = inst.curb.stated?.trim() || null;
      const openingIndex = inst.curb.openingIndex ?? null;
      const openingMatchesModel = openingIndex === null ? null
        : roofRead.record ? openingIndex >= 0 && openingIndex < (roofRead.record.holes?.length ?? 0) : false;
      if (openingIndex !== null && !openingMatchesModel) {
        missing.push(`Installation "${inst.id}" curb references roof opening index ${openingIndex}, which isn't in roof ${roofRead.receipt.id}.`);
      }
      if (!source) missing.push(`No source pin was supplied for "${inst.id}" curb/penetration detail.`);
      else if (source.status !== "pinned") missing.push(`Installation "${inst.id}" curb source pin is ${source.status}.`);
      const evidenced = (stated !== null || openingMatchesModel === true) && source?.status === "pinned" && openingMatchesModel !== false;
      suppliedCurb = { stated, openingIndex, openingMatchesModel, source, evidenced };
    } else {
      missing.push(`No curb or roof penetration detail/source was supplied for "${inst.id}".`);
    }

    // Power / service basis.
    let suppliedPower: RoofInterfaceInstallationReceipt["supplied"]["powerBasis"] = null;
    if (inst.powerBasis) {
      const source = inst.powerBasis.source ? handoffSourceReceipt(model, inst.powerBasis.source) : null;
      const evidenced = source?.status === "pinned";
      if (!source) missing.push(`No source pin was supplied for "${inst.id}" power basis.`);
      else if (source.status !== "pinned") missing.push(`Installation "${inst.id}" power basis source pin is ${source.status}.`);
      suppliedPower = { note: inst.powerBasis.note.trim(), source, evidenced };
    } else if (modeled.electricalConnectors.length === 0 && modeled.mca === null && modeled.mocp === null) {
      missing.push(`No electrical service basis or modeled electrical connector was found for "${inst.id}".`);
    }

    const rowState = missing.length ? "unverified" as const : "ready_for_review" as const;
    if (rowState === "ready_for_review") readyForReviewCount += 1;
    else unverifiedCount += 1;
    if (missing.length) topMissing.push(...missing);

    return {
      id: inst.id.trim(),
      label: inst.label.trim(),
      state: rowState,
      modeled,
      supplied: { curb: suppliedCurb, mass: suppliedMass, weight: suppliedWeight, powerBasis: suppliedPower },
      missing,
    };
  });

  if (!Number.isFinite(reservedAreaM2) || !Number.isFinite(equipmentFootprintM2) || !Number.isFinite(evidencedMassKg) || !Number.isFinite(evidencedWeightKn)) {
    throw new Error("A roof interface summary total overflowed. Check the supplied values and units.");
  }

  const summary: RoofInterfaceSummary = {
    netRoofPlanArea: roofRead.receipt.netPlanArea,
    reservedPlanArea: m2(reservedAreaM2),
    reservationCount: reservations.length,
    evidencedReservationCount,
    equipmentFootprintArea: m2(equipmentFootprintM2),
    equipmentFootprintCount,
    installationCount: installations.length,
    evidencedMassTotal: evidencedMassRows > 0 ? { kind: "mass", unit: "kg", value: Math.round(evidencedMassKg * 1e4) / 1e4 } : null,
    evidencedMassRows,
    evidencedWeightTotal: evidencedWeightRows > 0 ? { kind: "force", unit: "kN", value: Math.round(evidencedWeightKn * 1e4) / 1e4 } : null,
    evidencedWeightRows,
    readyForReviewCount,
    unverifiedCount,
  };

  const state = topMissing.length ? "unverified" as const : "ready_for_review" as const;
  const payload = {
    schema: "roof-interface-handoff/1" as const,
    purpose: "interface_handoff_only" as const,
    snapshot: { modelId: model.modelId, revision: model.revision },
    roof: roofRead.receipt,
    reservations,
    installations,
    summary,
    state,
    missing: topMissing,
  };
  const digest = `sha256:${sha256HexOf(canonicalJson(payload))}`;
  return { ...payload, digest };
}
