import { FLOOR_WEIGHT_KEY, isOneWayFloor } from "./one-way-floor";
import { isSteelJoist } from "./steel-joist";
import { readFootingOutline } from "./footing-outline";
import { beamVerticalDepthMm, beamSizeComponents, elementsOfKind, kindsWrittenSince, memberSectionOutline, paramValue } from "@permitzip/bim-kernel";
import { elementPlacementOf, elementTypeValue } from "@permitzip/bim-pack/runtime";
import type { BimElement, ElementId, ModelState, PartInstance, PartTypeElement, Vec2 } from "@permitzip/bim-kernel/types";
import { fromCanonical, qty, STANDARD_GRAVITY, to, type Quantity } from "@permitzip/bim-units";
import { isPrecastSection, memberSectionNamed, sectionById, steelSectionNamed, type MemberSection, type SteelSection } from "./sections";
import { precastSectionById, withFlangeWidth } from "./sections-precast";
import { SECTION_DEFINITION_KEY } from "./sections-stated";

/**
 * The structural frame as the pack reads it from a model: beams and columns
 * placed along lines, pad footings and equipment at points, decks over areas.
 * Read once per elements record (every edit makes a new one) through the
 * kernel's kind index, never by scanning the record.
 *
 * Placement comes from the kernel's own reader (`elementPlacementOf`): the
 * flat fields are authoritative and the level falls back to the partition's
 * level name, so an older record with no stored placement still reads. An
 * element whose level can't be found is listed in `unplaced` and left out.
 */

/** Parameter keys the pack reads and writes. */
export const STRUCT_KEYS = {
  section: "struct.section",
  /** The dimensions of a wide flange the catalogue lacks, beside its name (`sections-stated.ts`). */
  sectionDefinition: SECTION_DEFINITION_KEY,
  /** Instance-level explicit support references for the beam's two ends. */
  startSupport: "struct.start_support",
  endSupport: "struct.end_support",
  /** A double tee's flange width, mm, where it isn't its section's nominal width. */
  flangeWidth: "struct.flange_width",
  /** A precast beam's blockouts: compact JSON in mm on the beam itself (`blockouts.ts`). */
  blockouts: "struct.blockouts",
  elasticModulus: "struct.elastic_modulus",
  /** A beam that states a serviceability limit (L/n, or an absolute length) has asked for its deflection. */
  relativeDeflectionLimit: "struct.serviceability.relative_deflection_limit",
  absoluteDeflectionLimit: "struct.serviceability.absolute_deflection_limit",
  /** Explicit member application and ceiling condition for policy-driven deflection checks (e.g. floor, roof_plaster). */
  serviceabilityApplication: "struct.serviceability.member_application",
  /** Explicit long-term creep factor Kcr for creep-aware deflection checks (0 permitted for steel). */
  serviceabilityCreepFactor: "struct.serviceability.creep_factor",
  occupancy: "struct.occupancy",
  /** The baseline Structural set's operating weight (bim-library parameter-sets.ts), stored on the part as `weight` in pounds. */
  operatingWeight: "struct.operating_weight",
  /** A foundation pedestal's height above its bottom, mm, and its plan shape (`rectangular` or `round`). */
  pedestalHeight: "struct.pedestal_height_mm",
  pedestalShape: "struct.pedestal_shape",
} as const;

/** Where `struct.operating_weight` is stored on a part (the baseline set's storage name), and its stored unit. */
export const OPERATING_WEIGHT_STORAGE = { name: "weight", unit: "lb" } as const;

/** Effective operating mass from the same stored aliases and parameter rules
 * for frame loads and equipment studies. Keep an invalid override unknown. */
export function equipmentOperatingMass(part: PartInstance, type: PartTypeElement | undefined): Quantity<"mass"> | null {
  const read = (key: string) => type ? paramValue(type.definition, part.values, key) : part.values[key];
  const raw = read(OPERATING_WEIGHT_STORAGE.name) ?? read("operating_weight") ?? read(STRUCT_KEYS.operatingWeight);
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? qty("mass", raw, OPERATING_WEIGHT_STORAGE.unit) : null;
}

/** A member's section at its stored flange width (a double tee cut down or cast wider), else as catalogued. */
function sectionAt(sec: MemberSection | null, flangeWidthMm: unknown): MemberSection | null {
  return sec ? withFlangeWidth(sec, flangeWidthMm) : null;
}

/** Retain the structural pack's public export. */
export { STANDARD_GRAVITY };

/** A side ledge on a carrier beam (e.g. an inverted tee or L-beam) that another beam's end can bear on. */
export interface BeamLedge {
  /** Transverse span of the ledge from the beam's centreline, mm (+ to its left looking from start to end). */
  readonly minMm: number;
  readonly maxMm: number;
  /** Half-width of the carrier's web bordering this ledge, mm. */
  readonly webHalfMm: number;
  /** Which side of the carrier the ledge projects to (+1 left/+x, -1 right/-x). */
  readonly side: 1 | -1;
  /** Height of the ledge's top bearing surface above the carrier's underside, mm. */
  readonly topAboveBottomMm: number;
}

const NO_LEDGES: readonly BeamLedge[] = Object.freeze([]);

export interface FrameBeam {
  readonly id: string;
  readonly label: string;
  readonly levelId: ElementId;
  readonly start: Vec2;
  readonly end: Vec2;
  /** Model elevation of each end (the placement's offsets above its level), mm. */
  readonly startZMm: number;
  readonly endZMm: number;
  readonly sectionName: string;
  readonly section: MemberSection | null;
  /** Explicit modulus of elasticity E read from the beam or its type (`struct.elastic_modulus`, ksi); null when absent (never defaulted). */
  readonly elasticModulus: Quantity<"stress"> | null;
  /** True when E was explicitly supplied but was not a finite positive number. */
  readonly invalidElasticModulus: boolean;
  /** True when the beam or its type states a deflection limit, so its deflection was asked for. Absent E alone is not a request. */
  readonly deflectionRequested: boolean;
  /** Its section's or own stated depth, mm; null when it states none. */
  readonly depthMm: number | null;
  /** How deep its plumb ends are, mm: the stated depth, or more where that depth is square to a sloped beam. */
  readonly verticalDepthMm: number | null;
  /** Its section's or own stated width, mm; null when it states none. */
  readonly widthMm: number | null;
  /** How far its underside is below `startZMm` and `endZMm`, mm: its vertical depth when it is placed by its top. Null when it states no depth. */
  readonly dropMm: number | null;
  /** Side bearing ledges on the section (inverted tees on both sides, L-beams on the left); empty when none. */
  readonly ledges: readonly BeamLedge[];
  /**
   * Half-width of the beam's solid web/body that can bear eccentrically on a column's side face, mm.
   * Null when no width is stated or for wide flanged deck units (double tees) whose thin flange cannot hang on a column face.
   */
  readonly faceBearingHalfWidthMm: number | null;
  /** Explicit receiving member id, stored on the beam instance; absent means no named girder support. */
  readonly startSupportId: string | null;
  readonly endSupportId: string | null;
  /** True when a present support reference is not a non-empty string. */
  readonly invalidStartSupport: boolean;
  readonly invalidEndSupport: boolean;
}

/** A column as a support: where it stands and what it reaches, without its section. */
export interface FrameSupportColumn {
  readonly id: string;
  readonly label: string;
  readonly levelId: ElementId;
  readonly position: Vec2;
  /** Half its larger plan size, mm: a beam end this close to its centre bears on it. */
  readonly radiusMm: number;
  /** Plan size across the column's local x and y axes, mm. */
  readonly sizeMm: Vec2;
  /** Plan rotation about its position, degrees. */
  readonly rotationDeg: number;
  readonly baseZMm: number;
  readonly topZMm: number;
  readonly topLevelId: ElementId | null;
}

export interface FrameColumn extends FrameSupportColumn {
  readonly sectionName: string;
  readonly section: MemberSection | null;
}

export interface FrameFooting {
  readonly id: string;
  readonly label: string;
  readonly levelId: ElementId;
  readonly position: Vec2;
  readonly size: Vec2;
  readonly rotationDeg: number;
  /** Top of footing, mm. For a pedestal, the top of the pedestal. */
  readonly topZMm: number;
  /** A stated polygon footprint (`struct.footing_outline`), in the footing's own frame; absent for a plain rectangle. */
  readonly outline?: readonly Vec2[];
  /**
   * Present on a foundation pedestal (`struct.pedestal`) only: its bottom, mm, and whether it is round.
   * A pedestal bears columns like a footing does and itself bears on the footing under its base.
   */
  readonly pedestal?: { readonly baseZMm: number; readonly round: boolean };
}

export interface FrameDeck {
  readonly id: string;
  readonly label: string;
  readonly levelId: ElementId;
  readonly outline: readonly Vec2[];
  readonly spanDirectionDeg: number;
  readonly useId: string | null;
  /** As entered, pounds per square foot; null where unstated. */
  readonly selfWeightPsf: number | null;
  readonly superimposedDeadPsf: number | null;
  readonly allowablePsf: number | null;
  readonly maxSpanMm: number | null;
  readonly capacitySource: string | null;
}

/** What a piece of equipment stands on: a beam at a station from its start, a slab or deck, or nothing the pack reads. */
export type EquipmentHost = { readonly kind: "line"; readonly elementId: string; readonly stationMm: number } | { readonly kind: "slab"; readonly elementId: string } | null;

export interface FrameEquipment {
  readonly id: string;
  readonly label: string;
  readonly levelId: ElementId;
  readonly position: Vec2;
  readonly host: EquipmentHost;
  /** Its operating weight as a load. Parts with none entered are not read. */
  readonly weight: Quantity<"force">;
}

export interface Frame {
  readonly beams: readonly FrameBeam[];
  readonly columns: readonly FrameColumn[];
  readonly footings: readonly FrameFooting[];
  readonly decks: readonly FrameDeck[];
  readonly equipment: readonly FrameEquipment[];
  readonly beamsByLevel: ReadonlyMap<ElementId, readonly FrameBeam[]>;
  readonly decksByLevel: ReadonlyMap<ElementId, readonly FrameDeck[]>;
  readonly byId: ReadonlyMap<string, FrameBeam | FrameColumn | FrameFooting | FrameDeck | FrameEquipment>;
  /** Structural elements left out because they have no placement with a level. */
  readonly unplaced: readonly string[];
}

type Elements = ModelState["elements"];

function levelElevation(elements: Elements, levelId: ElementId): number | null {
  const l = elements[levelId];
  return l?.kind === "level" ? l.elevationMm : null;
}

interface LevelRow {
  readonly id: ElementId;
  readonly elevationMm: number;
}

/** The level whose floor is the next one above `elevationMm`, or null. */
function levelAbove(levels: readonly LevelRow[], elevationMm: number): LevelRow | null {
  let best: LevelRow | null = null;
  for (const l of levels) if (l.elevationMm > elevationMm + 1 && (!best || l.elevationMm < best.elevationMm)) best = l;
  return best;
}

/** What a deck or its type states about its weight and capacity. */
function deckValues(elements: Elements, el: BimElement): Pick<FrameDeck, "selfWeightPsf" | "superimposedDeadPsf" | "allowablePsf" | "maxSpanMm" | "capacitySource"> {
  const number = (key: string): number | null => { const v = elementTypeValue(elements, el, key); return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null; };
  const source = elementTypeValue(elements, el, "struct.deck_capacity_source");
  return {
    selfWeightPsf: number(FLOOR_WEIGHT_KEY), superimposedDeadPsf: number("struct.deck_superimposed_dead"), allowablePsf: number("struct.deck_allowable_load"),
    maxSpanMm: number("struct.deck_max_span"), capacitySource: typeof source === "string" && source.trim() ? source.trim() : null,
  };
}

const textValue = (el: { readonly values?: Readonly<Record<string, unknown>> }, key: string): string | null => {
  const v = el.values?.[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

/** An explicit section wins even when unknown. Only an absent or blank value permits a legacy beam name. */
export function sectionNameOf(elements: Elements, el: BimElement): string | null {
  const value = elementTypeValue(elements, el, STRUCT_KEYS.section);
  // Stored values can be any scalar, even though new section choices must be text.
  if (value !== undefined && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (el.kind !== "beam") return null;
  const label = el.sectionName?.trim() || null;
  // On a plain rectangular beam a free label does not select a steel profile, and only classified precast members select a precast profile by free label.
  // Classified steel and validated outlines retain their legacy steel section names.
  if (label && ((!memberSectionOutline(el) && el.classId !== "struct.beam_steel" && sectionById(label)) || (el.classId !== "struct.beam_precast" && precastSectionById(label)))) return null;
  return label;
}

/** Tags and schedules identify rolled steel by size and other beams by piece mark. */
export function beamLabelOf(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "beam") return null;
  const section = el.classId === "struct.beam_steel" ? sectionNameOf(elements, el) : null;
  if (section) return section;
  const mark = elementTypeValue(elements, el, "mark");
  return typeof mark === "string" && mark.trim() ? mark.trim() : null;
}

/** The steel section a member is, by its own or its type's name and definition; null when it names none anybody knows. */
export function steelSectionOf(elements: Elements, el: BimElement): SteelSection | null {
  const name = sectionNameOf(elements, el);
  return name ? steelSectionNamed(name, elementTypeValue(elements, el, STRUCT_KEYS.sectionDefinition)) : null;
}

/** A beam's depth, mm, by its section or its own stated size; null when it states none. */
export function beamDepthMm(elements: Elements, el: Extract<BimElement, { kind: "beam" }>): number | null {
  if (memberSectionOutline(el)) return el.depthMm ?? null;
  const section = memberSectionOf(elements, el);
  if (section) return to(section.depth, "mm");
  // An unresolved steel section draws no body, so a size left from an earlier section is not its depth.
  return el.classId === "struct.beam_steel" ? null : (beamSizeComponents(elements, el).depthMm ?? null);
}

/** What another member can rest on or hang from: a beam's line, and the size of the body round it. */
export type BeamBody = Pick<FrameBeam, "id" | "start" | "end" | "startZMm" | "endZMm" | "depthMm" | "verticalDepthMm" | "widthMm" | "dropMm" | "ledges" | "faceBearingHalfWidthMm">;

/** What choosing the support for a beam's end reads: its body, its name and level, and the girders it names. */
export type LinkedBeam = BeamBody & Pick<FrameBeam, "label" | "levelId" | "startSupportId" | "endSupportId" | "invalidStartSupport" | "invalidEndSupport">;

export function linkedBeamOf(elements: Elements, b: Extract<BimElement, { kind: "beam" }>, p: Parameters<typeof beamBodyOf>[2] & { readonly levelId: ElementId }, z0: number): LinkedBeam {
  const startRaw = b.values?.[STRUCT_KEYS.startSupport];
  const endRaw = b.values?.[STRUCT_KEYS.endSupport];
  const supportId = (v: unknown): string | null => typeof v === "string" && v.trim() ? v.trim() : null;
  return {
    ...beamBodyOf(elements, b, p, z0),
    label: nameOf(b, b.id),
    levelId: p.levelId,
    startSupportId: supportId(startRaw),
    endSupportId: supportId(endRaw),
    invalidStartSupport: startRaw !== undefined && startRaw !== null && typeof startRaw !== "string",
    invalidEndSupport: endRaw !== undefined && endRaw !== null && typeof endRaw !== "string",
  };
}

/** A placed beam's body, `z0` its level's elevation. */
export function beamBodyOf(elements: Elements, b: Extract<BimElement, { kind: "beam" }>, p: { readonly startOffsetMm: number; readonly endOffsetMm: number; readonly vertical: "top" | "center" | "bottom" }, z0: number): BeamBody {
  const depthMm = beamDepthMm(elements, b);
  const verticalDepthMm = depthMm === null ? null : beamVerticalDepthMm(b, depthMm);
  const section = memberSectionOutline(b) ? null : memberSectionOf(elements, b);
  const widthMm = section ? to(isPrecastSection(section) ? section.width : section.flangeWidth, "mm") : (beamSizeComponents(elements, b).widthMm ?? null);
  let ledges: readonly BeamLedge[] = NO_LEDGES;
  let faceBearingHalfWidthMm: number | null = widthMm !== null ? widthMm / 2 : null;
  if (section && isPrecastSection(section)) {
    if (section.family === "double_tee") {
      faceBearingHalfWidthMm = null;
    } else if (section.webWidth !== undefined) {
      const webHalfMm = to(section.webWidth, "mm") / 2;
      faceBearingHalfWidthMm = webHalfMm;
      if (section.ledgeWidth !== undefined && section.ledgeHeight !== undefined) {
        const ledgeW = to(section.ledgeWidth, "mm");
        const topAboveBottomMm = to(section.ledgeHeight, "mm");
        if (section.family === "inverted_tee") {
          ledges = [
            { minMm: webHalfMm, maxMm: webHalfMm + ledgeW, webHalfMm, side: 1, topAboveBottomMm },
            { minMm: -(webHalfMm + ledgeW), maxMm: -webHalfMm, webHalfMm, side: -1, topAboveBottomMm },
          ];
        } else if (section.family === "l_beam") {
          ledges = [{ minMm: webHalfMm, maxMm: webHalfMm + ledgeW, webHalfMm, side: 1, topAboveBottomMm }];
        }
      }
    }
  }
  return {
    id: b.id, start: b.start, end: b.end, startZMm: z0 + p.startOffsetMm, endZMm: z0 + p.endOffsetMm, depthMm, verticalDepthMm,
    widthMm,
    dropMm: verticalDepthMm === null ? null : p.vertical === "bottom" ? 0 : p.vertical === "center" ? verticalDepthMm / 2 : verticalDepthMm,
    ledges,
    faceBearingHalfWidthMm,
  };
}

/** The steel or precast section a member is, before any flange width of its own. */
export function memberSectionOf(elements: Elements, el: BimElement): MemberSection | null {
  if (memberSectionOutline(el)) return steelSectionOf(elements, el);
  const name = sectionNameOf(elements, el);
  const sec = name ? memberSectionNamed(name, elementTypeValue(elements, el, STRUCT_KEYS.sectionDefinition)) : null;
  if (sec && isPrecastSection(sec)) {
    if (el.kind === "beam" && sec.member !== "beam") return null;
    if (el.kind === "column" && sec.member !== "column") return null;
  }
  return sec;
}

const nameOf = (el: BimElement & { readonly values?: Readonly<Record<string, unknown>> }, fallback: string) => textValue(el, "mark") ?? fallback;

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

type PlacementOf = (el: BimElement) => { readonly p: NonNullable<ReturnType<typeof elementPlacementOf>>["placement"]; readonly z0: number } | null;

function placementReader(elements: Elements): PlacementOf {
  return (el) => {
    const view = elementPlacementOf(elements, el);
    if (!view?.levelKnown) return null;
    const z0 = levelElevation(elements, view.placement.levelId);
    return z0 === null ? null : { p: view.placement, z0 };
  };
}

const levelRows = (elements: Elements): LevelRow[] => elementsOfKind(elements, "level").map((l) => ({ id: l.id, elevationMm: l.elevationMm }));

type ColumnElement = Extract<BimElement, { kind: "column" }>;
type ComponentElement = Extract<BimElement, { kind: "component" }>;

/** A column as the frame reads it, without its section; null when it has no placement with a level. */
function readColumn(levels: readonly LevelRow[], placementOf: PlacementOf, c: ColumnElement): FrameSupportColumn | null {
  const at = placementOf(c);
  const p = at?.p;
  if (!at || !p || (p.kind !== "line" && p.kind !== "point")) return null;
  const z0 = at.z0;
  const radiusMm = Math.max(c.size.x, c.size.y) / 2;
  const sizeMm = c.size;
  const rotationDeg = p.kind === "point" ? (p.rotationDeg ?? 0) : 0;
  if (p.kind === "line") {
    const topLvl = p.topLevelId ? levels.find((l) => l.id === p.topLevelId) ?? null : null;
    const baseZMm = z0 + Math.min(p.startOffsetMm, p.endOffsetMm);
    const topZMm = topLvl !== null ? topLvl.elevationMm + (p.topOffsetMm ?? 0) : typeof c.height === "number" && c.height > 0 ? baseZMm + c.height : z0 + Math.max(p.startOffsetMm, p.endOffsetMm);
    return { id: c.id, label: nameOf(c, c.id), levelId: p.levelId, position: c.position, radiusMm, sizeMm, rotationDeg, baseZMm, topZMm, topLevelId: topLvl?.id ?? p.topLevelId ?? null };
  }
  const baseZMm = z0 + p.offsetMm;
  if (p.topLevelId !== undefined) {
    const topLvl = levels.find((l) => l.id === p.topLevelId) ?? null;
    if (topLvl !== null) {
      return { id: c.id, label: nameOf(c, c.id), levelId: p.levelId, position: c.position, radiusMm, sizeMm, rotationDeg, baseZMm, topZMm: topLvl.elevationMm + (p.topOffsetMm ?? 0), topLevelId: topLvl.id };
    }
  }
  if (typeof c.height === "number" && Number.isFinite(c.height) && c.height > 0) {
    const topZMm = baseZMm + c.height;
    const topLvl = levels.find((l) => Math.abs(l.elevationMm - topZMm) <= 50) ?? null;
    return { id: c.id, label: nameOf(c, c.id), levelId: p.levelId, position: c.position, radiusMm, sizeMm, rotationDeg, baseZMm, topZMm, topLevelId: topLvl?.id ?? null };
  }
  // A point-placed column with no explicit height or top level runs from its level to the next level up.
  const above = levelAbove(levels, z0);
  return { id: c.id, label: nameOf(c, c.id), levelId: p.levelId, position: c.position, radiusMm, sizeMm, rotationDeg, baseZMm, topZMm: above?.elevationMm ?? baseZMm, topLevelId: above?.id ?? null };
}

const isFooting = (k: ComponentElement) => k.category === "footing" || k.classId === "struct.footing_pad";
export const isPedestal = (k: ComponentElement) => k.category === "pedestal" || k.classId === "struct.pedestal";

/** A pedestal's stated height, mm (its own or its type's); null when it states no positive one. */
export function pedestalHeightMm(elements: Elements, el: BimElement): number | null {
  const raw = elementTypeValue(elements, el, STRUCT_KEYS.pedestalHeight);
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
}

/** Whether a pedestal is round in plan; anything but the stored value `round` reads as rectangular. */
export function pedestalIsRound(elements: Elements, el: BimElement): boolean {
  return elementTypeValue(elements, el, STRUCT_KEYS.pedestalShape) === "round";
}

/** A pad footing as the frame reads it; null when it has no point placement with a level. */
function readFooting(placementOf: PlacementOf, k: ComponentElement): FrameFooting | null {
  const at = placementOf(k);
  const p = at?.p;
  if (!at || p?.kind !== "point") return null;
  const stated = readFootingOutline(k.values);
  return { id: k.id, label: nameOf(k, k.typeName || k.id), levelId: p.levelId, position: k.position, size: k.size, rotationDeg: k.rotationDeg, topZMm: at.z0 + p.offsetMm, ...(stated.kind === "ok" ? { outline: stated.points } : {}) };
}

/**
 * A foundation pedestal as the frame reads it: it stands from its placement offset (its bottom) up by its stated
 * `struct.pedestal_height_mm`. Null with no point placement or no positive height: a pedestal without one has no top
 * for a column to bear on.
 */
function readPedestal(elements: Elements, placementOf: PlacementOf, k: ComponentElement): FrameFooting | null {
  const at = placementOf(k);
  const p = at?.p;
  if (!at || p?.kind !== "point") return null;
  const height = pedestalHeightMm(elements, k);
  if (height === null) return null;
  const baseZMm = at.z0 + p.offsetMm;
  const round = pedestalIsRound(elements, k);
  return { id: k.id, label: nameOf(k, k.typeName || k.id), levelId: p.levelId, position: k.position, size: k.size, rotationDeg: k.rotationDeg, topZMm: baseZMm + height, pedestal: { baseZMm, round } };
}

/** A bearing foundation element: a pad footing or a pedestal. */
function readBearing(elements: Elements, placementOf: PlacementOf, k: ComponentElement): FrameFooting | null {
  return isFooting(k) ? readFooting(placementOf, k) : isPedestal(k) ? readPedestal(elements, placementOf, k) : null;
}

function read(elements: Elements): Frame {
  const levels = levelRows(elements);
  const unplaced: string[] = [];
  const beams: FrameBeam[] = [];
  const columns: FrameColumn[] = [];
  const footings: FrameFooting[] = [];
  const decks: FrameDeck[] = [];
  const equipment: FrameEquipment[] = [];

  const placementOf = placementReader(elements);

  for (const b of elementsOfKind(elements, "beam")) {
    // A coordination envelope has neither an analytical section nor a verified support path.
    if (isSteelJoist(b.classId)) continue;
    const at = placementOf(b);
    const p = at?.p;
    if (!at || p?.kind !== "line") {
      unplaced.push(b.id);
      continue;
    }
    const sectionName = sectionNameOf(elements, b) ?? "";
    const rawE = elementTypeValue(elements, b, STRUCT_KEYS.elasticModulus);
    const elasticModulus = typeof rawE === "number" && Number.isFinite(rawE) && rawE > 0 ? qty("stress", rawE, "ksi") : null;
    const invalidElasticModulus = rawE !== undefined && rawE !== null && elasticModulus === null;
    const limitStated = (key: string): boolean => {
      const v = elementTypeValue(elements, b, key);
      return typeof v === "number" && Number.isFinite(v) && v > 0;
    };
    const deflectionRequested = limitStated(STRUCT_KEYS.relativeDeflectionLimit) || limitStated(STRUCT_KEYS.absoluteDeflectionLimit);
    beams.push({
      ...linkedBeamOf(elements, b, p, at.z0),
      sectionName,
      section: sectionAt(memberSectionOf(elements, b), elementTypeValue(elements, b, STRUCT_KEYS.flangeWidth)),
      elasticModulus,
      invalidElasticModulus,
      deflectionRequested,
    });
  }

  for (const c of elementsOfKind(elements, "column")) {
    const column = readColumn(levels, placementOf, c);
    if (!column) {
      unplaced.push(c.id);
      continue;
    }
    const sectionName = sectionNameOf(elements, c) ?? "";
    columns.push({ ...column, sectionName, section: memberSectionOf(elements, c) });
  }

  for (const k of elementsOfKind(elements, "component")) {
    if (!isFooting(k) && !isPedestal(k)) continue;
    const footing = readBearing(elements, placementOf, k);
    if (footing) footings.push(footing);
    else unplaced.push(k.id);
  }

  for (const sl of elementsOfKind(elements, "slab")) {
    // Only a one-way deck (a span direction) is structure; other slabs are not read.
    if (!isOneWayFloor(sl)) continue;
    const at = placementOf(sl);
    const p = at?.p;
    if (!at || p?.kind !== "area" || p.spanDirectionDeg === undefined) {
      unplaced.push(sl.id);
      continue;
    }
    decks.push({ id: sl.id, label: nameOf(sl, sl.id), levelId: p.levelId, outline: sl.outline, spanDirectionDeg: p.spanDirectionDeg, useId: textValue(sl, STRUCT_KEYS.occupancy), ...deckValues(elements, sl) });
  }

  for (const part of elementsOfKind(elements, "part")) {
    const type = elements[part.typeId];
    const mass = equipmentOperatingMass(part, type?.kind === "part_type" ? type : undefined);
    if (mass === null) continue;
    const weight = fromCanonical("force", mass * STANDARD_GRAVITY);
    const h = part.host;
    const host: EquipmentHost = h?.kind === "element" ? { kind: "line", elementId: h.elementId, stationMm: h.stationMm } : h?.kind === "slab" ? { kind: "slab", elementId: h.elementId } : null;
    equipment.push({ id: part.id, label: part.mark.trim() || part.id, levelId: part.levelId, position: part.position, host, weight });
  }

  const beamsByLevel = new Map<ElementId, FrameBeam[]>();
  for (const b of beams) push(beamsByLevel, b.levelId, b);
  const decksByLevel = new Map<ElementId, FrameDeck[]>();
  for (const d of decks) push(decksByLevel, d.levelId, d);
  const byId = new Map<string, FrameBeam | FrameColumn | FrameFooting | FrameDeck | FrameEquipment>();
  for (const list of [beams, columns, footings, decks, equipment]) for (const x of list) byId.set(x.id, x);
  return { beams, columns, footings, decks, equipment, beamsByLevel, decksByLevel, byId, unplaced };
}

const frames = new WeakMap<Elements, Frame>();
const frameElements = new WeakMap<Frame, Elements>();

/** The elements record a `Frame` was read from (1-to-1 with `frameOf`). */
export function frameElementsOf(frame: Frame): Elements | undefined {
  return frameElements.get(frame);
}

/** The frame of a model, read once per elements record. */
export function frameOf(model: Pick<ModelState, "elements">): Frame {
  const hit = frames.get(model.elements);
  if (hit) return hit;
  const f = read(model.elements);
  frames.set(model.elements, f);
  frameElements.set(f, model.elements);
  return f;
}

/** Columns and pad footings only: what a column bears on, without the rest of the frame. */
export interface FrameSupports {
  readonly columns: readonly FrameSupportColumn[];
  readonly footings: readonly FrameFooting[];
  readonly columnById: ReadonlyMap<string, FrameSupportColumn>;
}

interface SupportInputs {
  readonly levels: readonly BimElement[];
  readonly columns: readonly BimElement[];
  readonly components: readonly BimElement[];
  /** A pedestal's height and shape may come from its type, so a type edit rereads the supports. */
  readonly types: readonly BimElement[];
  /** Part types referenced via `typeId` by columns or components (`elementTypeValue` inherits from `part_type` too). */
  readonly partTypes: readonly BimElement[];
  /** Phase ordering lives in organization elements and governs column/foundation phase coexistence. */
  readonly organization: readonly BimElement[];
}

const supportsByRecord = new WeakMap<Elements, FrameSupports>();
const supportElements = new WeakMap<FrameSupports, Elements>();
/** The last supports read, the record it was for, and the element objects it was read from. */
let lastSupports: { readonly record: WeakRef<Elements>; readonly inputs: SupportInputs; readonly supports: FrameSupports } | null = null;

const SUPPORT_KINDS = ["level", "column", "component", "element_type", "part_type", "organization"] as const;

function referencedSupportPartTypes(
  elements: Elements,
  columns: readonly BimElement[],
  components: readonly BimElement[],
): readonly BimElement[] {
  const seen = new Set<string>();
  const out: BimElement[] = [];
  for (const group of [columns, components]) {
    for (const el of group) {
      const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
      if (!typeId || seen.has(typeId)) continue;
      seen.add(typeId);
      const t = elements[typeId];
      if (t?.kind === "part_type") out.push(t);
    }
  }
  return out;
}

function supportScopeElementsOf(inputs: SupportInputs): Elements {
  const out: Record<string, BimElement> = {};
  for (const group of [inputs.levels, inputs.columns, inputs.components, inputs.types, inputs.partTypes, inputs.organization]) {
    for (const el of group) out[el.id] = el;
  }
  return out as Elements;
}

/** Compact support-only elements record for `supports` (retains no non-support elements and never expires on GC). */
export function frameSupportElementsOf(supports: FrameSupports): Elements | undefined {
  return supportElements.get(supports);
}

const sameObjects = (a: readonly BimElement[], b: readonly BimElement[]) => a.length === b.length && a.every((el, i) => el === b[i]);

/**
 * The frame's columns and footings of a model, read once per elements record
 * through the kernel's kind index. An edit that changed no level, column or
 * component (every edit makes a new record) reuses the last read: placement
 * of either reads only the element and the levels, so the same objects read
 * the same. The edit's own writes say so when the record was made on the
 * last one (`kindsWrittenSince`); otherwise the three kinds are compared.
 * Lint runs this on every edit; the whole frame (every part's operating
 * weight) is a whole-model read it doesn't need.
 */
export function frameSupportsOf(model: Pick<ModelState, "elements">): FrameSupports {
  const elements = model.elements;
  const hit = supportsByRecord.get(elements);
  if (hit) return hit;
  const last = lastSupports;
  const previous = last?.record.deref();
  const written = previous ? kindsWrittenSince(elements, previous) : null;
  if (last && written && !SUPPORT_KINDS.some((k) => written.has(k))) {
    lastSupports = { record: new WeakRef(elements), inputs: last.inputs, supports: last.supports };
    supportsByRecord.set(elements, last.supports);
    return last.supports;
  }
  const columnsIn = elementsOfKind(elements, "column");
  const componentsIn = elementsOfKind(elements, "component");
  const inputs: SupportInputs = {
    levels: elementsOfKind(elements, "level"),
    columns: columnsIn,
    components: componentsIn,
    types: elementsOfKind(elements, "element_type"),
    partTypes: referencedSupportPartTypes(elements, columnsIn, componentsIn),
    organization: elementsOfKind(elements, "organization"),
  };
  let supports: FrameSupports;
  if (last && sameObjects(last.inputs.levels, inputs.levels) && sameObjects(last.inputs.columns, inputs.columns) && sameObjects(last.inputs.components, inputs.components) && sameObjects(last.inputs.types, inputs.types) && sameObjects(last.inputs.partTypes, inputs.partTypes) && sameObjects(last.inputs.organization, inputs.organization)) {
    supports = last.supports;
  } else {
    const levels = levelRows(elements);
    const placementOf = placementReader(elements);
    const columns: FrameSupportColumn[] = [];
    for (const c of inputs.columns) {
      const column = c.kind === "column" ? readColumn(levels, placementOf, c) : null;
      if (column) columns.push(column);
    }
    const footings: FrameFooting[] = [];
    for (const k of inputs.components) {
      const footing = k.kind === "component" ? readBearing(elements, placementOf, k) : null;
      if (footing) footings.push(footing);
    }
    supports = { columns, footings, columnById: new Map(columns.map((c) => [c.id, c])) };
    supportElements.set(supports, supportScopeElementsOf(inputs));
  }
  lastSupports = { record: new WeakRef(elements), inputs, supports };
  supportsByRecord.set(elements, supports);
  return supports;
}
