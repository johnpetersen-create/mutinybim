// SPDX-License-Identifier: Apache-2.0
import {
  canonicalJson,
  elementsOfKind,
  handoffSourceReceipt,
  handoffValue,
  isLiveElement,
  isReadonlyArray,
  levelOf,
  modelToShared,
  sha256HexOf,
  SITE_ID,
  type BimElement,
  type HandoffSnapshot,
  type HandoffSourcePin,
  type HandoffSourceReceipt,
  type HandoffValue,
  type ModelState,
  type SiteElement,
  type Vec2,
} from "@permitzip/bim-kernel";
import { type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import {
  allAnchorFindings,
  ANCHOR_ASSEMBLY_CLASS,
  ANCHOR_KEYS,
  readAnchorAssembly,
  rodProjectionMm,
  type RodPattern,
} from "./anchorage";
import { footingFootprintMm2, footingTopMm, statedFootingThicknessMm } from "./bodies";
import { sectionNameOf } from "./frame";
import { STRUCT_STEM_WALL_CLASS, STRUCT_WALL_CLASS } from "./stem-walls";

/**
 * A read-only pad, anchor & foundation interface handoff (#2348).
 *
 * Reads selected modeled foundations (pad footings, strip footings, foundation
 * walls, pedestals, pile caps) with their level, local position, dimensions,
 * bearing footprint, supported columns, and modeled anchor assemblies; reports
 * site coordinates ONLY when the saved `site` record names both its CRS and
 * vertical datum; checks declared anchor offsets and supplied reactions (with
 * signs preserved, never flipped or assumed) against saved source pins; and
 * lists geotechnical/structural basis gaps without inventing soil bearing
 * capacity or anchor ratings. Not a foundation or anchor design check.
 */

export type FoundationBasisKind = "geotechnical" | "structural" | "survey" | "other";

export interface FoundationOffsetPoint {
  readonly x: Measure;
  readonly y: Measure;
}

export interface FoundationAnchorRefInput {
  readonly id: string;
  /** Foundation element ID this anchor reference belongs to (must appear in `pads`). */
  readonly padId: string;
  /** Optional modeled anchor assembly element ID (`struct.anchor_assembly`) in the saved model. */
  readonly assemblyId?: string;
  /** Optional declared anchor rod offsets from the pad's center in local plan coordinates (signs kept). */
  readonly offsets?: readonly FoundationOffsetPoint[];
  /** Optional saved source pin for the anchor layout / bolt schedule. */
  readonly source?: HandoffSourcePin;
}

export interface FoundationReactionInput {
  readonly id: string;
  /** Foundation element ID this reaction applies to (must appear in `pads`). */
  readonly padId: string;
  /** Load case or combination label as stated (e.g. "Service D+L", "1.2D + 1.6L"). */
  readonly loadCase: string;
  /** Sign convention in words as stated (e.g. "positive vertical downward, +X east, +Y north"). */
  readonly signConvention: string;
  /** Vertical force (sign preserved: positive/negative/zero). */
  readonly vertical?: Measure;
  /** Horizontal shear along X (sign preserved). */
  readonly shearX?: Measure;
  /** Horizontal shear along Y (sign preserved). */
  readonly shearY?: Measure;
  /** Moment about X (sign preserved). */
  readonly momentX?: Measure;
  /** Moment about Y (sign preserved). */
  readonly momentY?: Measure;
  /** Saved source pin for these reaction values. */
  readonly source: HandoffSourcePin;
}

export interface FoundationBasisInput {
  readonly id: string;
  readonly kind: FoundationBasisKind;
  readonly description: string;
  readonly source?: HandoffSourcePin;
}

export interface FoundationHandoffInput {
  /** Foundation element IDs in scope (pad footings, strip footings, foundation walls, pedestals; 1 to 50). */
  readonly pads: readonly string[];
  /** Anchor references on the listed pads (up to 50). */
  readonly anchors?: readonly FoundationAnchorRefInput[];
  /** Supplied reactions on the listed pads, with signs kept (up to 60). */
  readonly reactions?: readonly FoundationReactionInput[];
  /** Geotechnical, structural or survey basis inputs (up to 20). */
  readonly basisInputs?: readonly FoundationBasisInput[];
}

export interface FoundationSiteReceipt {
  readonly state: "defined" | "incomplete" | "absent";
  readonly crsCode: string | null;
  readonly crsLabel: string | null;
  readonly horizontalDatum: string | null;
  readonly verticalDatum: string | null;
  readonly linearUnit: string | null;
  readonly trueNorthDeg: number | null;
  readonly coordinatesIncluded: boolean;
}

export interface FoundationSupportedMemberReceipt {
  readonly id: string;
  readonly kind: string | null;
  readonly mark: string | null;
  readonly section: string | null;
}

export interface FoundationModeledAnchorAssemblyReceipt {
  readonly id: string;
  readonly mark: string | null;
  readonly plateWidth: HandoffValue<"length"> | null;
  readonly plateDepth: HandoffValue<"length"> | null;
  readonly plateThickness: HandoffValue<"length"> | null;
  readonly rodDiameter: HandoffValue<"length"> | null;
  readonly rodLength: HandoffValue<"length"> | null;
  readonly rodEmbedment: HandoffValue<"length"> | null;
  readonly rodProjection: HandoffValue<"length"> | null;
  readonly rodCount: number;
  readonly pattern: RodPattern | null;
  /** Rod centers as local offsets from the foundation pad's center in plan (mm, signs kept). */
  readonly rodOffsetsFromPad: readonly { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[];
  readonly columnId: string | null;
  readonly plateMaterial: string | null;
  readonly rodMaterial: string | null;
  readonly geometryFindings: readonly string[];
}

export interface FoundationPadReceipt {
  readonly id: string;
  readonly state: "read" | "not_in_model" | "not_a_foundation";
  readonly readiness: "ready_for_review" | "unverified";
  readonly mark: string | null;
  readonly kind: string | null;
  readonly classId: string | null;
  readonly typeId: string | null;
  readonly levelId: string | null;
  readonly levelElevation: HandoffValue<"length"> | null;
  readonly localPosition: {
    readonly x: HandoffValue<"length">;
    readonly y: HandoffValue<"length">;
    readonly zTop: HandoffValue<"length">;
  } | null;
  readonly rotationDeg: number | null;
  /** Site coordinates ONLY when the saved site record names both its CRS and vertical datum; null otherwise. */
  readonly sitePosition: {
    readonly eastWest: HandoffValue<"length">;
    readonly northSouth: HandoffValue<"length">;
    readonly elevation: HandoffValue<"length">;
  } | null;
  readonly dimensions: {
    readonly width: HandoffValue<"length"> | null;
    readonly depth: HandoffValue<"length"> | null;
    readonly thickness: HandoffValue<"length"> | null;
    readonly bearingArea: HandoffValue<"area"> | null;
  };
  readonly supportedMembers: readonly FoundationSupportedMemberReceipt[];
  readonly modeledAnchorAssemblies: readonly FoundationModeledAnchorAssemblyReceipt[];
  readonly missing: readonly string[];
}

export interface FoundationAnchorRefReceipt {
  readonly id: string;
  readonly padId: string;
  readonly assemblyId: string | null;
  readonly assemblyState: "not_named" | "matched_pad" | "other_support" | "not_in_model" | "not_anchor_assembly";
  readonly declaredOffsets: readonly { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[] | null;
  readonly source: HandoffSourceReceipt | null;
  readonly evidenced: boolean;
  readonly missing: readonly string[];
}

export interface FoundationReactionReceipt {
  readonly id: string;
  readonly padId: string;
  readonly loadCase: string;
  readonly signConvention: string;
  /** Signed forces (kN) and moments (kN·m); signs are kept exactly as supplied. */
  readonly values: {
    readonly vertical?: HandoffValue<"force">;
    readonly shearX?: HandoffValue<"force">;
    readonly shearY?: HandoffValue<"force">;
    readonly momentX?: HandoffValue<"moment">;
    readonly momentY?: HandoffValue<"moment">;
  };
  readonly source: HandoffSourceReceipt;
  readonly evidenced: boolean;
  readonly missing: readonly string[];
}

export interface FoundationBasisReceipt {
  readonly id: string;
  readonly kind: FoundationBasisKind;
  readonly description: string;
  readonly source: HandoffSourceReceipt | null;
  readonly status: "supplied" | "outstanding";
}

export interface FoundationHandoffSummary {
  readonly padCount: number;
  readonly readPadCount: number;
  readonly modeledAnchorAssemblyCount: number;
  readonly declaredAnchorRefCount: number;
  readonly reactionCount: number;
  readonly evidencedReactionCount: number;
  readonly totalBearingArea: HandoffValue<"area"> | null;
  readonly siteCoordinatesIncluded: boolean;
  readonly readyForReviewCount: number;
  readonly unverifiedCount: number;
}

export interface FoundationHandoffReport {
  readonly schema: "foundation-handoff/1";
  readonly purpose: "foundation_handoff_only";
  readonly snapshot: HandoffSnapshot;
  readonly site: FoundationSiteReceipt;
  readonly pads: readonly FoundationPadReceipt[];
  readonly anchors: readonly FoundationAnchorRefReceipt[];
  readonly reactions: readonly FoundationReactionReceipt[];
  readonly basisInputs: readonly FoundationBasisReceipt[];
  readonly summary: FoundationHandoffSummary;
  readonly state: "unverified" | "ready_for_review";
  readonly missing: readonly string[];
  readonly digest: string;
}

export const FOUNDATION_HANDOFF_MAX_PADS = 50;
export const FOUNDATION_HANDOFF_MAX_ANCHORS = 50;
export const FOUNDATION_HANDOFF_MAX_REACTIONS = 60;
export const FOUNDATION_HANDOFF_MAX_BASIS = 20;
export const FOUNDATION_HANDOFF_MAX_OFFSETS = 60;

const BASIS_KINDS: ReadonlySet<string> = new Set<FoundationBasisKind>(["geotechnical", "structural", "survey", "other"]);
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value: Math.round(value * 1000) / 1000 });
const m2 = (value: number): HandoffValue<"area"> => ({ kind: "area", unit: "m2", value: Math.round(value * 1e6) / 1e6 });
const posNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const strVal = (el: BimElement, key: string): string | null => {
  const v = (el as { values?: Readonly<Record<string, unknown>> }).values?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

function typedSigned<K extends Kind>(value: Measure | undefined, kind: K, unit: UnitCode): HandoffValue<K> | undefined {
  if (!value || typeof value !== "object" || "unit" in value || "units" in value) return undefined;
  const parsed = handoffValue(value, kind, unit);
  if (!parsed || !Number.isFinite(parsed.value)) return undefined;
  return { kind, unit, value: Math.round(parsed.value * 1e6) / 1e6 };
}

function isFoundationElement(el: BimElement): boolean {
  if (el.kind === "component") {
    const cat = (el as { category?: string }).category;
    const cls = (el as { classId?: string }).classId ?? "";
    return cat === "footing" || cls.startsWith("struct.footing") || cls.startsWith("struct.pile") || cls.startsWith("struct.pedestal");
  }
  if (el.kind === "wall") {
    const cls = (el as { classId?: string }).classId ?? "";
    const cat = (el as { category?: string }).category ?? "";
    return cls === STRUCT_STEM_WALL_CLASS || cls === STRUCT_WALL_CLASS || cat === "foundation";
  }
  return false;
}

function readSite(model: ModelState): { readonly siteEl: SiteElement | null; readonly receipt: FoundationSiteReceipt; readonly missing: string[] } {
  const raw = Object.hasOwn(model.elements, SITE_ID) ? model.elements[SITE_ID] : undefined;
  if (!isLiveElement(raw) || raw.kind !== "site") {
    return {
      siteEl: null,
      receipt: {
        state: "absent",
        crsCode: null,
        crsLabel: null,
        horizontalDatum: null,
        verticalDatum: null,
        linearUnit: null,
        trueNorthDeg: null,
        coordinatesIncluded: false,
      },
      missing: ["No saved site record exists in the model; site coordinates are withheld."],
    };
  }
  const crs = raw.crs;
  const crsCode = crs?.crsCode?.trim() || null;
  const crsLabel = crs?.crsLabel?.trim() || null;
  const horizontalDatum = crs?.horizontalDatum?.trim() || null;
  const verticalDatum = crs?.verticalDatum?.trim() || null;
  const linearUnit = crs?.linearUnit ?? null;
  const hasCrs = crsCode !== null || crsLabel !== null;
  const hasVerticalDatum = verticalDatum !== null;
  const defined = hasCrs && hasVerticalDatum;
  const missing: string[] = [];
  if (!defined) {
    const lacks: string[] = [];
    if (!hasCrs) lacks.push("a CRS");
    if (!hasVerticalDatum) lacks.push("a vertical datum");
    missing.push(`Saved site record does not name ${lacks.join(" and ")}; site coordinates are withheld.`);
  }
  return {
    siteEl: defined ? raw : null,
    receipt: {
      state: defined ? "defined" : "incomplete",
      crsCode,
      crsLabel,
      horizontalDatum,
      verticalDatum,
      linearUnit,
      trueNorthDeg: Number.isFinite(raw.trueNorthDeg) ? raw.trueNorthDeg : null,
      coordinatesIncluded: defined,
    },
    missing,
  };
}

function rodOffsetInPadPlan(assemblyCenter: Vec2, assemblyRotDeg: number, rod: Vec2, padCenter: Vec2): { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> } {
  const rad = (assemblyRotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const wx = assemblyCenter.x + rod.x * cos - rod.y * sin;
  const wy = assemblyCenter.y + rod.x * sin + rod.y * cos;
  return { x: mm(wx - padCenter.x), y: mm(wy - padCenter.y) };
}

function buildAssemblyReceipt(
  el: BimElement,
  model: ModelState,
  padCenter: Vec2 | null,
): FoundationModeledAnchorAssemblyReceipt | null {
  const a = readAnchorAssembly(el);
  if (!a) return null;
  const proj = rodProjectionMm(a);
  const base = padCenter ?? a.center;
  const rodOffsetsFromPad = (a.rods ?? []).map((r) => rodOffsetInPadPlan(a.center, a.rotationDeg, r, base));
  const findings = allAnchorFindings(el, model.elements).map((f) => `${f.severity}: ${f.message}`);
  return {
    id: el.id,
    mark: strVal(el, "mark"),
    plateWidth: posNum(a.plateWidthMm) ? mm(a.plateWidthMm) : null,
    plateDepth: posNum(a.plateDepthMm) ? mm(a.plateDepthMm) : null,
    plateThickness: posNum(a.plateThicknessMm) ? mm(a.plateThicknessMm) : null,
    rodDiameter: posNum(a.rodDiameterMm) ? mm(a.rodDiameterMm) : null,
    rodLength: posNum(a.rodLengthMm) ? mm(a.rodLengthMm) : null,
    rodEmbedment: posNum(a.rodEmbedmentMm) ? mm(a.rodEmbedmentMm) : null,
    rodProjection: proj !== null ? mm(proj) : null,
    rodCount: a.rods?.length ?? 0,
    pattern: a.pattern ?? null,
    rodOffsetsFromPad,
    columnId: a.columnId,
    plateMaterial: strVal(el, ANCHOR_KEYS.plateMaterial),
    rodMaterial: strVal(el, ANCHOR_KEYS.rodMaterial),
    geometryFindings: findings,
  };
}

/** Check input shape before reading the model. Returns a plain-word problem or null. */
export function foundationHandoffInputProblem(input: FoundationHandoffInput): string | null {
  if (!input || !isReadonlyArray(input.pads) || input.pads.length === 0 || input.pads.length > FOUNDATION_HANDOFF_MAX_PADS) {
    return `List 1 to ${FOUNDATION_HANDOFF_MAX_PADS} foundation element IDs in pads.`;
  }
  const padSet = new Set<string>();
  for (const id of input.pads) {
    if (!text(id)) return "Every foundation ID in pads must be non-empty text.";
    const trimmed = id.trim();
    if (padSet.has(trimmed)) return `Foundation "${trimmed}" is listed twice in pads.`;
    padSet.add(trimmed);
  }
  const anchors = input.anchors ?? [];
  if (!isReadonlyArray(anchors) || anchors.length > FOUNDATION_HANDOFF_MAX_ANCHORS) {
    return `List at most ${FOUNDATION_HANDOFF_MAX_ANCHORS} anchor references.`;
  }
  const anchorIds = new Set<string>();
  for (const a of anchors) {
    if (!a || !text(a.id) || !text(a.padId)) return "Give each anchor reference an ID and a padId.";
    if (anchorIds.has(a.id.trim())) return `Anchor reference "${a.id}" is listed twice.`;
    anchorIds.add(a.id.trim());
    if (!padSet.has(a.padId.trim())) return `Anchor reference "${a.id}" names pad "${a.padId}", which is not in pads.`;
    if (a.assemblyId !== undefined && !text(a.assemblyId)) return `Anchor reference "${a.id}" assemblyId must be non-empty text.`;
    if (a.assemblyId === undefined && a.offsets === undefined) {
      return `Anchor reference "${a.id}" must name an assemblyId, declared offsets, or both.`;
    }
    if (a.offsets !== undefined && (!isReadonlyArray(a.offsets) || a.offsets.length === 0 || a.offsets.length > FOUNDATION_HANDOFF_MAX_OFFSETS)) {
      return `Anchor reference "${a.id}" offsets must contain 1 to ${FOUNDATION_HANDOFF_MAX_OFFSETS} { x, y } points.`;
    }
  }
  const reactions = input.reactions ?? [];
  if (!isReadonlyArray(reactions) || reactions.length > FOUNDATION_HANDOFF_MAX_REACTIONS) {
    return `List at most ${FOUNDATION_HANDOFF_MAX_REACTIONS} reactions.`;
  }
  const reactionIds = new Set<string>();
  for (const r of reactions) {
    if (!r || !text(r.id) || !text(r.padId) || !text(r.loadCase) || !text(r.signConvention)) {
      return "Give each reaction an ID, padId, loadCase, and signConvention.";
    }
    if (reactionIds.has(r.id.trim())) return `Reaction "${r.id}" is listed twice.`;
    reactionIds.add(r.id.trim());
    if (!padSet.has(r.padId.trim())) return `Reaction "${r.id}" names pad "${r.padId}", which is not in pads.`;
  }
  const basis = input.basisInputs ?? [];
  if (!isReadonlyArray(basis) || basis.length > FOUNDATION_HANDOFF_MAX_BASIS) {
    return `List at most ${FOUNDATION_HANDOFF_MAX_BASIS} basis inputs.`;
  }
  const basisIds = new Set<string>();
  for (const b of basis) {
    if (!b || !text(b.id) || !text(b.description) || !BASIS_KINDS.has(b.kind)) {
      return "Give each basis input an ID, a valid kind (geotechnical, structural, survey, other), and a description.";
    }
    if (basisIds.has(b.id.trim())) return `Basis input "${b.id}" is listed twice.`;
    basisIds.add(b.id.trim());
  }
  return null;
}

/** Read the pad, anchor & foundation handoff on a saved model. Call `foundationHandoffInputProblem` first. */
export function foundationHandoffReport(model: ModelState, input: FoundationHandoffInput): FoundationHandoffReport {
  const siteRead = readSite(model);
  const topMissing: string[] = [...siteRead.missing];

  // Single O(C) index of modeled anchor assemblies keyed by their supporting element ID.
  const assembliesBySupport = new Map<string, BimElement[]>();
  for (const comp of elementsOfKind(model.elements, "component")) {
    if (!isLiveElement(comp)) continue;
    const parsed = readAnchorAssembly(comp);
    if (!parsed?.supportId) continue;
    const list = assembliesBySupport.get(parsed.supportId);
    if (list) list.push(comp);
    else assembliesBySupport.set(parsed.supportId, [comp]);
  }

  // Evaluate declared anchor references first so per-pad readiness knows whether each pad has evidenced anchors.
  const anchors: FoundationAnchorRefReceipt[] = (input.anchors ?? []).map((a) => {
    const missing: string[] = [];
    const padId = a.padId.trim();
    const assemblyId = a.assemblyId?.trim() ?? null;
    let assemblyState: FoundationAnchorRefReceipt["assemblyState"] = "not_named";
    if (assemblyId !== null) {
      const raw = Object.hasOwn(model.elements, assemblyId) ? model.elements[assemblyId] : undefined;
      if (!isLiveElement(raw)) {
        assemblyState = "not_in_model";
        missing.push(`Anchor reference "${a.id}" names assembly ${assemblyId}, which isn't in the model.`);
      } else {
        const parsed = readAnchorAssembly(raw);
        if (!parsed) {
          assemblyState = "not_anchor_assembly";
          missing.push(`Element ${assemblyId} isn't an anchor assembly (${ANCHOR_ASSEMBLY_CLASS}).`);
        } else if (parsed.supportId !== padId) {
          assemblyState = "other_support";
          missing.push(`Anchor assembly ${assemblyId} references support ${parsed.supportId ?? "none"}, not ${padId}.`);
        } else {
          assemblyState = "matched_pad";
        }
      }
    }

    let declaredOffsets: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[] | null = null;
    if (a.offsets !== undefined) {
      const out: { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> }[] = [];
      let ok = true;
      for (const pt of a.offsets) {
        const x = typedSigned(pt?.x, "length", "mm");
        const y = typedSigned(pt?.y, "length", "mm");
        if (!x || !y || Math.abs(x.value) > 1e6 || Math.abs(y.value) > 1e6) { ok = false; break; }
        out.push({ x, y });
      }
      if (!ok) missing.push(`Anchor reference "${a.id}" has an unusable offset coordinate (use finite length measures).`);
      else declaredOffsets = out;
    }

    const source = a.source ? handoffSourceReceipt(model, a.source) : null;
    if (a.offsets !== undefined) {
      if (!source) missing.push(`No source pin was supplied for declared anchor offsets on "${a.id}".`);
      else if (source.status !== "pinned") missing.push(`Anchor reference "${a.id}" source pin is ${source.status}.`);
    } else if (source && source.status !== "pinned") {
      missing.push(`Anchor reference "${a.id}" source pin is ${source.status}.`);
    }

    const evidenced = missing.length === 0 && (assemblyState === "matched_pad" || (declaredOffsets !== null && source?.status === "pinned"));
    if (missing.length) topMissing.push(...missing);
    return { id: a.id.trim(), padId, assemblyId, assemblyState, declaredOffsets, source, evidenced, missing };
  });

  // Evaluate supplied reactions (preserving sign!).
  let evidencedReactionCount = 0;
  const reactions: FoundationReactionReceipt[] = (input.reactions ?? []).map((r) => {
    const missing: string[] = [];
    const source = handoffSourceReceipt(model, r.source);
    const values: {
      vertical?: HandoffValue<"force">;
      shearX?: HandoffValue<"force">;
      shearY?: HandoffValue<"force">;
      momentX?: HandoffValue<"moment">;
      momentY?: HandoffValue<"moment">;
    } = {};

    const forceFields = [["vertical", r.vertical], ["shearX", r.shearX], ["shearY", r.shearY]] as const;
    for (const [name, raw] of forceFields) {
      if (raw === undefined) continue;
      const parsed = typedSigned(raw, "force", "kN");
      if (!parsed) missing.push(`Reaction "${r.id}" ${name} isn't a finite force measure.`);
      else values[name] = parsed;
    }
    const momentFields = [["momentX", r.momentX], ["momentY", r.momentY]] as const;
    for (const [name, raw] of momentFields) {
      if (raw === undefined) continue;
      const parsed = typedSigned(raw, "moment", "kN.m");
      if (!parsed) missing.push(`Reaction "${r.id}" ${name} isn't a finite moment measure.`);
      else values[name] = parsed;
    }
    if (Object.keys(values).length === 0) {
      missing.push(`Reaction "${r.id}" supplies no usable force or moment component.`);
    }
    if (source.status !== "pinned") {
      missing.push(`Reaction "${r.id}" source pin is ${source.status}, so its values aren't evidenced.`);
    }
    const evidenced = missing.length === 0 && Object.keys(values).length > 0 && source.status === "pinned";
    if (evidenced) evidencedReactionCount += 1;
    if (missing.length) topMissing.push(...missing);
    return {
      id: r.id.trim(),
      padId: r.padId.trim(),
      loadCase: r.loadCase.trim(),
      signConvention: r.signConvention.trim(),
      values,
      source,
      evidenced,
      missing,
    };
  });

  // Evaluate basis inputs (geotechnical / structural / survey).
  const basisInputs: FoundationBasisReceipt[] = (input.basisInputs ?? []).map((b) => {
    const source = b.source ? handoffSourceReceipt(model, b.source) : null;
    const status = source?.status === "pinned" ? "supplied" as const : "outstanding" as const;
    return { id: b.id.trim(), kind: b.kind, description: b.description.trim(), source, status };
  });
  const openBasis = basisInputs.filter((b) => b.status === "outstanding").map((b) => b.id);
  if (openBasis.length) topMissing.push(`Outstanding basis inputs: ${openBasis.join(", ")}.`);
  if (!basisInputs.some((b) => b.kind === "geotechnical" && b.status === "supplied")) {
    topMissing.push("No pinned geotechnical basis was supplied (soil bearing capacity is not assumed).");
  }

  let readPadCount = 0;
  let modeledAnchorAssemblyCount = 0;
  let totalBearingAreaM2 = 0;
  let bearingAreaCount = 0;
  let readyForReviewCount = 0;
  let unverifiedCount = 0;

  const pads: FoundationPadReceipt[] = input.pads.map((rawId) => {
    const id = rawId.trim();
    const missing: string[] = [];
    const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    if (!isLiveElement(el)) {
      missing.push(`Foundation ${id} isn't in the model.`);
      unverifiedCount += 1;
      topMissing.push(...missing);
      return {
        id,
        state: "not_in_model",
        readiness: "unverified",
        mark: null,
        kind: null,
        classId: null,
        typeId: null,
        levelId: null,
        levelElevation: null,
        localPosition: null,
        rotationDeg: null,
        sitePosition: null,
        dimensions: { width: null, depth: null, thickness: null, bearingArea: null },
        supportedMembers: [],
        modeledAnchorAssemblies: [],
        missing,
      };
    }
    if (!isFoundationElement(el)) {
      missing.push(`Element ${id} (${el.kind}) isn't a modeled foundation element.`);
      unverifiedCount += 1;
      topMissing.push(...missing);
      return {
        id,
        state: "not_a_foundation",
        readiness: "unverified",
        mark: strVal(el, "mark"),
        kind: el.kind,
        classId: "classId" in el && typeof el.classId === "string" ? el.classId : null,
        typeId: "typeId" in el && typeof el.typeId === "string" ? el.typeId : null,
        levelId: null,
        levelElevation: null,
        localPosition: null,
        rotationDeg: null,
        sitePosition: null,
        dimensions: { width: null, depth: null, thickness: null, bearingArea: null },
        supportedMembers: [],
        modeledAnchorAssemblies: [],
        missing,
      };
    }

    readPadCount += 1;
    const mark = strVal(el, "mark");
    const classId = "classId" in el && typeof el.classId === "string" ? el.classId : null;
    const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : null;

    let levelId: string | null = null;
    let levelElevation: HandoffValue<"length"> | null = null;
    let localPosition: FoundationPadReceipt["localPosition"] = null;
    let rotationDeg: number | null = null;
    let padCenter: Vec2 | null = null;
    let width: HandoffValue<"length"> | null = null;
    let depth: HandoffValue<"length"> | null = null;
    let thickness: HandoffValue<"length"> | null = null;
    let bearingArea: HandoffValue<"area"> | null = null;

    if (el.kind === "component") {
      const placement = el.placement?.kind === "point" ? el.placement : null;
      const lvl = levelOf(model.elements, el);
      if (lvl && isLiveElement(lvl) && Number.isFinite(lvl.elevationMm)) {
        levelId = lvl.id;
        levelElevation = mm(lvl.elevationMm);
      } else {
        missing.push(`Foundation ${id} is on level ${placement?.levelId ?? "unknown"}, which isn't in the model.`);
      }
      const zTop = footingTopMm(model.elements, el);
      padCenter = placement?.position ?? el.position;
      rotationDeg = Number.isFinite(el.rotationDeg) ? el.rotationDeg : 0;
      if (zTop !== null && padCenter && Number.isFinite(padCenter.x) && Number.isFinite(padCenter.y)) {
        localPosition = { x: mm(padCenter.x), y: mm(padCenter.y), zTop: mm(zTop) };
      } else if (levelId !== null) {
        missing.push(`Foundation ${id} has no usable point placement.`);
      }

      if (posNum(el.size?.x)) width = mm(el.size.x);
      if (posNum(el.size?.y)) depth = mm(el.size.y);
      const statedThick = statedFootingThicknessMm(model.elements, el);
      if (statedThick !== null && statedThick > 0) {
        thickness = mm(statedThick);
      } else {
        missing.push(`Foundation ${id} has no stated thickness on the element or its type.`);
      }
      const fpMm2 = footingFootprintMm2(el);
      if (fpMm2 !== null && fpMm2 > 0) {
        bearingArea = m2(fpMm2 / 1e6);
        totalBearingAreaM2 += bearingArea.value;
        bearingAreaCount += 1;
      } else {
        missing.push(`Foundation ${id} has no usable bearing footprint area.`);
      }
    } else if (el.kind === "wall") {
      const lvl = levelOf(model.elements, el);
      if (lvl && isLiveElement(lvl) && Number.isFinite(lvl.elevationMm)) {
        levelId = lvl.id;
        levelElevation = mm(lvl.elevationMm);
      } else {
        missing.push(`Foundation wall ${id} is on a level that isn't in the model.`);
      }
      const midX = (el.start.x + el.end.x) / 2;
      const midY = (el.start.y + el.end.y) / 2;
      padCenter = { x: midX, y: midY };
      const lenMm = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
      rotationDeg = Math.round(((Math.atan2(el.end.y - el.start.y, el.end.x - el.start.x) * 180) / Math.PI) * 1000) / 1000;
      if (levelElevation !== null && Number.isFinite(el.height)) {
        localPosition = { x: mm(midX), y: mm(midY), zTop: mm(levelElevation.value + el.height) };
      }
      if (lenMm > 0) width = mm(lenMm);
      if (posNum(el.thickness)) depth = mm(el.thickness);
      if (posNum(el.height)) thickness = mm(el.height);
      if (lenMm > 0 && posNum(el.thickness)) {
        bearingArea = m2((lenMm * el.thickness) / 1e6);
        totalBearingAreaM2 += bearingArea.value;
        bearingAreaCount += 1;
      }
    }

    // Site coordinates ONLY when saved site record names CRS + vertical datum.
    let sitePosition: FoundationPadReceipt["sitePosition"] = null;
    if (siteRead.siteEl && localPosition) {
      const shared = modelToShared(siteRead.siteEl, {
        x: localPosition.x.value,
        y: localPosition.y.value,
        z: localPosition.zTop.value,
      });
      sitePosition = {
        eastWest: mm(shared.eastWest),
        northSouth: mm(shared.northSouth),
        elevation: mm(shared.elevation),
      };
    }

    // Supported members recorded on the foundation (`supports`).
    const rawSupports = (el as { supports?: readonly string[] }).supports ?? [];
    const supportedMembers: FoundationSupportedMemberReceipt[] = rawSupports.map((sid) => {
      const target = Object.hasOwn(model.elements, sid) ? model.elements[sid] : undefined;
      if (!isLiveElement(target)) {
        missing.push(`Foundation ${id} records supported element ${sid}, which isn't in the model.`);
        return { id: sid, kind: null, mark: null, section: null };
      }
      return {
        id: target.id,
        kind: target.kind,
        mark: strVal(target, "mark"),
        section: sectionNameOf(model.elements, target),
      };
    });

    // Modeled anchor assemblies hosted on this pad.
    const modeledAnchorAssemblies: FoundationModeledAnchorAssemblyReceipt[] = [];
    for (const comp of assembliesBySupport.get(id) ?? []) {
      const receipt = buildAssemblyReceipt(comp, model, padCenter);
      if (!receipt) continue;
      modeledAnchorAssemblies.push(receipt);
      modeledAnchorAssemblyCount += 1;
      for (const finding of receipt.geometryFindings) {
        if (finding.startsWith("error:")) missing.push(`Anchor assembly ${receipt.id}: ${finding}`);
      }
    }

    const padEvidencedAnchors = anchors.filter((a) => a.padId === id && a.evidenced);
    if (modeledAnchorAssemblies.length === 0 && padEvidencedAnchors.length === 0) {
      missing.push(`Foundation ${id} has no modeled anchor assembly and no pinned anchor reference.`);
    }

    const padEvidencedReactions = reactions.filter((r) => r.padId === id && r.evidenced);
    if (padEvidencedReactions.length === 0) {
      missing.push(`Foundation ${id} has no pinned reaction supplied.`);
    }

    const readiness = missing.length === 0 && siteRead.receipt.coordinatesIncluded ? "ready_for_review" as const : "unverified" as const;
    if (readiness === "ready_for_review") readyForReviewCount += 1;
    else unverifiedCount += 1;
    if (missing.length) topMissing.push(...missing);

    return {
      id,
      state: "read",
      readiness,
      mark,
      kind: el.kind,
      classId,
      typeId,
      levelId,
      levelElevation,
      localPosition,
      rotationDeg,
      sitePosition,
      dimensions: { width, depth, thickness, bearingArea },
      supportedMembers,
      modeledAnchorAssemblies,
      missing,
    };
  });

  if (!Number.isFinite(totalBearingAreaM2)) {
    throw new Error("The total foundation bearing area overflowed. Check element dimensions.");
  }

  const summary: FoundationHandoffSummary = {
    padCount: pads.length,
    readPadCount,
    modeledAnchorAssemblyCount,
    declaredAnchorRefCount: anchors.length,
    reactionCount: reactions.length,
    evidencedReactionCount,
    totalBearingArea: bearingAreaCount > 0 ? m2(totalBearingAreaM2) : null,
    siteCoordinatesIncluded: siteRead.receipt.coordinatesIncluded,
    readyForReviewCount,
    unverifiedCount,
  };

  const state = topMissing.length ? "unverified" as const : "ready_for_review" as const;
  const payload = {
    schema: "foundation-handoff/1" as const,
    purpose: "foundation_handoff_only" as const,
    snapshot: { modelId: model.modelId, revision: model.revision },
    site: siteRead.receipt,
    pads,
    anchors,
    reactions,
    basisInputs,
    summary,
    state,
    missing: topMissing,
  };
  const digest = `sha256:${sha256HexOf(canonicalJson(payload))}`;
  return { ...payload, digest };
}
