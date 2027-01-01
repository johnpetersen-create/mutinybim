// SPDX-License-Identifier: Apache-2.0
import { asRoof, roofFacets } from "@permitzip/bim-pack-architecture";
import {
  activePackSet,
  defineCalc,
  HOST_VOID_POINT,
  siteOf,
  type HostVoid,
  type PackReadDef,
  type ProvisionSetRow,
} from "@permitzip/bim-pack/runtime";
import {
  areaConvexPieces,
  canonicalBytes,
  CODE_OF_RECORD_KEY,
  elementsOfKind,
  hostVoidsOf,
  JURISDICTION_KEY,
  openingSillMm,
  parseContentDigest,
  planHostHoles,
  planRings,
  recordsOfKinds,
  sha384Digest,
  signedPolygonArea,
  wallBaseAtMm,
  wallBodyProfile,
  type BimElement,
  type InputRef,
  type ModelState,
  type Vec2,
  type Wall,
} from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { DECK_PARAM } from "../decks/parameters";
import {
  liveOpeningWorldPoint,
  openingSpanOf,
  ORDER_STANDING,
  readBooleanValue,
  readNumberValue,
  readStringValue,
  ringCenter,
  stands,
  wallGrossAreaMm2,
  wallLengthMm,
  type Elements,
} from "../geometry";
import { ARCH_ROOF_KIND, ARCH_SHARED_PARAM, RESIDENTIAL_PACK_ID } from "../ids";
import { chainParameters, chooseProvisionSet, type ProvisionChoice } from "../provisions/amendments";
import { slabNetAreaMm2 } from "../roofing-foundation/takeoff";
import { type ScreeningRule, emitFinding, FT_MM, MM2_PER_FT2, round2, round4 } from "../shared";
import {
  ENERGY_ENVELOPE_VOCABULARY_ID,
  ENERGY_REMODEL_CALC_ID,
  ENERGY_REMODEL_LINT,
  ENERGY_REMODEL_PARAM,
  ENERGY_SCREENING_NOTICE,
  ENERGY_SCREENING_PROVISION_SET_ID,
  ENERGY_UA_AUDIT_READ_ID,
  readOccupancyScope,
  type WallThermalType,
} from "./parameters";

export const ENERGY_UA_FINGERPRINT_KEY = "envelope_fingerprint" as const;
export const ENERGY_UA_PROVISION_SET_KEY = "provision_set_id" as const;
export const ENERGY_UA_CLIMATE_ZONE_KEY = "climate_zone" as const;
export const ENERGY_UA_PASS_DETERMINATION_KEY = "residential.ua_tradeoff_pass" as const;

const VOID_OVERLAP_TOL_MM2 = 10;
const MAX_UA_COMPONENTS = 200;
const MAX_UA_SLABS = 40;

/**
 * Screening defaults only — no IECC/ORSC code tables are copied here.
 * Override any reference parameter through an amended provision set
 * (`base: "residential_energy_screening"`) matched by jurisdiction and code of record.
 */
export const RESIDENTIAL_ENERGY_PROVISION_SET: ProvisionSetRow["set"] = {
  schema: 1,
  id: ENERGY_SCREENING_PROVISION_SET_ID,
  label: "Residential Energy Envelope (IECC R402 Screening Defaults)",
  version: "1",
  instrument: "IECC",
  edition: "2021",
  source: ENERGY_SCREENING_NOTICE,
  tables: [],
  facts: [],
  derived: [],
  exceptions: [],
  overall: [],
  parameters: [
    { name: "ref_window_u_factor", label: "Screening reference window U-factor", value: 0.3, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "window_u_cap", label: "Mandatory area-weighted vertical fenestration U-factor cap (CZ 4-5)", value: 0.48, unit: "Btu/h.ft2.degF", section: "R402.5 (screening)" },
    { name: "window_u_cap_zones_6_8", label: "Mandatory area-weighted vertical fenestration U-factor cap (CZ 6-8)", value: 0.4, unit: "Btu/h.ft2.degF", section: "R402.5 (screening)" },
    { name: "window_shgc_cap", label: "Default screening glazed fenestration SHGC cap", value: 0.4, unit: "1", section: "R402.1.2 (screening)" },
    { name: "shgc_cap_zones_0_3", label: "Screening glazed fenestration SHGC cap (CZ 0-3 except Marine)", value: 0.25, unit: "1", section: "R402.1.2 (screening)" },
    { name: "skylight_shgc_cap_zones_0_3", label: "Skylight SHGC exclusion threshold in CZ 0-3", value: 0.3, unit: "1", section: "R402.1.2 Footnote d (screening)" },
    { name: "shgc_cap_zones_4_5", label: "Screening glazed fenestration SHGC cap (CZ 4-5 except Marine)", value: 0.4, unit: "1", section: "R402.1.2 (screening)" },
    { name: "ref_door_u_factor", label: "Screening reference exterior door U-factor", value: 0.2, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_skylight_u_factor", label: "Screening reference skylight U-factor", value: 0.55, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "skylight_u_cap", label: "Mandatory area-weighted skylight U-factor cap (CZ 4-8)", value: 0.75, unit: "Btu/h.ft2.degF", section: "R402.5 (screening)" },
    { name: "ref_wall_u_factor", label: "Screening reference above-grade wall U-factor", value: 0.045, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_wall_min_r", label: "Screening reference wall nominal R-value", value: 20, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_mass_wall_u_factor", label: "Screening reference mass wall U-factor", value: 0.082, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_mass_wall_min_r", label: "Screening reference mass wall nominal R-value", value: 13, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_basement_wall_u_factor", label: "Screening reference basement wall U-factor", value: 0.05, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_basement_wall_min_r", label: "Screening reference basement wall nominal R-value", value: 15, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_crawlspace_wall_u_factor", label: "Screening reference crawlspace wall U-factor", value: 0.055, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_crawlspace_wall_min_r", label: "Screening reference crawlspace wall nominal R-value", value: 15, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_ceiling_u_factor", label: "Screening reference ceiling/roof U-factor", value: 0.026, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_ceiling_min_r", label: "Screening reference ceiling/roof nominal R-value", value: 49, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_floor_u_factor", label: "Screening reference crawlspace floor U-factor", value: 0.033, unit: "Btu/h.ft2.degF", section: "R402 (screening)" },
    { name: "ref_floor_min_r", label: "Screening reference crawlspace floor nominal R-value", value: 30, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_slab_edge_min_r", label: "Screening reference unheated slab-edge R-value", value: 10, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_slab_heated_min_r", label: "Screening reference heated slab-edge R-value", value: 15, unit: "h.ft2.degF/Btu", section: "R402 (screening)" },
    { name: "ref_slab_insulation_depth_ft", label: "Screening reference unheated slab insulation depth", value: 2, unit: "ft", section: "R402 (screening)" },
    { name: "ref_heated_slab_insulation_depth_ft", label: "Screening reference heated slab insulation depth", value: 4, unit: "ft", section: "R402 (screening)" },
    { name: "ref_slab_f_factor", label: "Screening reference unheated slab F-factor", value: 0.73, unit: "Btu/h.ft.degF", section: "R402.1.5 (screening)" },
    { name: "ref_slab_heated_f_factor", label: "Screening reference heated slab F-factor", value: 0.55, unit: "Btu/h.ft.degF", section: "R402.1.5 (screening)" },
  ],
  provisions: [
    {
      id: "residential_envelope_ua",
      label: "Residential envelope prescriptive or Total UA tradeoff screening",
      short: "Envelope UA",
      section: "R402.1.5",
      warn: true,
      cases: [
        {
          when: "{envelope.conditioned} = true",
          then: "required",
          reason: "Conditioned residential envelope elements must meet prescriptive screening defaults or pass Total UA tradeoff.",
          section: "R402.1.5",
        },
        { then: "not_required" },
      ],
    },
  ],
  not_checked: [
    "No climate-zone-specific IECC/ORSC tables are embedded; supply project-adopted U/R/F-factors and verify local energy code / ORSC for permit work.",
    "Air leakage (ACH50), duct tightness, and mechanical efficiency are outside envelope UA screening.",
  ],
};

export const ENERGY_REMODEL_PROVISIONS: readonly ProvisionSetRow[] = [
  { vocabulary: ENERGY_ENVELOPE_VOCABULARY_ID, set: RESIDENTIAL_ENERGY_PROVISION_SET },
];

export interface EnergyThresholds {
  readonly provisionSetId: string;
  readonly provisionLabel: string;
  readonly jurisdictionMatched: string | null;
  readonly notes: readonly string[];
  readonly notice: string;
  readonly windowMaxU: number;
  readonly windowUCap: number;
  readonly windowUCapZones6To8: number;
  readonly windowShgcCap: number;
  readonly shgcCapZones0To3: number;
  readonly skylightShgcCapZones0To3: number;
  readonly shgcCapZones4To5: number;
  readonly doorMaxU: number;
  readonly skylightMaxU: number;
  readonly skylightUCap: number;
  readonly hasExplicitWindowUCapOverride: boolean;
  readonly hasExplicitSkylightUCapOverride: boolean;
  readonly hasExplicitShgcCapOverride: boolean;
  readonly wallMaxU: number;
  readonly wallMinR: number;
  readonly massWallMaxU: number;
  readonly massWallMinR: number;
  readonly basementWallMaxU: number;
  readonly basementWallMinR: number;
  readonly crawlspaceWallMaxU: number;
  readonly crawlspaceWallMinR: number;
  readonly ceilingMaxU: number;
  readonly ceilingMinR: number;
  readonly floorMaxU: number;
  readonly floorMinR: number;
  readonly slabEdgeMinR: number;
  readonly slabHeatedMinR: number;
  readonly slabMinDepthFt: number;
  readonly slabHeatedMinDepthFt: number;
  readonly slabFFactor: number;
  readonly slabHeatedFFactor: number;
}

function chainOverridesParameter(chain: readonly ProvisionSetRow["set"][], paramName: string): boolean {
  return chain.some(
    (layer) =>
      "changes" in layer &&
      layer.changes.some((c) => c.change === "parameter" && c.name === paramName),
  );
}

function resolveEnergyProvisionState(model?: Pick<ModelState, "elements">): {
  readonly choice: ProvisionChoice;
  readonly resolvedParams: ReadonlyMap<string, number>;
  readonly thresholds: EnergyThresholds;
} {
  const choice = chooseProvisionSet(
    activePackSet(),
    model ?? null,
    ENERGY_ENVELOPE_VOCABULARY_ID,
    ["energy", "residential"],
    RESIDENTIAL_ENERGY_PROVISION_SET,
  );
  const { chosen, chain, jurisdiction, notes } = choice;
  const params = chainParameters(chain);
  const limit = (name: string): number => {
    const value = params.get(name);
    if (value === undefined) throw new Error(`${ENERGY_SCREENING_PROVISION_SET_ID} has no ${name}.`);
    return value;
  };
  return {
    choice,
    resolvedParams: params,
    thresholds: {
      provisionSetId: chosen.id,
      provisionLabel: chosen.label,
      jurisdictionMatched: jurisdiction,
      notes,
      notice: notes.length > 0 ? `${ENERGY_SCREENING_NOTICE}. ${notes.join(" ")}` : ENERGY_SCREENING_NOTICE,
      windowMaxU: limit("ref_window_u_factor"),
      windowUCap: limit("window_u_cap"),
      windowUCapZones6To8: limit("window_u_cap_zones_6_8"),
      windowShgcCap: limit("window_shgc_cap"),
      shgcCapZones0To3: limit("shgc_cap_zones_0_3"),
      skylightShgcCapZones0To3: limit("skylight_shgc_cap_zones_0_3"),
      shgcCapZones4To5: limit("shgc_cap_zones_4_5"),
      doorMaxU: limit("ref_door_u_factor"),
      skylightMaxU: limit("ref_skylight_u_factor"),
      skylightUCap: limit("skylight_u_cap"),
      hasExplicitWindowUCapOverride: chainOverridesParameter(chain, "window_u_cap"),
      hasExplicitSkylightUCapOverride: chainOverridesParameter(chain, "skylight_u_cap"),
      hasExplicitShgcCapOverride: chainOverridesParameter(chain, "window_shgc_cap"),
      wallMaxU: limit("ref_wall_u_factor"),
      wallMinR: limit("ref_wall_min_r"),
      massWallMaxU: limit("ref_mass_wall_u_factor"),
      massWallMinR: limit("ref_mass_wall_min_r"),
      basementWallMaxU: limit("ref_basement_wall_u_factor"),
      basementWallMinR: limit("ref_basement_wall_min_r"),
      crawlspaceWallMaxU: limit("ref_crawlspace_wall_u_factor"),
      crawlspaceWallMinR: limit("ref_crawlspace_wall_min_r"),
      ceilingMaxU: limit("ref_ceiling_u_factor"),
      ceilingMinR: limit("ref_ceiling_min_r"),
      floorMaxU: limit("ref_floor_u_factor"),
      floorMinR: limit("ref_floor_min_r"),
      slabEdgeMinR: limit("ref_slab_edge_min_r"),
      slabHeatedMinR: limit("ref_slab_heated_min_r"),
      slabMinDepthFt: limit("ref_slab_insulation_depth_ft"),
      slabHeatedMinDepthFt: limit("ref_heated_slab_insulation_depth_ft"),
      slabFFactor: limit("ref_slab_f_factor"),
      slabHeatedFFactor: limit("ref_slab_heated_f_factor"),
    },
  };
}

/**
 * Residential energy screening thresholds: the base defaults, or the
 * `residential.energy_envelope` amendment of them for the model's recorded code
 * of record and jurisdiction.
 */
export function resolveEnergyThresholds(model?: Pick<ModelState, "elements">): EnergyThresholds {
  return resolveEnergyProvisionState(model).thresholds;
}

function envelopeVoidKinds(): readonly string[] {
  return activePackSet()
    .items(HOST_VOID_POINT)
    .filter((row) => row.hostKinds.some((k) => k === "wall" || k === "slab" || k === "ceiling" || k === ARCH_ROOF_KIND))
    .map((row) => row.kind);
}

function isConditionedResidential(elements: Elements, el: BimElement): boolean {
  const scope = readOccupancyScope(elements, el);
  return scope !== "commercial" && scope !== "accessory_garage";
}

function readWallThermalType(elements: Elements, wall: BimElement): WallThermalType {
  const raw = readStringValue(elements, wall, ENERGY_REMODEL_PARAM.wallThermalType);
  if (raw === "mass" || raw === "basement" || raw === "crawlspace") return raw;
  return "wood_frame";
}

function wallMaxUForType(t: WallThermalType, thresholds: EnergyThresholds): number {
  switch (t) {
    case "mass":
      return thresholds.massWallMaxU;
    case "basement":
      return thresholds.basementWallMaxU;
    case "crawlspace":
      return thresholds.crawlspaceWallMaxU;
    case "wood_frame":
      return thresholds.wallMaxU;
  }
}

function wallCategoryForType(t: WallThermalType): AuthoritativeComponent["category"] {
  switch (t) {
    case "mass":
      return "mass_wall";
    case "basement":
      return "basement_wall";
    case "crawlspace":
      return "crawlspace_wall";
    case "wood_frame":
      return "wall";
  }
}

function isThermalEnvelopeWall(elements: Elements, wall: Wall): boolean {
  if (!isConditionedResidential(elements, wall)) return false;
  if (readBooleanValue(elements, wall, ARCH_SHARED_PARAM.isExternal) === true) return true;
  const thermalType = readWallThermalType(elements, wall);
  return thermalType === "basement" || thermalType === "crawlspace";
}

interface ParsedIeccZone {
  readonly number: number;
  readonly subtype: "A" | "B" | "C" | null;
}

function parseIeccZone(zone: string | null): ParsedIeccZone | null {
  const trimmed = zone?.trim() ?? "";
  const m = /^([0-8])\s*([ABC])?$/i.exec(trimmed);
  if (!m) return null;
  const num = Number(m[1]);
  const subRaw = m[2]?.toUpperCase();
  const subtype = subRaw === "A" || subRaw === "B" || subRaw === "C" ? subRaw : null;
  return { number: num, subtype };
}

interface ShgcZoneRule {
  readonly required: boolean;
  readonly cap: number | null;
  readonly skylightExceptionCap: number | null;
}

/**
 * 2021 IECC Table R402.1.2 glazed fenestration SHGC rules:
 * - Footnote e: no SHGC requirements in Marine zones (`3C`, `4C`, `5C`), nor in CZ 6-8 (`NR`).
 * - CZ 0-3 (except Marine 3C): `0.25` (`shgcCapZones0To3`), with Footnote d allowing skylights
 *   with `SHGC <= 0.30` (`skylightShgcCapZones0To3`) to be excluded from glazed fenestration SHGC.
 * - CZ 4-5 (except Marine 4C/5C): `0.40` (`shgcCapZones4To5`), including skylights per Footnote d.
 */
function shgcRuleForZone(thresholds: EnergyThresholds, zone: string | null): ShgcZoneRule {
  const parsed = parseIeccZone(zone);
  if (thresholds.hasExplicitShgcCapOverride) {
    const applicable = parsed === null ? false : parsed.subtype !== "C" && parsed.number <= 5;
    return { required: applicable, cap: thresholds.windowShgcCap, skylightExceptionCap: null };
  }
  if (parsed === null) {
    return { required: false, cap: thresholds.windowShgcCap, skylightExceptionCap: null };
  }
  if (parsed.subtype === "C" || parsed.number >= 6) {
    return { required: false, cap: null, skylightExceptionCap: null };
  }
  if (parsed.number <= 3) {
    return {
      required: true,
      cap: thresholds.shgcCapZones0To3,
      skylightExceptionCap: thresholds.skylightShgcCapZones0To3,
    };
  }
  return {
    required: true,
    cap: thresholds.shgcCapZones4To5,
    skylightExceptionCap: null,
  };
}

/**
 * 2021 IECC R402.5 area-weighted maximum vertical fenestration U-factor under R402.1.5 / R405:
 * - CZ 0-3: no R402.5 vertical fenestration U-factor cap (`null`).
 * - CZ 4-5: `0.48` (`windowUCap`).
 * - CZ 6-8: `0.40` (`windowUCapZones6To8`).
 */
function verticalUCapForZone(thresholds: EnergyThresholds, zone: string | null): number | null {
  if (thresholds.hasExplicitWindowUCapOverride) return thresholds.windowUCap;
  const parsed = parseIeccZone(zone);
  if (parsed === null) return thresholds.windowUCap;
  if (parsed.number <= 3) return null;
  if (parsed.number <= 5) return thresholds.windowUCap;
  return thresholds.windowUCapZones6To8;
}

/**
 * 2021 IECC R402.5 area-weighted maximum skylight U-factor under R402.1.5 / R405:
 * - CZ 0-3: no R402.5 skylight U-factor cap (`null`).
 * - CZ 4-8: `0.75` (`skylightUCap`).
 */
function skylightUCapForZone(thresholds: EnergyThresholds, zone: string | null): number | null {
  if (thresholds.hasExplicitSkylightUCapOverride) return thresholds.skylightUCap;
  const parsed = parseIeccZone(zone);
  if (parsed === null) return thresholds.skylightUCap;
  if (parsed.number <= 3) return null;
  return thresholds.skylightUCap;
}

/**
 * 2021 IECC R202: an opaque door is >= 50% opaque (`glazing_area_fraction <= 0.5`).
 * Doors exceeding 50% glazing (or with `glazed_leaf: true` when fraction is unstated,
 * or with an authored `architecture.shgc`) are glazed fenestration.
 */
function isGlazedDoorAssembly(
  glazedLeaf: boolean | undefined,
  glazingAreaFraction: number | undefined,
  shgc: number | undefined,
): boolean {
  if (glazingAreaFraction !== undefined) return glazingAreaFraction > 0.5;
  return glazedLeaf === true || shgc !== undefined;
}

function levelElevationMm(elements: Elements, levelId: string | null | undefined): number {
  if (!levelId) return 0;
  const lvl = elements[levelId];
  return lvl?.kind === "level" ? lvl.elevationMm : 0;
}

function isThermalEnvelopeCeiling(elements: Elements, ceiling: Extract<BimElement, { kind: "ceiling" }>): boolean {
  if (!isConditionedResidential(elements, ceiling)) return false;
  if (readBooleanValue(elements, ceiling, ARCH_SHARED_PARAM.isExternal) === false) return false;
  if (readBooleanValue(elements, ceiling, ARCH_SHARED_PARAM.isExternal) === true) return true;
  if (
    readOccupancyScope(elements, ceiling) === "irc_dwelling" &&
    ceiling.form !== "cloud" &&
    ceiling.form !== "open_to_structure"
  ) {
    return true;
  }
  return (
    readNumberValue(elements, ceiling, ARCH_SHARED_PARAM.thermalTransmittance) !== undefined ||
    readNumberValue(elements, ceiling, ARCH_SHARED_PARAM.rValue) !== undefined
  );
}

function polygonPerimeterMm(ring: readonly Vec2[]): number {
  if (ring.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a && b) total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function polygonNetAreaMm2(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): number {
  if (outline.length < 3) return 0;
  if (holes.length === 0) return Math.abs(signedPolygonArea(outline));
  let area = 0;
  for (const piece of areaConvexPieces(outline, holes)) {
    area += Math.abs(signedPolygonArea(piece));
  }
  return area;
}

function wallLevelDatumVoidPolygon(wall: Wall, v: HostVoid): readonly Vec2[] {
  if (v.profile.length === 0) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of v.profile) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
  }
  const baseMm = wallBaseAtMm(wall, (minX + maxX) / 2);
  return v.profile.map((p) => ({ x: p.x, y: baseMm + p.y }));
}

function wallAreaWithVoidPolygonsMm2(wall: Wall, holes: readonly (readonly Vec2[])[]): number {
  const lenMm = wallLengthMm(wall);
  const profile = wallBodyProfile(wall) ?? [
    { atMm: 0, baseMm: 0, topMm: wall.height },
    { atMm: lenMm, baseMm: 0, topMm: wall.height },
  ];
  let area = 0;
  for (let i = 0; i + 1 < profile.length; i++) {
    const a = profile[i];
    const b = profile[i + 1];
    if (!a || !b || b.atMm - a.atMm <= 1e-6) continue;
    const x0 = i === 0 ? 0 : Math.max(0, a.atMm);
    const x1 = i + 2 === profile.length ? lenMm : Math.min(lenMm, b.atMm);
    if (x1 - x0 <= 1e-6) continue;
    const t0 = (x0 - a.atMm) / (b.atMm - a.atMm);
    const t1 = (x1 - a.atMm) / (b.atMm - a.atMm);
    const base0 = a.baseMm + (b.baseMm - a.baseMm) * t0;
    const base1 = a.baseMm + (b.baseMm - a.baseMm) * t1;
    const top0 = a.topMm + (b.topMm - a.topMm) * t0;
    const top1 = a.topMm + (b.topMm - a.topMm) * t1;
    const face: readonly Vec2[] = [
      { x: x0, y: base0 },
      { x: x1, y: base1 },
      { x: x1, y: top1 },
      { x: x0, y: top0 },
    ];
    for (const piece of areaConvexPieces(face, holes)) {
      area += Math.abs(signedPolygonArea(piece));
    }
  }
  return area;
}

interface RoofFacetEntry {
  readonly outline: readonly Vec2[];
  readonly slopeFactor: number;
}

function roofFacetsOf(roof: BimElement): {
  readonly levelId: string | null;
  readonly thicknessMm: number | null;
  readonly baseOffsetMm: number | null;
  readonly outline: readonly Vec2[];
  readonly nativeHoles: readonly (readonly Vec2[])[];
  readonly facets: readonly RoofFacetEntry[];
  readonly form: string | null;
  readonly slope: { readonly directionDeg: number; readonly rise: number } | null;
  readonly zones: unknown;
} {
  const nativeHoles = planRings(roof)?.holes ?? [];
  const record = asRoof(roof);
  if (record) {
    const facets = roofFacets(record);
    const entries: readonly RoofFacetEntry[] =
      facets.length > 0
        ? facets.map((f) => ({ outline: f.outline, slopeFactor: Math.hypot(1, f.rise.x, f.rise.y) }))
        : [{ outline: record.outline, slopeFactor: 1 }];
    return {
      levelId: record.levelId,
      thicknessMm: record.thicknessMm,
      baseOffsetMm: record.baseOffsetMm,
      outline: record.outline,
      nativeHoles,
      facets: entries,
      form: record.form ?? null,
      slope: record.slope ? { directionDeg: record.slope.directionDeg, rise: record.slope.rise } : null,
      zones: record.zones ?? null,
    };
  }
  const raw: Readonly<Record<string, unknown>> = { ...roof };
  const outline = Array.isArray(raw.outline)
    ? raw.outline.filter(
        (p): p is Vec2 =>
          typeof p === "object" &&
          p !== null &&
          typeof (p as { x?: unknown }).x === "number" &&
          typeof (p as { y?: unknown }).y === "number",
      )
    : [];
  return {
    levelId: typeof raw.levelId === "string" ? raw.levelId : null,
    thicknessMm: typeof raw.thicknessMm === "number" && Number.isFinite(raw.thicknessMm) ? raw.thicknessMm : null,
    baseOffsetMm: typeof raw.baseOffsetMm === "number" && Number.isFinite(raw.baseOffsetMm) ? raw.baseOffsetMm : null,
    outline,
    nativeHoles,
    facets: outline.length >= 3 ? [{ outline, slopeFactor: 1 }] : [],
    form: null,
    slope: null,
    zones: null,
  };
}

function roofAreaLessHoles(facets: readonly RoofFacetEntry[], holes: readonly (readonly Vec2[])[]): {
  readonly planMm2: number;
  readonly slopedMm2: number;
} {
  let planMm2 = 0;
  let slopedMm2 = 0;
  for (const f of facets) {
    const net = polygonNetAreaMm2(f.outline, holes);
    planMm2 += net;
    slopedMm2 += net * f.slopeFactor;
  }
  return { planMm2, slopedMm2 };
}

function elementPoint(el: BimElement): { readonly x: number; readonly y: number } {
  if (el.kind === "wall") return { x: (el.start.x + el.end.x) / 2, y: (el.start.y + el.end.y) / 2 };
  const outline = el.kind === "slab" || el.kind === "ceiling" ? el.outline : asRoof(el)?.outline;
  return outline?.[0] ?? { x: 0, y: 0 };
}

interface AuthoritativeComponent {
  readonly id: string;
  readonly category: "wall" | "mass_wall" | "basement_wall" | "crawlspace_wall" | "window" | "door" | "skylight" | "ceiling" | "floor";
  readonly areaFt2: number;
  readonly uFactor?: number;
  readonly rValue?: number;
  readonly uProp: number;
  readonly uRef: number;
}

interface AuthoritativeSlab {
  readonly id: string;
  readonly perimeterFt: number;
  readonly heated: boolean;
  readonly edgeRValue?: number;
  readonly fProp: number;
  readonly fRef: number;
}

export interface HostedEnvelopeFillerCheck {
  readonly elementId: string;
  readonly hostId: string;
  readonly hostKind: "wall" | "ceiling" | typeof ARCH_ROOF_KIND;
  readonly category: "window" | "door" | "skylight";
  readonly isGlazedFenestration: boolean;
  readonly at: { readonly x: number; readonly y: number };
  readonly uFactor: number | undefined;
  readonly shgc: number | undefined;
  readonly climateZone: string | null;
  readonly maxU: number;
}

export interface MandatoryCapFailure {
  readonly subject: "mandatory_u_cap" | "shgc";
  readonly message: string;
}

interface FenestrationPoolEntry {
  readonly elementId: string;
  readonly label: string;
  readonly kind: "vertical" | "skylight";
  readonly isGlazedFenestration: boolean;
  readonly areaFt2: number;
  readonly uFactor: number | undefined;
  readonly shgc: number | undefined;
}

interface EnvelopeSnapshot {
  readonly fingerprint: string;
  readonly provisionSetId: string;
  readonly thresholds: EnergyThresholds;
  readonly climateZones: readonly string[];
  readonly governingClimateZone: string | null;
  readonly effectiveClimateZone: string | null;
  readonly hasConflictingClimateDeterminations: boolean;
  readonly hasClimateZoneConflict: boolean;
  readonly elementCount: number;
  readonly missingThermalIds: readonly string[];
  readonly uncheckedSlabEdgeIds: readonly string[];
  readonly overlappingHostIds: readonly string[];
  readonly coveredRoofIds: ReadonlySet<string>;
  readonly hostedFillersById: ReadonlyMap<string, HostedEnvelopeFillerCheck>;
  readonly mandatoryCapFailuresById: ReadonlyMap<string, readonly MandatoryCapFailure[]>;
  readonly components: readonly AuthoritativeComponent[];
  readonly slabs: readonly AuthoritativeSlab[];
  readonly totalUaProposed: number;
  readonly totalUaReference: number;
  readonly complete: boolean;
  readonly passes: boolean;
  readonly anchorPoint: { readonly x: number; readonly y: number };
}

function typeIdOf(el: BimElement): string | null {
  const raw: Readonly<Record<string, unknown>> = { ...el };
  return typeof raw.typeId === "string" && raw.typeId.trim().length > 0 ? raw.typeId.trim() : null;
}

function classifyWallFiller(
  elements: Elements,
  hostedEl: BimElement,
): {
  readonly category: "window" | "door";
  readonly classId: string | null;
  readonly openingType: string | null;
  readonly glazedLeaf: boolean | null;
  readonly glazingAreaFraction: number | null;
  readonly isGlazedFenestration: boolean;
} {
  const rawEl: Readonly<Record<string, unknown>> = { ...hostedEl };
  const classId = typeof rawEl.classId === "string" ? rawEl.classId : null;
  const openingType =
    typeof rawEl.openingType === "string"
      ? rawEl.openingType
      : (readStringValue(elements, hostedEl, "opening_type") ?? null);
  const category: "door" | "window" = openingType === "door" || classId === "arch.door" ? "door" : "window";
  const glazedLeaf = readBooleanValue(elements, hostedEl, ARCH_SHARED_PARAM.glazedLeaf);
  const glazingFraction = readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.glazingAreaFraction);
  const shgc = readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.shgc);
  const isGlazedFenestration =
    category === "window"
      ? glazingFraction === undefined || glazingFraction > 0
      : isGlazedDoorAssembly(glazedLeaf, glazingFraction, shgc);
  return {
    category,
    classId,
    openingType,
    glazedLeaf: glazedLeaf ?? null,
    glazingAreaFraction: glazingFraction ?? null,
    isGlazedFenestration,
  };
}

interface ExtractedEnvelopeBase {
  readonly thresholds: EnergyThresholds;
  readonly climateZones: readonly string[];
  readonly governingClimateZone: string | null;
  readonly hasConflictingClimateDeterminations: boolean;
  readonly elementCount: number;
  readonly baseMissingThermalIds: readonly string[];
  readonly uncheckedSlabEdgeIds: readonly string[];
  readonly overlappingHostIds: readonly string[];
  readonly coveredRoofIds: ReadonlySet<string>;
  readonly hostedFillersById: ReadonlyMap<string, HostedEnvelopeFillerCheck>;
  readonly fenestrationPool: readonly FenestrationPoolEntry[];
  readonly baseMandatoryFailures: ReadonlyMap<string, readonly MandatoryCapFailure[]>;
  readonly components: readonly AuthoritativeComponent[];
  readonly slabs: readonly AuthoritativeSlab[];
  readonly totalUaProposed: number;
  readonly totalUaReference: number;
  readonly anchorPoint: { readonly x: number; readonly y: number };
  readonly buildBasis: (effectiveClimateZone: string | null) => unknown;
}

function extractEnvelopeBase(model: Pick<ModelState, "elements">): ExtractedEnvelopeBase {
  const elements = model.elements;
  const { choice, resolvedParams, thresholds } = resolveEnergyProvisionState(model);
  const site = siteOf(model);
  const climateZoneSet = new Set<string>();

  const siteCz = site.climate?.climateZone?.trim() || null;
  if (siteCz) climateZoneSet.add(siteCz);

  const modelClimateDeterminations: Array<{
    readonly id: string;
    readonly key: string;
    readonly value: string;
    readonly edition: string | null;
  }> = [];
  const recordedJurisdictions: Array<{ readonly id: string; readonly value: string | number | boolean; readonly edition: string | null }> = [];
  const recordedCodes: Array<{
    readonly id: string;
    readonly key: string;
    readonly value: string | number | boolean;
    readonly edition: string | null;
    readonly inputs: readonly { readonly key: string; readonly value: string | number | boolean | null }[];
  }> = [];

  for (const record of elementsOfKind(elements, "determination").sort((a, b) => a.id.localeCompare(b.id))) {
    if (!stands(elements, record)) continue;
    const det = record.determination;
    if (det?.status !== "recorded" || det.subject?.kind !== "model") continue;
    if (
      (det.key === ENERGY_REMODEL_PARAM.climateZone || det.key === ENERGY_UA_CLIMATE_ZONE_KEY) &&
      typeof det.value === "string" &&
      det.value.trim().length > 0
    ) {
      const val = det.value.trim();
      climateZoneSet.add(val);
      modelClimateDeterminations.push({ id: record.id, key: det.key, value: val, edition: det.edition ?? null });
    }
    if (det.key === JURISDICTION_KEY) {
      recordedJurisdictions.push({ id: record.id, value: det.value, edition: det.edition ?? null });
    } else if (det.key.startsWith(`${CODE_OF_RECORD_KEY}.`)) {
      const discipline = det.key.slice(CODE_OF_RECORD_KEY.length + 1);
      if (discipline === "energy" || discipline === "residential" || discipline === "building") {
        recordedCodes.push({
          id: record.id,
          key: det.key,
          value: det.value,
          edition: det.edition ?? null,
          inputs: (det.inputs ?? []).map((i) => ({ key: i.key, value: i.value ?? null })),
        });
      }
    }
  }

  const roomClimateZones: Array<{ readonly id: string; readonly climateZone: string }> = [];
  for (const r of elementsOfKind(elements, "room").sort((a, b) => a.id.localeCompare(b.id))) {
    if (!stands(elements, r) || !isConditionedResidential(elements, r)) continue;
    const cz = readStringValue(elements, r, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) {
      climateZoneSet.add(cz);
      roomClimateZones.push({ id: r.id, climateZone: cz });
    }
  }

  for (const w of elementsOfKind(elements, "wall")) {
    if (!stands(elements, w) || !isThermalEnvelopeWall(elements, w)) continue;
    const cz = readStringValue(elements, w, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) climateZoneSet.add(cz);
    for (const v of hostVoidsOf(elements, w.id, ORDER_STANDING)) {
      const hostedEl = elements[v.elementId];
      if (hostedEl && hostedEl.kind !== "opening" && v.role === "fill") {
        const fCz = readStringValue(elements, hostedEl, ENERGY_REMODEL_PARAM.climateZone);
        if (fCz) climateZoneSet.add(fCz);
      }
    }
  }
  for (const op of elementsOfKind(elements, "opening")) {
    if (!stands(elements, op)) continue;
    const host = elements[op.hostId];
    if (host?.kind !== "wall" || !stands(elements, host) || !isThermalEnvelopeWall(elements, host)) continue;
    const cz = readStringValue(elements, op, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) climateZoneSet.add(cz);
  }
  for (const s of elementsOfKind(elements, "slab")) {
    if (!stands(elements, s) || !isConditionedResidential(elements, s) || readBooleanValue(elements, s, DECK_PARAM.isWoodDeck)) continue;
    const cz = readStringValue(elements, s, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) climateZoneSet.add(cz);
  }
  for (const r of recordsOfKinds(elements, [ARCH_ROOF_KIND])) {
    if (!stands(elements, r) || !isConditionedResidential(elements, r)) continue;
    const cz = readStringValue(elements, r, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) climateZoneSet.add(cz);
    for (const v of hostVoidsOf(elements, r.id, ORDER_STANDING)) {
      const filler = elements[v.elementId];
      if (v.role === "fill" && filler) {
        const fCz = readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone);
        if (fCz) climateZoneSet.add(fCz);
      }
    }
  }
  for (const c of elementsOfKind(elements, "ceiling")) {
    if (!stands(elements, c) || !isThermalEnvelopeCeiling(elements, c)) continue;
    const cz = readStringValue(elements, c, ENERGY_REMODEL_PARAM.climateZone);
    if (cz) climateZoneSet.add(cz);
    for (const v of hostVoidsOf(elements, c.id, ORDER_STANDING)) {
      const filler = elements[v.elementId];
      if (v.role === "fill" && filler) {
        const fCz = readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone);
        if (fCz) climateZoneSet.add(fCz);
      }
    }
  }

  const distinctDetCz = [...new Set(modelClimateDeterminations.map((d) => d.value))];
  const climateZones = [...climateZoneSet].sort();
  const hasConflictingClimateDeterminations = distinctDetCz.length > 1;
  const governingClimateZone =
    !hasConflictingClimateDeterminations && climateZones.length === 1 ? (climateZones[0] ?? null) : null;

  const missingThermalSet = new Set<string>();
  const uncheckedSlabEdgeIds: string[] = [];
  const overlappingHostSet = new Set<string>();
  const coveredRoofIds = new Set<string>();
  const hostedFillersById = new Map<string, HostedEnvelopeFillerCheck>();
  const fenestrationPool: FenestrationPoolEntry[] = [];
  const baseMandatoryFailures = new Map<string, MandatoryCapFailure[]>();
  const recordBaseMandatoryFailure = (elementId: string, failure: MandatoryCapFailure): void => {
    const existing = baseMandatoryFailures.get(elementId);
    if (existing) existing.push(failure);
    else baseMandatoryFailures.set(elementId, [failure]);
  };

  const components: AuthoritativeComponent[] = [];
  const authSlabs: AuthoritativeSlab[] = [];
  let firstPoint: { readonly x: number; readonly y: number } | null = null;

  const voidClippedByWallAndElement = new Map<string, number>();

  const walls = elementsOfKind(elements, "wall")
    .filter((w) => stands(elements, w) && isThermalEnvelopeWall(elements, w))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((w) => {
      firstPoint ??= elementPoint(w);
      const wallType = readWallThermalType(elements, w);
      const wallMaxU = wallMaxUForType(wallType, thresholds);
      const wallCat = wallCategoryForType(wallType);
      const grossAreaMm2 = wallGrossAreaMm2(w);
      const voids = hostVoidsOf(elements, w.id, ORDER_STANDING);
      const holePolygons = voids.map((v) => wallLevelDatumVoidPolygon(w, v));
      const netAreaMm2 = wallAreaWithVoidPolygonsMm2(w, holePolygons);
      const unionCutMm2 = Math.max(0, grossAreaMm2 - netAreaMm2);

      let sumIndividualCutMm2 = 0;
      const serializedVoids = voids.map((v, idx) => {
        const hole = holePolygons[idx] ?? [];
        const indCutMm2 = Math.max(0, grossAreaMm2 - wallAreaWithVoidPolygonsMm2(w, [hole]));
        sumIndividualCutMm2 += indCutMm2;
        voidClippedByWallAndElement.set(`${w.id}:${v.elementId}`, indCutMm2);

        const hostedEl = elements[v.elementId];
        const classification = hostedEl && hostedEl.kind !== "opening" ? classifyWallFiller(elements, hostedEl) : null;
        if (hostedEl && hostedEl.kind !== "opening" && v.role === "fill" && classification) {
          const fCz = readStringValue(elements, hostedEl, ENERGY_REMODEL_PARAM.climateZone) ?? null;
          const fUSi = readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.thermalTransmittance);
          const fShgc = readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.shgc);
          const fUIp = fUSi !== undefined && fUSi > 0 ? to(qty("thermal_transmittance", fUSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
          const cat = classification.category;
          const maxU = cat === "door" ? thresholds.doorMaxU : thresholds.windowMaxU;
          const midStation = hole.length > 0 ? hole.reduce((s, p) => s + p.x, 0) / hole.length : wallLengthMm(w) / 2;
          const at = liveOpeningWorldPoint(w, { offset: midStation });
          hostedFillersById.set(hostedEl.id, {
            elementId: hostedEl.id,
            hostId: w.id,
            hostKind: "wall",
            category: cat,
            isGlazedFenestration: classification.isGlazedFenestration,
            at,
            uFactor: fUIp,
            shgc: fShgc,
            climateZone: fCz,
            maxU,
          });
          if (fUIp === undefined) {
            missingThermalSet.add(hostedEl.id);
          }
          const areaFt2 = indCutMm2 / MM2_PER_FT2;
          if (classification.isGlazedFenestration || cat === "window") {
            fenestrationPool.push({
              elementId: hostedEl.id,
              label: `Hosted ${cat} ${hostedEl.id}`,
              kind: "vertical",
              isGlazedFenestration: classification.isGlazedFenestration,
              areaFt2,
              uFactor: fUIp,
              shgc: fShgc,
            });
          } else if (fShgc !== undefined && (fShgc <= 0 || fShgc > 1)) {
            recordBaseMandatoryFailure(hostedEl.id, {
              subject: "shgc",
              message: `Hosted ${cat} ${hostedEl.id} SHGC ${round4(fShgc)} must lie in (0, 1]`,
            });
          }
          if (fUIp !== undefined && indCutMm2 > 1e-3) {
            components.push({
              id: hostedEl.id,
              category: cat,
              areaFt2,
              uFactor: fUIp,
              uProp: fUIp,
              uRef: maxU,
            });
          }
        }

        return {
          elementId: v.elementId,
          role: v.role,
          depthMm: v.depthMm ?? null,
          profile: v.profile.map((p) => ({ x: p.x, y: p.y })),
          clippedAreaMm2: indCutMm2,
          fillerTypeId: hostedEl && hostedEl.kind !== "opening" ? typeIdOf(hostedEl) : null,
          fillerCategory: classification?.category ?? null,
          fillerClassId: classification?.classId ?? null,
          fillerOpeningType: classification?.openingType ?? null,
          fillerGlazedLeaf: classification?.glazedLeaf ?? null,
          fillerGlazingAreaFraction: classification?.glazingAreaFraction ?? null,
          fillerUSi:
            hostedEl && hostedEl.kind !== "opening"
              ? (readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.thermalTransmittance) ?? null)
              : null,
          fillerShgc:
            hostedEl && hostedEl.kind !== "opening"
              ? (readNumberValue(elements, hostedEl, ARCH_SHARED_PARAM.shgc) ?? null)
              : null,
          fillerClimateZone:
            hostedEl && hostedEl.kind !== "opening"
              ? (readStringValue(elements, hostedEl, ENERGY_REMODEL_PARAM.climateZone) ?? null)
              : null,
        };
      });

      if (voids.length > 1 && sumIndividualCutMm2 > unionCutMm2 + VOID_OVERLAP_TOL_MM2) {
        overlappingHostSet.add(w.id);
      }

      const uSi = readNumberValue(elements, w, ARCH_SHARED_PARAM.thermalTransmittance);
      const rSi = readNumberValue(elements, w, ARCH_SHARED_PARAM.rValue);
      const wallShgc = readNumberValue(elements, w, ARCH_SHARED_PARAM.shgc);
      const wallGlazingFraction = readNumberValue(elements, w, ARCH_SHARED_PARAM.glazingAreaFraction);
      const isGlazedWall = wallShgc !== undefined || (wallGlazingFraction !== undefined && wallGlazingFraction > 0);
      const cz = readStringValue(elements, w, ENERGY_REMODEL_PARAM.climateZone) ?? null;
      const uIp = uSi !== undefined && uSi > 0 ? to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
      const rIp = rSi !== undefined && rSi > 0 ? to(qty("thermal_resistance_area", rSi, "m2.K/W"), "h.ft2.degF/Btu") : undefined;
      const uProp = uIp ?? (rIp !== undefined ? 1 / rIp : undefined);
      if (uProp === undefined) {
        missingThermalSet.add(w.id);
      }
      const wallAreaFt2 = netAreaMm2 / MM2_PER_FT2;
      if (isGlazedWall) {
        const glazedAreaFt2 =
          wallGlazingFraction !== undefined && wallGlazingFraction > 0 && wallGlazingFraction <= 1
            ? wallAreaFt2 * wallGlazingFraction
            : wallAreaFt2;
        fenestrationPool.push({
          elementId: w.id,
          label: `Glazed wall ${w.id}`,
          kind: "vertical",
          isGlazedFenestration: true,
          areaFt2: glazedAreaFt2,
          uFactor: uProp,
          shgc: wallShgc,
        });
      }
      if (uProp !== undefined && netAreaMm2 > 1e-3) {
        components.push({
          id: w.id,
          category: wallCat,
          areaFt2: wallAreaFt2,
          ...(uIp !== undefined ? { uFactor: uIp } : rIp !== undefined ? { rValue: rIp } : {}),
          uProp,
          uRef: wallMaxU,
        });
      }

      return {
        id: w.id,
        typeId: typeIdOf(w),
        wallThermalType: wallType,
        start: { x: w.start.x, y: w.start.y },
        end: { x: w.end.x, y: w.end.y },
        height: w.height,
        thickness: w.thickness,
        bodyProfile: w.bodyProfile
          ? w.bodyProfile.map((pt) => ({
              atMm: pt.atMm,
              baseMm: pt.baseMm,
              topMm: pt.topMm,
              leftTopMm: pt.leftTopMm ?? null,
              rightTopMm: pt.rightTopMm ?? null,
            }))
          : null,
        voids: serializedVoids,
        grossAreaMm2,
        netAreaMm2,
        uSi: uSi ?? null,
        rSi: rSi ?? null,
        shgc: wallShgc ?? null,
        glazingAreaFraction: wallGlazingFraction ?? null,
        climateZone: cz,
      };
    });

  const openings = elementsOfKind(elements, "opening")
    .flatMap((op) => {
      if (!stands(elements, op)) return [];
      const host = elements[op.hostId];
      if (host?.kind !== "wall" || !stands(elements, host) || !isThermalEnvelopeWall(elements, host)) return [];
      firstPoint ??= liveOpeningWorldPoint(host, op);
      const span = openingSpanOf(elements, op);
      const fromVoid = voidClippedByWallAndElement.get(`${host.id}:${op.id}`);
      const fallbackPoly: readonly Vec2[] = [
        { x: span.a, y: span.lo },
        { x: span.b, y: span.lo },
        { x: span.b, y: span.hi },
        { x: span.a, y: span.hi },
      ];
      const clippedAreaMm2 =
        fromVoid ?? Math.max(0, wallGrossAreaMm2(host) - wallAreaWithVoidPolygonsMm2(host, [fallbackPoly]));
      const uSi = readNumberValue(elements, op, ARCH_SHARED_PARAM.thermalTransmittance);
      const rSi = readNumberValue(elements, op, ARCH_SHARED_PARAM.rValue);
      const shgc = readNumberValue(elements, op, ARCH_SHARED_PARAM.shgc);
      const glazedLeaf = readBooleanValue(elements, op, ARCH_SHARED_PARAM.glazedLeaf);
      const glazingFraction = readNumberValue(elements, op, ARCH_SHARED_PARAM.glazingAreaFraction);
      const cz = readStringValue(elements, op, ENERGY_REMODEL_PARAM.climateZone) ?? null;
      const uIp = uSi !== undefined && uSi > 0 ? to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
      const cat: "door" | "skylight" | "window" =
        op.openingType === "door" ? "door" : op.openingType === "skylight" ? "skylight" : "window";
      const isGlazed =
        cat === "door"
          ? isGlazedDoorAssembly(glazedLeaf, glazingFraction, shgc)
          : glazingFraction === undefined || glazingFraction > 0;
      const uRef = cat === "door" ? thresholds.doorMaxU : cat === "skylight" ? thresholds.skylightMaxU : thresholds.windowMaxU;
      if (uIp === undefined) {
        missingThermalSet.add(op.id);
      }
      const areaFt2 = clippedAreaMm2 / MM2_PER_FT2;
      const label = op.mark ? `${op.openingType} ${op.mark}` : `${op.openingType} ${op.id}`;
      if (cat === "skylight" || cat === "window" || isGlazed) {
        fenestrationPool.push({
          elementId: op.id,
          label,
          kind: cat === "skylight" ? "skylight" : "vertical",
          isGlazedFenestration: isGlazed,
          areaFt2,
          uFactor: uIp,
          shgc,
        });
      } else if (shgc !== undefined && (shgc <= 0 || shgc > 1)) {
        recordBaseMandatoryFailure(op.id, {
          subject: "shgc",
          message: `${label} SHGC ${round4(shgc)} must lie in (0, 1]`,
        });
      }
      if (uIp !== undefined && clippedAreaMm2 > 1e-3) {
        components.push({
          id: op.id,
          category: cat,
          areaFt2,
          uFactor: uIp,
          uProp: uIp,
          uRef,
        });
      }
      return [
        {
          id: op.id,
          typeId: typeIdOf(op),
          hostId: host.id,
          openingType: op.openingType,
          mark: op.mark ?? null,
          offset: op.offset,
          widthMm: op.width,
          heightMm: op.height,
          sillMm: openingSillMm(op, elements),
          span: { a: span.a, b: span.b, lo: span.lo, hi: span.hi },
          clippedAreaMm2,
          glazedLeaf: glazedLeaf ?? null,
          glazingAreaFraction: glazingFraction ?? null,
          uSi: uSi ?? null,
          rSi: rSi ?? null,
          shgc: shgc ?? null,
          climateZone: cz,
        },
      ];
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const slabs = elementsOfKind(elements, "slab")
    .filter((s) => stands(elements, s) && isConditionedResidential(elements, s) && !readBooleanValue(elements, s, DECK_PARAM.isWoodDeck))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((s) => {
      firstPoint ??= elementPoint(s);
      const holes = planHostHoles(elements, s, ORDER_STANDING);
      const netAreaMm2 = slabNetAreaMm2(elements, s);
      const perimeterMm = polygonPerimeterMm(s.outline);
      const edgeR = readNumberValue(elements, s, ENERGY_REMODEL_PARAM.slabEdgeRValue);
      const insulDepthFt = readNumberValue(elements, s, ENERGY_REMODEL_PARAM.slabInsulationDepthFt);
      const rawSlabF = readNumberValue(elements, s, ENERGY_REMODEL_PARAM.slabFFactor);
      const uSi = readNumberValue(elements, s, ARCH_SHARED_PARAM.thermalTransmittance);
      const rSi = readNumberValue(elements, s, ARCH_SHARED_PARAM.rValue);
      const heated = readBooleanValue(elements, s, ENERGY_REMODEL_PARAM.slabHeated) === true;
      const cz = readStringValue(elements, s, ENERGY_REMODEL_PARAM.climateZone) ?? null;

      const uIp = uSi !== undefined && uSi > 0 ? to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
      const rIp = rSi !== undefined && rSi > 0 ? to(qty("thermal_resistance_area", rSi, "m2.K/W"), "h.ft2.degF/Btu") : undefined;
      const fRef = heated ? thresholds.slabHeatedFFactor : thresholds.slabFFactor;
      const minR = heated ? thresholds.slabHeatedMinR : thresholds.slabEdgeMinR;
      const minDepthFt = heated ? thresholds.slabHeatedMinDepthFt : thresholds.slabMinDepthFt;

      if (rawSlabF !== undefined) {
        if (rawSlabF <= 0) {
          uncheckedSlabEdgeIds.push(s.id);
        } else if (perimeterMm > 1e-3) {
          authSlabs.push({
            id: s.id,
            perimeterFt: perimeterMm / FT_MM,
            heated,
            ...(edgeR !== undefined && edgeR >= 0 ? { edgeRValue: edgeR } : {}),
            fProp: rawSlabF,
            fRef,
          });
        }
      } else if (edgeR !== undefined || insulDepthFt !== undefined) {
        const validEdge =
          edgeR !== undefined &&
          edgeR >= 0 &&
          edgeR + 1e-6 >= minR &&
          insulDepthFt !== undefined &&
          insulDepthFt > 0 &&
          insulDepthFt + 1e-6 >= minDepthFt;
        if (!validEdge) {
          uncheckedSlabEdgeIds.push(s.id);
        } else if (perimeterMm > 1e-3) {
          authSlabs.push({
            id: s.id,
            perimeterFt: perimeterMm / FT_MM,
            heated,
            edgeRValue: edgeR,
            fProp: fRef,
            fRef,
          });
        }
      } else if (uIp !== undefined || rIp !== undefined) {
        if (netAreaMm2 > 1e-3) {
          const uProp = uIp ?? 1 / (rIp ?? 1);
          components.push({
            id: s.id,
            category: "floor",
            areaFt2: netAreaMm2 / MM2_PER_FT2,
            ...(uIp !== undefined ? { uFactor: uIp } : rIp !== undefined ? { rValue: rIp } : {}),
            uProp,
            uRef: thresholds.floorMaxU,
          });
        }
      } else {
        missingThermalSet.add(s.id);
      }

      return {
        id: s.id,
        typeId: typeIdOf(s),
        outline: s.outline.map((p) => ({ x: p.x, y: p.y })),
        thickness: s.thickness,
        holes: holes.map((ring) => ring.map((p) => ({ x: p.x, y: p.y }))),
        netAreaMm2,
        perimeterMm,
        heated,
        edgeR: edgeR ?? null,
        insulDepthFt: insulDepthFt ?? null,
        slabF: rawSlabF ?? null,
        uSi: uSi ?? null,
        rSi: rSi ?? null,
        climateZone: cz,
      };
    });

  const standingFloorSlabs: ReadonlyArray<{ readonly zMm: number; readonly solidPieces: readonly (readonly Vec2[])[] }> = elementsOfKind(
    elements,
    "slab",
  )
    .filter((s) => stands(elements, s) && isConditionedResidential(elements, s) && !readBooleanValue(elements, s, DECK_PARAM.isWoodDeck))
    .map((s) => {
      const zMm = levelElevationMm(elements, s.placement?.levelId) + (s.placement?.kind === "area" ? s.placement.offsetMm : 0);
      const holes = planHostHoles(elements, s, ORDER_STANDING);
      const solidPieces = s.outline.length >= 3 ? (holes.length > 0 ? areaConvexPieces(s.outline, holes) : [s.outline]) : [];
      return { zMm, solidPieces };
    });

  const ceilingCoverEntries: Array<{ readonly topZMm: number; readonly solidPieces: readonly (readonly Vec2[])[] }> = [];

  // Evaluate thermal envelope ceilings first so their net solid footprints establish where an attic ceiling bounds conditioned space directly below a roof.
  const ceilings = elementsOfKind(elements, "ceiling")
    .filter((c) => stands(elements, c) && isThermalEnvelopeCeiling(elements, c))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => {
      firstPoint ??= elementPoint(c);
      const nativeHoles = c.holes ?? [];
      const slopeFactor = c.form === "sloped" && c.slope ? Math.hypot(1, c.slope.pitch) : 1;
      const facets: readonly RoofFacetEntry[] = c.outline.length >= 3 ? [{ outline: c.outline, slopeFactor }] : [];
      const hostedVoids = hostVoidsOf(elements, c.id, ORDER_STANDING);
      const allHoles = [...nativeHoles, ...hostedVoids.map((v) => v.profile)];
      const { planMm2: planNetMm2, slopedMm2: slopedNetMm2 } = roofAreaLessHoles(facets, allHoles);

      const openAndNativeHoles = [...nativeHoles, ...hostedVoids.filter((v) => v.role !== "fill").map((v) => v.profile)];
      const baseWithoutFillers = roofAreaLessHoles(facets, openAndNativeHoles);
      const unionFillerPlanMm2 = Math.max(0, baseWithoutFillers.planMm2 - planNetMm2);
      let sumIndividualFillerPlanMm2 = 0;

      if (c.outline.length >= 3 && planNetMm2 > 1e-3) {
        const solidPieces =
          openAndNativeHoles.length > 0 ? areaConvexPieces(c.outline, openAndNativeHoles) : [c.outline];
        const topZMm = levelElevationMm(elements, c.levelId) + c.heightMm + (c.thicknessMm ?? 0);
        if (solidPieces.length > 0) {
          ceilingCoverEntries.push({ topZMm, solidPieces });
        }
      }

      const serializedHostedVoids = hostedVoids.map((v) => {
        const lessThis = roofAreaLessHoles(facets, [...openAndNativeHoles, v.profile]);
        const indPlanMm2 = Math.max(0, baseWithoutFillers.planMm2 - lessThis.planMm2);
        const indSlopedMm2 = Math.max(0, baseWithoutFillers.slopedMm2 - lessThis.slopedMm2);
        const filler = elements[v.elementId];
        if (v.role === "fill") {
          sumIndividualFillerPlanMm2 += indPlanMm2;
          if (filler) {
            const fCz = readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone) ?? null;
            const fUSi = readNumberValue(elements, filler, ARCH_SHARED_PARAM.thermalTransmittance);
            const fShgc = readNumberValue(elements, filler, ARCH_SHARED_PARAM.shgc);
            const fUIp = fUSi !== undefined && fUSi > 0 ? to(qty("thermal_transmittance", fUSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
            const at = v.profile.length > 0 ? ringCenter(v.profile) : elementPoint(c);
            hostedFillersById.set(filler.id, {
              elementId: filler.id,
              hostId: c.id,
              hostKind: "ceiling",
              category: "skylight",
              isGlazedFenestration: true,
              at,
              uFactor: fUIp,
              shgc: fShgc,
              climateZone: fCz,
              maxU: thresholds.skylightMaxU,
            });
            if (fUIp === undefined) {
              missingThermalSet.add(filler.id);
            }
            const areaFt2 = indSlopedMm2 / MM2_PER_FT2;
            fenestrationPool.push({
              elementId: filler.id,
              label: `Hosted skylight ${filler.id}`,
              kind: "skylight",
              isGlazedFenestration: true,
              areaFt2,
              uFactor: fUIp,
              shgc: fShgc,
            });
            if (fUIp !== undefined && indSlopedMm2 > 1e-3) {
              components.push({
                id: filler.id,
                category: "skylight",
                areaFt2,
                uFactor: fUIp,
                uProp: fUIp,
                uRef: thresholds.skylightMaxU,
              });
            }
          } else {
            missingThermalSet.add(v.elementId);
          }
        }
        return {
          elementId: v.elementId,
          role: v.role,
          depthMm: v.depthMm ?? null,
          profile: v.profile.map((p) => ({ x: p.x, y: p.y })),
          clippedPlanMm2: indPlanMm2,
          clippedSlopedMm2: indSlopedMm2,
          fillerTypeId: filler ? typeIdOf(filler) : null,
          fillerUSi: filler ? (readNumberValue(elements, filler, ARCH_SHARED_PARAM.thermalTransmittance) ?? null) : null,
          fillerShgc: filler ? (readNumberValue(elements, filler, ARCH_SHARED_PARAM.shgc) ?? null) : null,
          fillerClimateZone: filler ? (readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone) ?? null) : null,
        };
      });

      if (hostedVoids.filter((v) => v.role === "fill").length > 1 && sumIndividualFillerPlanMm2 > unionFillerPlanMm2 + VOID_OVERLAP_TOL_MM2) {
        overlappingHostSet.add(c.id);
      }

      const uSi = readNumberValue(elements, c, ARCH_SHARED_PARAM.thermalTransmittance);
      const rSi = readNumberValue(elements, c, ARCH_SHARED_PARAM.rValue);
      const cz = readStringValue(elements, c, ENERGY_REMODEL_PARAM.climateZone) ?? null;
      const uIp = uSi !== undefined && uSi > 0 ? to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
      const rIp = rSi !== undefined && rSi > 0 ? to(qty("thermal_resistance_area", rSi, "m2.K/W"), "h.ft2.degF/Btu") : undefined;
      if (uIp === undefined && rIp === undefined) {
        missingThermalSet.add(c.id);
      } else if (slopedNetMm2 > 1e-3) {
        const uProp = uIp ?? 1 / (rIp ?? 1);
        components.push({
          id: c.id,
          category: "ceiling",
          areaFt2: slopedNetMm2 / MM2_PER_FT2,
          ...(uIp !== undefined ? { uFactor: uIp } : rIp !== undefined ? { rValue: rIp } : {}),
          uProp,
          uRef: thresholds.ceilingMaxU,
        });
      }

      return {
        id: c.id,
        typeId: typeIdOf(c),
        levelId: c.levelId,
        outline: c.outline.map((p) => ({ x: p.x, y: p.y })),
        nativeHoles: nativeHoles.map((ring) => ring.map((p) => ({ x: p.x, y: p.y }))),
        hostedVoids: serializedHostedVoids,
        form: c.form,
        heightMm: c.heightMm,
        thicknessMm: c.thicknessMm ?? null,
        slope: c.slope ? { directionDeg: c.slope.directionDeg, pitch: c.slope.pitch } : null,
        planNetAreaMm2: planNetMm2,
        slopedNetAreaMm2: slopedNetMm2,
        uSi: uSi ?? null,
        rSi: rSi ?? null,
        climateZone: cz,
      };
    });

  const roofs = recordsOfKinds(elements, [ARCH_ROOF_KIND])
    .filter((r) => stands(elements, r) && isConditionedResidential(elements, r))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => {
      firstPoint ??= elementPoint(r);
      const { levelId, thicknessMm, baseOffsetMm, outline, nativeHoles, facets, form, slope, zones } = roofFacetsOf(r);
      const roofBaseZMm = levelElevationMm(elements, levelId) + (baseOffsetMm ?? 0);
      const coveringCeilingPieces = ceilingCoverEntries
        .filter((entry) => entry.topZMm <= roofBaseZMm + 300 && roofBaseZMm - entry.topZMm <= 1800)
        .flatMap((entry) => {
          const interveningPieces = standingFloorSlabs
            .filter((s) => entry.topZMm + 50 < s.zMm && s.zMm < roofBaseZMm - 50)
            .flatMap((s) => s.solidPieces);
          if (interveningPieces.length === 0) return entry.solidPieces;
          return entry.solidPieces.flatMap((piece) => areaConvexPieces(piece, interveningPieces));
        });
      const hostedVoids = hostVoidsOf(elements, r.id, ORDER_STANDING);
      const allHoles = [...nativeHoles, ...hostedVoids.map((v) => v.profile)];
      const { planMm2: planNetMm2, slopedMm2: slopedNetMm2 } = roofAreaLessHoles(facets, allHoles);
      const uncoveredByCeiling =
        coveringCeilingPieces.length > 0
          ? roofAreaLessHoles(facets, [...allHoles, ...coveringCeilingPieces])
          : { planMm2: planNetMm2, slopedMm2: slopedNetMm2 };
      if (planNetMm2 > 1e-3 && uncoveredByCeiling.planMm2 <= 1e-3) {
        coveredRoofIds.add(r.id);
      }

      const openAndNativeHoles = [...nativeHoles, ...hostedVoids.filter((v) => v.role !== "fill").map((v) => v.profile)];
      const baseWithoutFillers = roofAreaLessHoles(facets, openAndNativeHoles);
      const unionFillerPlanMm2 = Math.max(0, baseWithoutFillers.planMm2 - planNetMm2);
      let sumIndividualFillerPlanMm2 = 0;

      const serializedHostedVoids = hostedVoids.map((v) => {
        const lessThis = roofAreaLessHoles(facets, [...openAndNativeHoles, v.profile]);
        const indPlanMm2 = Math.max(0, baseWithoutFillers.planMm2 - lessThis.planMm2);
        const indSlopedMm2 = Math.max(0, baseWithoutFillers.slopedMm2 - lessThis.slopedMm2);
        const filler = elements[v.elementId];
        if (v.role === "fill") {
          sumIndividualFillerPlanMm2 += indPlanMm2;
          if (filler) {
            const fCz = readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone) ?? null;
            const fUSi = readNumberValue(elements, filler, ARCH_SHARED_PARAM.thermalTransmittance);
            const fShgc = readNumberValue(elements, filler, ARCH_SHARED_PARAM.shgc);
            const fUIp = fUSi !== undefined && fUSi > 0 ? to(qty("thermal_transmittance", fUSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
            const at = v.profile.length > 0 ? ringCenter(v.profile) : elementPoint(r);
            hostedFillersById.set(filler.id, {
              elementId: filler.id,
              hostId: r.id,
              hostKind: ARCH_ROOF_KIND,
              category: "skylight",
              isGlazedFenestration: true,
              at,
              uFactor: fUIp,
              shgc: fShgc,
              climateZone: fCz,
              maxU: thresholds.skylightMaxU,
            });
            if (fUIp === undefined) {
              missingThermalSet.add(filler.id);
            }
            const areaFt2 = indSlopedMm2 / MM2_PER_FT2;
            fenestrationPool.push({
              elementId: filler.id,
              label: `Hosted skylight ${filler.id}`,
              kind: "skylight",
              isGlazedFenestration: true,
              areaFt2,
              uFactor: fUIp,
              shgc: fShgc,
            });
            if (fUIp !== undefined && indSlopedMm2 > 1e-3) {
              components.push({
                id: filler.id,
                category: "skylight",
                areaFt2,
                uFactor: fUIp,
                uProp: fUIp,
                uRef: thresholds.skylightMaxU,
              });
            }
          } else {
            missingThermalSet.add(v.elementId);
          }
        }
        return {
          elementId: v.elementId,
          role: v.role,
          depthMm: v.depthMm ?? null,
          profile: v.profile.map((p) => ({ x: p.x, y: p.y })),
          clippedPlanMm2: indPlanMm2,
          clippedSlopedMm2: indSlopedMm2,
          fillerTypeId: filler ? typeIdOf(filler) : null,
          fillerUSi: filler ? (readNumberValue(elements, filler, ARCH_SHARED_PARAM.thermalTransmittance) ?? null) : null,
          fillerShgc: filler ? (readNumberValue(elements, filler, ARCH_SHARED_PARAM.shgc) ?? null) : null,
          fillerClimateZone: filler ? (readStringValue(elements, filler, ENERGY_REMODEL_PARAM.climateZone) ?? null) : null,
        };
      });

      if (hostedVoids.filter((v) => v.role === "fill").length > 1 && sumIndividualFillerPlanMm2 > unionFillerPlanMm2 + VOID_OVERLAP_TOL_MM2) {
        overlappingHostSet.add(r.id);
      }

      const uSi = readNumberValue(elements, r, ARCH_SHARED_PARAM.thermalTransmittance);
      const rSi = readNumberValue(elements, r, ARCH_SHARED_PARAM.rValue);
      const cz = readStringValue(elements, r, ENERGY_REMODEL_PARAM.climateZone) ?? null;
      const uIp = uSi !== undefined && uSi > 0 ? to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF") : undefined;
      const rIp = rSi !== undefined && rSi > 0 ? to(qty("thermal_resistance_area", rSi, "m2.K/W"), "h.ft2.degF/Btu") : undefined;
      if (uncoveredByCeiling.slopedMm2 > 1e-3) {
        if (uIp === undefined && rIp === undefined) {
          missingThermalSet.add(r.id);
        } else {
          const uProp = uIp ?? 1 / (rIp ?? 1);
          components.push({
            id: r.id,
            category: "ceiling",
            areaFt2: uncoveredByCeiling.slopedMm2 / MM2_PER_FT2,
            ...(uIp !== undefined ? { uFactor: uIp } : rIp !== undefined ? { rValue: rIp } : {}),
            uProp,
            uRef: thresholds.ceilingMaxU,
          });
        }
      }

      return {
        id: r.id,
        typeId: typeIdOf(r),
        levelId,
        thicknessMm,
        baseOffsetMm,
        outline: outline.map((p) => ({ x: p.x, y: p.y })),
        nativeHoles: nativeHoles.map((ring) => ring.map((p) => ({ x: p.x, y: p.y }))),
        hostedVoids: serializedHostedVoids,
        form,
        slope,
        zones,
        planNetAreaMm2: planNetMm2,
        slopedNetAreaMm2: slopedNetMm2,
        uncoveredSlopedAreaMm2: uncoveredByCeiling.slopedMm2,
        uSi: uSi ?? null,
        rSi: rSi ?? null,
        climateZone: cz,
      };
    });

  const sortedResolvedParameters = [...resolvedParams.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => ({ name, value }));

  const serializedChain = choice.chain.map((layer) => ({
    id: layer.id,
    version: layer.version ?? "1",
    instrument: layer.instrument ?? "",
    edition: layer.edition ?? "",
    jurisdiction: layer.jurisdiction ?? null,
    base: "base" in layer ? layer.base : null,
    parameters: "parameters" in layer ? layer.parameters : null,
    changes: "changes" in layer ? layer.changes : null,
    provisions: "provisions" in layer ? layer.provisions : null,
    notChecked: "not_checked" in layer ? (layer.not_checked ?? null) : null,
  }));

  let totalUaProposed = 0;
  let totalUaReference = 0;
  for (const c of components) {
    totalUaProposed += c.uProp * c.areaFt2;
    totalUaReference += c.uRef * c.areaFt2;
  }
  for (const s of authSlabs) {
    totalUaProposed += s.fProp * s.perimeterFt;
    totalUaReference += s.fRef * s.perimeterFt;
  }

  const elementCount = walls.length + openings.length + slabs.length + roofs.length + ceilings.length + hostedFillersById.size;

  return {
    thresholds,
    climateZones,
    governingClimateZone,
    hasConflictingClimateDeterminations,
    elementCount,
    baseMissingThermalIds: [...missingThermalSet].sort(),
    uncheckedSlabEdgeIds: [...uncheckedSlabEdgeIds].sort(),
    overlappingHostIds: [...overlappingHostSet].sort(),
    coveredRoofIds,
    hostedFillersById,
    fenestrationPool,
    baseMandatoryFailures,
    components,
    slabs: authSlabs,
    totalUaProposed,
    totalUaReference,
    anchorPoint: firstPoint ?? { x: 0, y: 0 },
    buildBasis: (effectiveClimateZone: string | null) => ({
      v: 4,
      provision: {
        provisionSetId: thresholds.provisionSetId,
        provisionLabel: thresholds.provisionLabel,
        chain: serializedChain,
        resolvedParameters: sortedResolvedParameters,
        jurisdictionMatched: thresholds.jurisdictionMatched,
        recordedJurisdictions,
        recordedCodes,
        siteClimate: site.climate ?? null,
        siteClimateZone: siteCz,
        siteDesignConditions: site.designConditions ?? null,
        modelClimateDeterminations,
        roomClimateZones,
        governingClimateZone,
        effectiveClimateZone,
        hasConflictingClimateDeterminations,
        notes: [...thresholds.notes],
        targets: {
          windowMaxU: thresholds.windowMaxU,
          windowUCap: thresholds.windowUCap,
          windowUCapZones6To8: thresholds.windowUCapZones6To8,
          windowShgcCap: thresholds.windowShgcCap,
          shgcCapZones0To3: thresholds.shgcCapZones0To3,
          skylightShgcCapZones0To3: thresholds.skylightShgcCapZones0To3,
          shgcCapZones4To5: thresholds.shgcCapZones4To5,
          doorMaxU: thresholds.doorMaxU,
          skylightMaxU: thresholds.skylightMaxU,
          skylightUCap: thresholds.skylightUCap,
          wallMaxU: thresholds.wallMaxU,
          wallMinR: thresholds.wallMinR,
          massWallMaxU: thresholds.massWallMaxU,
          massWallMinR: thresholds.massWallMinR,
          basementWallMaxU: thresholds.basementWallMaxU,
          basementWallMinR: thresholds.basementWallMinR,
          crawlspaceWallMaxU: thresholds.crawlspaceWallMaxU,
          crawlspaceWallMinR: thresholds.crawlspaceWallMinR,
          ceilingMaxU: thresholds.ceilingMaxU,
          ceilingMinR: thresholds.ceilingMinR,
          floorMaxU: thresholds.floorMaxU,
          floorMinR: thresholds.floorMinR,
          slabEdgeMinR: thresholds.slabEdgeMinR,
          slabHeatedMinR: thresholds.slabHeatedMinR,
          slabMinDepthFt: thresholds.slabMinDepthFt,
          slabHeatedMinDepthFt: thresholds.slabHeatedMinDepthFt,
          slabFFactor: thresholds.slabFFactor,
          slabHeatedFFactor: thresholds.slabHeatedFFactor,
        },
        climateZones,
      },
      walls,
      openings,
      slabs,
      roofs,
      ceilings,
    }),
  };
}

function projectEnvelopeSnapshot(
  base: ExtractedEnvelopeBase,
  studyClimateZone?: string | null,
): EnvelopeSnapshot {
  const { thresholds, climateZones, governingClimateZone, hasConflictingClimateDeterminations, fenestrationPool } = base;
  const normalizedStudyCz = studyClimateZone?.trim() || null;
  const hasClimateZoneConflict =
    hasConflictingClimateDeterminations ||
    climateZones.length > 1 ||
    (normalizedStudyCz !== null && governingClimateZone !== null && normalizedStudyCz !== governingClimateZone);
  const effectiveClimateZone = !hasClimateZoneConflict ? (normalizedStudyCz ?? governingClimateZone) : null;
  const activeShgcRule = shgcRuleForZone(thresholds, effectiveClimateZone);

  const missingSet = new Set<string>(base.baseMissingThermalIds);
  if (activeShgcRule.required) {
    for (const item of fenestrationPool) {
      if (item.isGlazedFenestration && item.shgc === undefined) {
        missingSet.add(item.elementId);
      }
    }
  }

  const mandatoryFailuresMap = new Map<string, MandatoryCapFailure[]>();
  const recordMandatoryFailure = (elementId: string, failure: MandatoryCapFailure): void => {
    const existing = mandatoryFailuresMap.get(elementId);
    if (existing) existing.push(failure);
    else mandatoryFailuresMap.set(elementId, [failure]);
  };
  for (const [id, list] of base.baseMandatoryFailures.entries()) {
    for (const f of list) recordMandatoryFailure(id, f);
  }
  for (const item of fenestrationPool) {
    if (item.shgc !== undefined && (item.shgc <= 0 || item.shgc > 1)) {
      recordMandatoryFailure(item.elementId, {
        subject: "shgc",
        message: `${item.label} SHGC ${round4(item.shgc)} must lie in (0, 1]`,
      });
    }
  }

  const verticalUCap = verticalUCapForZone(thresholds, effectiveClimateZone);
  if (verticalUCap !== null) {
    const vItems = fenestrationPool.filter((i) => i.kind === "vertical" && i.uFactor !== undefined && i.areaFt2 > 0);
    const vArea = vItems.reduce((s, i) => s + i.areaFt2, 0);
    const vWeightedU = vArea > 0 ? vItems.reduce((s, i) => s + (i.uFactor ?? 0) * i.areaFt2, 0) / vArea : 0;
    if (vArea > 0 && vWeightedU > verticalUCap + 1e-6) {
      for (const item of vItems) {
        if ((item.uFactor ?? 0) > verticalUCap + 1e-6) {
          recordMandatoryFailure(item.elementId, {
            subject: "mandatory_u_cap",
            message: `${item.label} U-factor ${round4(item.uFactor ?? 0)} drives area-weighted vertical fenestration U-factor ${round4(vWeightedU)} above mandatory Total UA cap ${verticalUCap} Btu/(h·ft²·°F) (IECC R402.5)`,
          });
        }
      }
    }
  }

  const skyUCap = skylightUCapForZone(thresholds, effectiveClimateZone);
  if (skyUCap !== null) {
    const sItems = fenestrationPool.filter((i) => i.kind === "skylight" && i.uFactor !== undefined && i.areaFt2 > 0);
    const sArea = sItems.reduce((s, i) => s + i.areaFt2, 0);
    const sWeightedU = sArea > 0 ? sItems.reduce((s, i) => s + (i.uFactor ?? 0) * i.areaFt2, 0) / sArea : 0;
    if (sArea > 0 && sWeightedU > skyUCap + 1e-6) {
      for (const item of sItems) {
        if ((item.uFactor ?? 0) > skyUCap + 1e-6) {
          recordMandatoryFailure(item.elementId, {
            subject: "mandatory_u_cap",
            message: `${item.label} U-factor ${round4(item.uFactor ?? 0)} drives area-weighted skylight U-factor ${round4(sWeightedU)} above mandatory Total UA cap ${skyUCap} Btu/(h·ft²·°F) (IECC R402.5)`,
          });
        }
      }
    }
  }

  if (activeShgcRule.cap !== null) {
    const shgcItems = fenestrationPool.filter((i) => {
      if (!i.isGlazedFenestration || i.shgc === undefined || i.shgc <= 0 || i.shgc > 1 || i.areaFt2 <= 0) return false;
      if (
        i.kind === "skylight" &&
        activeShgcRule.skylightExceptionCap !== null &&
        i.shgc <= activeShgcRule.skylightExceptionCap + 1e-6
      ) {
        return false;
      }
      return true;
    });
    const shgcArea = shgcItems.reduce((s, i) => s + i.areaFt2, 0);
    const weightedShgc = shgcArea > 0 ? shgcItems.reduce((s, i) => s + (i.shgc ?? 0) * i.areaFt2, 0) / shgcArea : 0;
    if (shgcArea > 0 && weightedShgc > activeShgcRule.cap + 1e-6) {
      for (const item of shgcItems) {
        if ((item.shgc ?? 0) > activeShgcRule.cap + 1e-6) {
          recordMandatoryFailure(item.elementId, {
            subject: "shgc",
            message: `${item.label} SHGC ${round4(item.shgc ?? 0)} drives area-weighted glazed fenestration SHGC ${round4(weightedShgc)} above screening cap ${activeShgcRule.cap} (Total UA tradeoff does not waive SHGC)`,
          });
        }
      }
    }
  }

  const missingThermalIds = [...missingSet].sort();
  const complete =
    base.elementCount > 0 &&
    missingThermalIds.length === 0 &&
    base.uncheckedSlabEdgeIds.length === 0 &&
    base.overlappingHostIds.length === 0 &&
    !hasClimateZoneConflict &&
    base.components.length <= MAX_UA_COMPONENTS &&
    base.slabs.length <= MAX_UA_SLABS &&
    (base.components.length > 0 || base.slabs.length > 0);
  const passes =
    complete &&
    mandatoryFailuresMap.size === 0 &&
    base.totalUaProposed <= base.totalUaReference + 1e-6;

  return {
    fingerprint: sha384Digest(canonicalBytes(base.buildBasis(effectiveClimateZone))),
    provisionSetId: thresholds.provisionSetId,
    thresholds,
    climateZones,
    governingClimateZone,
    effectiveClimateZone,
    hasConflictingClimateDeterminations,
    hasClimateZoneConflict,
    elementCount: base.elementCount,
    missingThermalIds,
    uncheckedSlabEdgeIds: base.uncheckedSlabEdgeIds,
    overlappingHostIds: base.overlappingHostIds,
    coveredRoofIds: base.coveredRoofIds,
    hostedFillersById: base.hostedFillersById,
    mandatoryCapFailuresById: mandatoryFailuresMap,
    components: base.components,
    slabs: base.slabs,
    totalUaProposed: base.totalUaProposed,
    totalUaReference: base.totalUaReference,
    complete,
    passes,
    anchorPoint: base.anchorPoint,
  };
}

function buildEnvelopeSnapshot(
  model: Pick<ModelState, "elements">,
  studyClimateZone?: string | null,
): EnvelopeSnapshot {
  return projectEnvelopeSnapshot(extractEnvelopeBase(model), studyClimateZone);
}

/**
 * Canonical SHA-384 digest (`sha384:<hex>`) of a model's standing conditioned
 * residential envelope assemblies (exact geometry, voids, types, areas,
 * perimeters, glazing attributes, and thermal U/R/F/SHGC values) together with
 * the active resolved energy provision set, amendment chain, parameters, site
 * climate, study climate zone, and governing code and jurisdiction records.
 */
export function computeEnergyEnvelopeFingerprint(
  model: Pick<ModelState, "elements">,
  options: { readonly climateZone?: string } = {},
): string {
  return buildEnvelopeSnapshot(model, options.climateZone).fingerprint;
}

const UA_CATEGORIES = [
  "wall",
  "mass_wall",
  "basement_wall",
  "crawlspace_wall",
  "window",
  "door",
  "skylight",
  "ceiling",
  "floor",
] as const;

const uaComponentSchema = z
  .strictObject({
    id: z.string().min(1).max(80),
    category: z.enum(UA_CATEGORIES),
    area_ft2: z.number().positive(),
    u_factor: z.number().positive().optional(),
    r_value: z.number().positive().optional(),
    reference_u_factor: z.number().positive().optional(),
    note: z.string().max(160).optional(),
  })
  .refine((c) => c.u_factor !== undefined || c.r_value !== undefined, {
    message: "Supply either u_factor or r_value for each envelope component.",
  });

const uaSlabSchema = z.strictObject({
  id: z.string().min(1).max(80),
  perimeter_ft: z.number().positive(),
  heated: z.boolean().default(false),
  f_factor: z.number().positive().optional(),
  reference_f_factor: z.number().positive().optional(),
  edge_r_value: z.number().min(0).optional(),
});

export const energyUaTradeoffInput = z.strictObject({
  climate_zone: z.string().min(1).max(32).optional(),
  components: z.array(uaComponentSchema).max(MAX_UA_COMPONENTS).optional(),
  slabs: z.array(uaSlabSchema).max(MAX_UA_SLABS).default([]),
});

export type EnergyUaTradeoffInput = z.output<typeof energyUaTradeoffInput>;

/**
 * Extracts exact unrounded `EnergyUaTradeoffInput` from a model's standing
 * conditioned residential envelope elements using the authoritative model
 * envelope evaluator. Throws if any conditioned element lacks thermal values,
 * has overlapping hosted cuts, has conflicting climate zones, or has an
 * incomplete/failing slab edge without a stated `residential.slab_f_factor`.
 */
export function extractModelEnergyUaInput(
  model: Pick<ModelState, "elements">,
  options: { readonly climateZone?: string } = {},
): EnergyUaTradeoffInput {
  const snapshot = buildEnvelopeSnapshot(model, options.climateZone);
  if (snapshot.hasConflictingClimateDeterminations || snapshot.climateZones.length > 1) {
    throw new Error(
      `Cannot extract Total UA inputs while the model states conflicting climate zones (${snapshot.climateZones.join(", ")}).`,
    );
  }
  if (snapshot.hasClimateZoneConflict) {
    throw new Error(
      `Cannot extract Total UA inputs: requested climate zone (${options.climateZone}) conflicts with model climate zone (${snapshot.governingClimateZone}).`,
    );
  }
  if (snapshot.missingThermalIds.length > 0) {
    throw new Error(
      `Cannot extract Total UA inputs while conditioned envelope elements lack required thermal U/R/SHGC values: ${snapshot.missingThermalIds.join(", ")}.`,
    );
  }
  if (snapshot.uncheckedSlabEdgeIds.length > 0) {
    throw new Error(
      `Cannot extract Total UA inputs while slab-edge assemblies lack valid R-value/insulation depth or ${ENERGY_REMODEL_PARAM.slabFFactor}: ${snapshot.uncheckedSlabEdgeIds.join(", ")}.`,
    );
  }
  if (snapshot.overlappingHostIds.length > 0) {
    throw new Error(
      `Cannot extract Total UA inputs while hosted openings or skylights overlap on: ${snapshot.overlappingHostIds.join(", ")}.`,
    );
  }

  const components: Array<z.input<typeof uaComponentSchema>> = snapshot.components.map((c) => ({
    id: c.id,
    category: c.category,
    area_ft2: c.areaFt2,
    ...(c.uFactor !== undefined ? { u_factor: c.uFactor } : c.rValue !== undefined ? { r_value: c.rValue } : {}),
  }));

  const slabs: Array<z.input<typeof uaSlabSchema>> = snapshot.slabs.map((s) => ({
    id: s.id,
    perimeter_ft: s.perimeterFt,
    heated: s.heated,
    f_factor: s.fProp,
    ...(s.edgeRValue !== undefined ? { edge_r_value: s.edgeRValue } : {}),
  }));

  const cz = snapshot.effectiveClimateZone ?? undefined;
  return energyUaTradeoffInput.parse({
    ...(cz ? { climate_zone: cz } : {}),
    components,
    slabs,
  });
}

function defaultRefUForCategory(category: z.output<typeof uaComponentSchema>["category"], t: EnergyThresholds): number {
  switch (category) {
    case "wall":
      return t.wallMaxU;
    case "mass_wall":
      return t.massWallMaxU;
    case "basement_wall":
      return t.basementWallMaxU;
    case "crawlspace_wall":
      return t.crawlspaceWallMaxU;
    case "window":
      return t.windowMaxU;
    case "door":
      return t.doorMaxU;
    case "skylight":
      return t.skylightMaxU;
    case "ceiling":
      return t.ceilingMaxU;
    case "floor":
      return t.floorMaxU;
  }
}

function inputsMatchSnapshot(
  components: readonly z.output<typeof uaComponentSchema>[],
  slabs: readonly z.output<typeof uaSlabSchema>[],
  snapshot: EnvelopeSnapshot,
): boolean {
  if (!snapshot.complete) return false;
  if (components.length !== snapshot.components.length || slabs.length !== snapshot.slabs.length) return false;
  const thresholds = snapshot.thresholds;

  const modelCompById = new Map<string, AuthoritativeComponent>();
  for (const mc of snapshot.components) {
    modelCompById.set(`${mc.id}\0${mc.category}`, mc);
  }
  for (const c of components) {
    if (c.reference_u_factor !== undefined) {
      const expectedRef = defaultRefUForCategory(c.category, thresholds);
      if (Math.abs(c.reference_u_factor - expectedRef) > 1e-6) return false;
    }
    const mc = modelCompById.get(`${c.id}\0${c.category}`);
    if (!mc) return false;
    const areaTol = Math.max(1e-3, mc.areaFt2 * 1e-4);
    const cUProp = c.u_factor ?? 1 / (c.r_value ?? 1);
    const uaTol = Math.max(1e-4, mc.uProp * mc.areaFt2 * 1e-4);
    if (Math.abs(c.area_ft2 - mc.areaFt2) > areaTol) return false;
    if (Math.abs(cUProp * c.area_ft2 - mc.uProp * mc.areaFt2) > uaTol) return false;
  }

  const modelSlabById = new Map<string, AuthoritativeSlab>();
  for (const ms of snapshot.slabs) {
    modelSlabById.set(`${ms.id}\0${String(ms.heated)}`, ms);
  }
  for (const s of slabs) {
    const expectedFRef = s.heated ? thresholds.slabHeatedFFactor : thresholds.slabFFactor;
    if (s.reference_f_factor !== undefined && Math.abs(s.reference_f_factor - expectedFRef) > 1e-6) return false;
    if (s.f_factor === undefined) return false;
    const ms = modelSlabById.get(`${s.id}\0${String(s.heated)}`);
    if (!ms) return false;
    const perimTol = Math.max(1e-3, ms.perimeterFt * 1e-4);
    const uaTol = Math.max(1e-4, ms.fProp * ms.perimeterFt * 1e-4);
    if (Math.abs(s.perimeter_ft - ms.perimeterFt) > perimTol) return false;
    if (Math.abs(s.f_factor * s.perimeter_ft - ms.fProp * ms.perimeterFt) > uaTol) return false;
  }

  return true;
}

/**
 * Builds canonical `InputRef[]` entries for a model-level Total UA tradeoff
 * `record_determination` / `supersede_determination` record after verifying that
 * the authoritative model envelope passes Total UA and mandatory IECC R402.5 /
 * R402.1.2 caps under its resolved energy provision set.
 */
export function energyUaDeterminationInputs(
  model: Pick<ModelState, "elements">,
  detail?: {
    readonly passes?: boolean;
    readonly envelopeFingerprint?: string | null;
    readonly provisionSetId?: string;
    readonly climateZone?: string | null;
    readonly totalUaProposed?: number;
    readonly totalUaReference?: number;
  },
): readonly InputRef[] {
  if (detail?.passes === false) {
    throw new Error("Cannot build passing Total UA tradeoff determination inputs from a failing UA calculation.");
  }
  const snapshot = buildEnvelopeSnapshot(model, detail?.climateZone);
  if (snapshot.elementCount === 0) {
    throw new Error("Cannot build Total UA tradeoff determination inputs for a model with no conditioned residential envelope elements.");
  }
  if (snapshot.hasConflictingClimateDeterminations || snapshot.climateZones.length > 1) {
    throw new Error(
      `Cannot build Total UA tradeoff determination inputs while the model states conflicting climate zones (${snapshot.climateZones.join(", ")}).`,
    );
  }
  if (snapshot.hasClimateZoneConflict) {
    throw new Error(
      `UA calculation climate zone (${detail?.climateZone}) does not match the model's stated climate zone (${snapshot.governingClimateZone}).`,
    );
  }
  if (snapshot.missingThermalIds.length > 0) {
    throw new Error(
      `Cannot build Total UA tradeoff determination inputs while conditioned envelope elements lack required thermal U/R/SHGC values: ${snapshot.missingThermalIds.join(", ")}.`,
    );
  }
  if (snapshot.uncheckedSlabEdgeIds.length > 0) {
    throw new Error(
      `Cannot build Total UA tradeoff determination inputs while slab-edge assemblies lack valid R-value/insulation depth or ${ENERGY_REMODEL_PARAM.slabFFactor}: ${snapshot.uncheckedSlabEdgeIds.join(", ")}.`,
    );
  }
  if (snapshot.overlappingHostIds.length > 0) {
    throw new Error(
      `Cannot build Total UA tradeoff determination inputs while hosted openings or skylights overlap on: ${snapshot.overlappingHostIds.join(", ")}.`,
    );
  }
  if (snapshot.mandatoryCapFailuresById.size > 0) {
    const firstMsg = [...snapshot.mandatoryCapFailuresById.values()][0]?.[0]?.message ?? "mandatory fenestration cap exceeded";
    throw new Error(`Model envelope violates mandatory IECC fenestration limits (${firstMsg}); cannot build passing determination inputs.`);
  }
  if (!snapshot.passes) {
    throw new Error(
      `Model envelope fails Total UA tradeoff (${round2(snapshot.totalUaProposed)} > ${round2(snapshot.totalUaReference)} Btu/(h·°F)); cannot build passing determination inputs.`,
    );
  }
  if (detail?.envelopeFingerprint !== undefined) {
    if (detail.envelopeFingerprint === null || detail.envelopeFingerprint !== snapshot.fingerprint) {
      throw new Error("UA calculation envelope_fingerprint is missing or does not match the current model envelope and provisions.");
    }
  }
  if (detail?.provisionSetId !== undefined && detail.provisionSetId !== snapshot.provisionSetId) {
    throw new Error(
      `UA calculation provision set (${detail.provisionSetId}) does not match the model's resolved energy provision set (${snapshot.provisionSetId}).`,
    );
  }
  const cz = snapshot.effectiveClimateZone ?? undefined;
  const authPropR = round2(snapshot.totalUaProposed);
  const authRefR = round2(snapshot.totalUaReference);
  if (
    (detail?.totalUaProposed !== undefined && Math.abs(detail.totalUaProposed - authPropR) > 0.02) ||
    (detail?.totalUaReference !== undefined && Math.abs(detail.totalUaReference - authRefR) > 0.02)
  ) {
    throw new Error(
      `Supplied UA totals (${detail?.totalUaProposed ?? "?"} / ${detail?.totalUaReference ?? "?"}) do not match authoritative model UA totals (${authPropR} / ${authRefR}).`,
    );
  }
  return [
    { key: ENERGY_UA_FINGERPRINT_KEY, value: snapshot.fingerprint },
    { key: ENERGY_UA_PROVISION_SET_KEY, value: snapshot.provisionSetId },
    ...(cz ? [{ key: ENERGY_UA_CLIMATE_ZONE_KEY, value: cz }] : []),
    { key: "total_ua_proposed", value: authPropR, unit: "Btu/h" },
    { key: "total_ua_reference", value: authRefR, unit: "Btu/h" },
  ];
}

/** Worked example: slightly higher window U-factor offset by higher attic and wall insulation. */
export const ENERGY_UA_TRADEOFF_EXAMPLE: z.input<typeof energyUaTradeoffInput> = {
  climate_zone: "4C",
  components: [
    { id: "ext-walls", category: "wall", area_ft2: 1400, r_value: 25, reference_u_factor: 0.045, note: "2x6 R-21 + CI R-4" },
    { id: "windows", category: "window", area_ft2: 260, u_factor: 0.34, reference_u_factor: 0.3 },
    { id: "front-door", category: "door", area_ft2: 21, u_factor: 0.18, reference_u_factor: 0.2 },
    { id: "attic-ceiling", category: "ceiling", area_ft2: 1600, r_value: 60, reference_u_factor: 0.026 },
    { id: "crawl-floor", category: "floor", area_ft2: 1600, r_value: 30, reference_u_factor: 0.033 },
  ],
  slabs: [],
};

export interface UaLineBreakdown {
  readonly id: string;
  readonly kind: "component" | "slab";
  readonly category: string;
  readonly magnitude: number;
  readonly unitLabel: "ft²" | "ft";
  readonly proposedFactor: number;
  readonly referenceFactor: number;
  readonly uaProposed: number;
  readonly uaReference: number;
  readonly marginPct: number;
}

export interface EnergyUaTradeoffDetail {
  readonly status: "pass" | "fail";
  readonly passes: boolean;
  readonly uaUnit: "Btu/(h·°F)";
  readonly totalUaProposed: number;
  readonly totalUaReference: number;
  readonly marginUa: number;
  readonly marginPct: number;
  readonly climateZone: string | null;
  readonly provisionSetId: string;
  readonly envelopeFingerprint: string | null;
  readonly determinationInputs: readonly InputRef[] | null;
  readonly notice: string;
  readonly lines: readonly UaLineBreakdown[];
}

export const ENERGY_UA_TRADEOFF_CALC = defineCalc({
  id: ENERGY_REMODEL_CALC_ID,
  version: "1.1.0",
  domain: RESIDENTIAL_PACK_ID,
  title: "Residential Total UA Tradeoff (IECC R402.1.5 method)",
  summary:
    "Compares proposed whole-envelope UA = Σ(U·A) + Σ(F·P) against reference assembly UA targets from stated values or screening defaults, and emits a SHA-384 envelope+provision fingerprint when run against a matching complete model. No energy code tables are embedded; verify local energy code / ORSC for permit work.",
  codeFamily: null,
  needsModel: false,
  readsGivenModel: true,
  input: energyUaTradeoffInput,
  example: ENERGY_UA_TRADEOFF_EXAMPLE,
  run(raw, ctx) {
    const input = energyUaTradeoffInput.parse(raw);
    const snapshot = ctx.model ? buildEnvelopeSnapshot(ctx.model, input.climate_zone) : null;
    const thresholds = snapshot?.thresholds ?? resolveEnergyThresholds(undefined);
    const lines: UaLineBreakdown[] = [];
    const steps: Array<{ readonly label: string; readonly detail: string; readonly cite: readonly typeof cite[] }> = [];
    const cite = {
      source: "method" as const,
      code: "IECC R402.1.5 Total UA Tradeoff",
      edition: "2021",
      clause: "R402.1.5 (screening)",
      detail: thresholds.notice,
      text: `Total UA sum Σ(U_i·A_i) + Σ(F_slab·P_slab) ≤ Σ(U_ref,i·A_i) + Σ(F_ref·P_slab) — ${thresholds.notice}`,
    };

    const exceedsAutoCap =
      snapshot !== null &&
      (snapshot.components.length > MAX_UA_COMPONENTS || snapshot.slabs.length > MAX_UA_SLABS);

    const resolvedComponents: z.output<typeof uaComponentSchema>[] =
      input.components ??
      (snapshot?.complete && !exceedsAutoCap
        ? snapshot.components.map((c) =>
            uaComponentSchema.parse({
              id: c.id,
              category: c.category,
              area_ft2: c.areaFt2,
              ...(c.uFactor !== undefined ? { u_factor: c.uFactor } : c.rValue !== undefined ? { r_value: c.rValue } : {}),
            }),
          )
        : []);
    const resolvedSlabs: z.output<typeof uaSlabSchema>[] =
      input.components === undefined && input.slabs.length === 0 && snapshot?.complete && !exceedsAutoCap
        ? snapshot.slabs.map((s) =>
            uaSlabSchema.parse({
              id: s.id,
              perimeter_ft: s.perimeterFt,
              heated: s.heated,
              f_factor: s.fProp,
              ...(s.edgeRValue !== undefined ? { edge_r_value: s.edgeRValue } : {}),
            }),
          )
        : input.slabs;

    if (resolvedComponents.length === 0 && resolvedSlabs.length === 0) {
      const reason = !snapshot
        ? "Supply components, or run residential.energy_ua_tradeoff against a model with conditioned residential envelope elements."
        : exceedsAutoCap
          ? `Model envelope exceeds automatic Total UA extraction bounds (${snapshot.components.length}/${MAX_UA_COMPONENTS} components, ${snapshot.slabs.length}/${MAX_UA_SLABS} slabs).`
          : snapshot.hasConflictingClimateDeterminations || snapshot.climateZones.length > 1
            ? `Model states conflicting climate zones (${snapshot.climateZones.join(", ")}); align model climate zones first.`
            : snapshot.hasClimateZoneConflict
              ? `Input climate_zone (${input.climate_zone}) does not match model climate zone (${snapshot.governingClimateZone}).`
              : snapshot.missingThermalIds.length > 0
                ? `Model has conditioned envelope elements missing required thermal U/R/SHGC values: ${snapshot.missingThermalIds.join(", ")}.`
                : snapshot.uncheckedSlabEdgeIds.length > 0
                  ? `Model has slab-edge assemblies lacking valid R-value/insulation depth or ${ENERGY_REMODEL_PARAM.slabFFactor}: ${snapshot.uncheckedSlabEdgeIds.join(", ")}.`
                  : snapshot.overlappingHostIds.length > 0
                    ? `Model has overlapping hosted openings or skylights: ${snapshot.overlappingHostIds.join(", ")}.`
                    : "Model contains no conditioned residential envelope elements.";
      const detail: EnergyUaTradeoffDetail = {
        status: "fail",
        passes: false,
        uaUnit: "Btu/(h·°F)",
        totalUaProposed: 0,
        totalUaReference: 0,
        marginUa: 0,
        marginPct: 0,
        climateZone: input.climate_zone?.trim() ?? null,
        provisionSetId: thresholds.provisionSetId,
        envelopeFingerprint: null,
        determinationInputs: null,
        notice: thresholds.notice,
        lines: [],
      };
      return {
        values: [
          { key: "status", label: "Total UA tradeoff status", value: "fail", unit: null, cite: [cite] },
          { key: ENERGY_UA_PROVISION_SET_KEY, label: "Active energy provision set", value: thresholds.provisionSetId, unit: null, cite: [cite] },
        ],
        steps: [],
        issues: [{ severity: "error", message: reason, cite: [cite] }],
        detail,
      };
    }

    let totalUaProposed = 0;
    let totalUaReference = 0;
    let hasUncheckedTabletopSlab = false;

    for (const c of resolvedComponents) {
      const uProp = c.u_factor ?? 1 / (c.r_value ?? 1);
      const uRef = c.reference_u_factor ?? defaultRefUForCategory(c.category, thresholds);
      const uaProp = uProp * c.area_ft2;
      const uaRef = uRef * c.area_ft2;
      const marginPct = uaRef > 0 ? ((uaRef - uaProp) / uaRef) * 100 : 0;
      totalUaProposed += uaProp;
      totalUaReference += uaRef;
      lines.push({
        id: c.id,
        kind: "component",
        category: c.category,
        magnitude: round4(c.area_ft2),
        unitLabel: "ft²",
        proposedFactor: round4(uProp),
        referenceFactor: round4(uRef),
        uaProposed: round2(uaProp),
        uaReference: round2(uaRef),
        marginPct: round2(marginPct),
      });
      steps.push({
        label: `${c.id} (${c.category})`,
        detail: `${round2(c.area_ft2)} ft² × U=${round4(uProp)} = ${round2(uaProp)} vs ref U=${round4(uRef)} → ${round2(uaRef)} Btu/(h·°F) (${round2(marginPct)}% margin).`,
        cite: [cite],
      });
    }

    const warnings: Array<{ readonly severity: "error" | "warning" | "info"; readonly message: string; readonly cite: readonly typeof cite[] }> = [];
    for (const s of resolvedSlabs) {
      const fRef = s.reference_f_factor ?? (s.heated ? thresholds.slabHeatedFFactor : thresholds.slabFFactor);
      const minR = s.heated ? thresholds.slabHeatedMinR : thresholds.slabEdgeMinR;
      if (s.f_factor === undefined && s.edge_r_value !== undefined && s.edge_r_value + 1e-6 < minR) {
        hasUncheckedTabletopSlab = true;
        warnings.push({
          severity: "error",
          message: `Slab ${s.id}: edge_r_value R-${s.edge_r_value} is below screening target R-${minR} and lacks an explicit f_factor for Total UA tradeoff.`,
          cite: [cite],
        });
      } else if (s.f_factor === undefined) {
        warnings.push({
          severity: "warning",
          message: `Slab ${s.id}: no explicit F-factor supplied; used screening reference F=${fRef} Btu/(h·ft·°F). ${thresholds.notice}`,
          cite: [cite],
        });
      }
      const fProp = s.f_factor ?? fRef;
      const uaProp = fProp * s.perimeter_ft;
      const uaRef = fRef * s.perimeter_ft;
      const marginPct = uaRef > 0 ? ((uaRef - uaProp) / uaRef) * 100 : 0;
      totalUaProposed += uaProp;
      totalUaReference += uaRef;
      lines.push({
        id: s.id,
        kind: "slab",
        category: s.heated ? "slab_heated" : "slab",
        magnitude: round4(s.perimeter_ft),
        unitLabel: "ft",
        proposedFactor: round4(fProp),
        referenceFactor: round4(fRef),
        uaProposed: round2(uaProp),
        uaReference: round2(uaRef),
        marginPct: round2(marginPct),
      });
      steps.push({
        label: `${s.id} (${s.heated ? "heated slab" : "slab"})`,
        detail: `${round2(s.perimeter_ft)} ft × F=${round4(fProp)} = ${round2(uaProp)} vs ref F=${round4(fRef)} → ${round2(uaRef)} Btu/(h·°F) (${round2(marginPct)}% margin).`,
        cite: [cite],
      });
    }

    const climateZone = input.climate_zone?.trim() ?? snapshot?.governingClimateZone ?? null;
    let envelopeFingerprint: string | null = null;
    let hasModelMandatoryFailure = false;
    if (snapshot) {
      if (snapshot.hasConflictingClimateDeterminations || snapshot.climateZones.length > 1) {
        warnings.push({
          severity: "warning",
          message: `Model states conflicting climate zones (${snapshot.climateZones.join(", ")}); ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (snapshot.hasClimateZoneConflict) {
        warnings.push({
          severity: "warning",
          message: `Input climate_zone (${input.climate_zone}) does not match model climate zone (${snapshot.governingClimateZone}); ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (snapshot.elementCount === 0) {
        warnings.push({
          severity: "info",
          message: `Model contains no conditioned residential envelope elements; ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (snapshot.missingThermalIds.length > 0) {
        warnings.push({
          severity: "warning",
          message: `Model has conditioned envelope elements missing required thermal U/R/SHGC values (${snapshot.missingThermalIds.join(", ")}); ${ENERGY_UA_FINGERPRINT_KEY} is withheld until complete.`,
          cite: [cite],
        });
      } else if (snapshot.uncheckedSlabEdgeIds.length > 0) {
        warnings.push({
          severity: "warning",
          message: `Model has slab-edge assemblies lacking valid R-value/insulation depth or ${ENERGY_REMODEL_PARAM.slabFFactor} (${snapshot.uncheckedSlabEdgeIds.join(", ")}); ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (snapshot.overlappingHostIds.length > 0) {
        warnings.push({
          severity: "warning",
          message: `Model has overlapping hosted openings or skylights (${snapshot.overlappingHostIds.join(", ")}); ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (!inputsMatchSnapshot(resolvedComponents, resolvedSlabs, snapshot)) {
        warnings.push({
          severity: "info",
          message: `Supplied UA components, slabs, or reference targets differ from the model's authoritative envelope and resolved provisions; ${ENERGY_UA_FINGERPRINT_KEY} is withheld.`,
          cite: [cite],
        });
      } else if (snapshot.mandatoryCapFailuresById.size > 0) {
        hasModelMandatoryFailure = true;
        for (const list of snapshot.mandatoryCapFailuresById.values()) {
          for (const f of list) {
            warnings.push({ severity: "error", message: `${f.message}. ${thresholds.notice}`, cite: [cite] });
          }
        }
      } else {
        envelopeFingerprint = snapshot.fingerprint;
      }
    }

    const totalUaPropR = round2(totalUaProposed);
    const totalUaRefR = round2(totalUaReference);
    const marginUa = round2(totalUaReference - totalUaProposed);
    const marginPct = totalUaReference > 0 ? round2(((totalUaReference - totalUaProposed) / totalUaReference) * 100) : 0;
    const uaSumPasses = totalUaProposed <= totalUaReference + 1e-6;
    const passes = uaSumPasses && !hasUncheckedTabletopSlab && !hasModelMandatoryFailure;
    const status: EnergyUaTradeoffDetail["status"] = passes ? "pass" : "fail";

    const determinationInputs: readonly InputRef[] | null =
      passes && snapshot?.passes === true && envelopeFingerprint !== null
        ? [
            { key: ENERGY_UA_FINGERPRINT_KEY, value: envelopeFingerprint },
            { key: ENERGY_UA_PROVISION_SET_KEY, value: thresholds.provisionSetId },
            ...(climateZone ? [{ key: ENERGY_UA_CLIMATE_ZONE_KEY, value: climateZone }] : []),
            { key: "total_ua_proposed", value: round2(snapshot.totalUaProposed), unit: "Btu/h" },
            { key: "total_ua_reference", value: round2(snapshot.totalUaReference), unit: "Btu/h" },
          ]
        : null;

    const issues = [
      ...warnings,
      ...(!uaSumPasses
        ? [
            {
              severity: "error" as const,
              message: `Total proposed UA (${totalUaPropR} Btu/(h·°F)) exceeds reference UA (${totalUaRefR} Btu/(h·°F)) by ${round2(totalUaProposed - totalUaReference)} Btu/(h·°F) (${marginPct}% margin). ${thresholds.notice}`,
              cite: [cite],
            },
          ]
        : []),
    ];

    const detail: EnergyUaTradeoffDetail = {
      status,
      passes,
      uaUnit: "Btu/(h·°F)",
      totalUaProposed: totalUaPropR,
      totalUaReference: totalUaRefR,
      marginUa,
      marginPct,
      climateZone,
      provisionSetId: thresholds.provisionSetId,
      envelopeFingerprint,
      determinationInputs,
      notice: thresholds.notice,
      lines,
    };

    return {
      values: [
        { key: "status", label: "Total UA tradeoff status", value: status, unit: null, cite: [cite] },
        // The unit registry represents conductance as power divided by a temperature difference.
        { key: "ua_temperature_difference", label: "Temperature difference for both heat flows", value: 1, unit: "delta_degF", cite: [cite] },
        { key: "total_ua_proposed", label: "Proposed heat flow at ΔT = 1 °F", value: totalUaPropR, unit: "Btu/h", cite: [cite] },
        { key: "total_ua_reference", label: "Reference heat flow at ΔT = 1 °F", value: totalUaRefR, unit: "Btu/h", cite: [cite] },
        { key: "margin_pct", label: "UA margin (positive = pass)", value: marginPct, unit: "%" as const, cite: [cite] },
        { key: ENERGY_UA_PROVISION_SET_KEY, label: "Active energy provision set", value: thresholds.provisionSetId, unit: null, cite: [cite] },
        ...(envelopeFingerprint !== null
          ? [{ key: ENERGY_UA_FINGERPRINT_KEY, label: "Model envelope & provision fingerprint", value: envelopeFingerprint, unit: null, cite: [cite] }]
          : []),
      ],
      steps,
      issues,
      detail,
    };
  },
});

export const UA_AUDIT_CACHE_KEY = "residential.energy.ua_audit";

export interface UaTradeoffAudit {
  readonly fingerprintStatus: "current" | "stale" | "not recorded";
  readonly uaPassed: boolean;
  readonly hasInvalidPassRecord: boolean;
  readonly currentFingerprint: string;
  readonly thresholds: EnergyThresholds;
  readonly governingClimateZone: string | null;
  readonly effectiveClimateZone: string | null;
  readonly overlappingHostIds: readonly string[];
  readonly coveredRoofIds: ReadonlySet<string>;
  readonly hostedFillersById: ReadonlyMap<string, HostedEnvelopeFillerCheck>;
  readonly mandatoryCapFailuresById: ReadonlyMap<string, readonly MandatoryCapFailure[]>;
  readonly anchorPoint: { readonly x: number; readonly y: number };
  readonly invalidByRecordId: ReadonlyMap<string, string>;
}

type ParsedUniqueInput<T> =
  | { readonly status: "missing" }
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "conflict"; readonly reason: string };

function readUniqueInputString(inputs: readonly InputRef[], keys: readonly string[], label: string): ParsedUniqueInput<string> {
  const matched: string[] = [];
  for (const input of inputs) {
    if (!keys.includes(input.key)) continue;
    if (typeof input.value !== "string" || input.value.trim().length === 0) {
      return { status: "conflict", reason: `carries a blank or non-text ${label} input` };
    }
    matched.push(input.value.trim());
  }
  const unique = [...new Set(matched)];
  const [onlyValue] = unique;
  if (onlyValue === undefined) return { status: "missing" };
  if (unique.length > 1) {
    return { status: "conflict", reason: `carries contradictory ${label} inputs (${unique.join(" vs ")})` };
  }
  return { status: "ok", value: onlyValue };
}

function readUniqueInputNumber(inputs: readonly InputRef[], key: string): ParsedUniqueInput<number> {
  const matched: number[] = [];
  for (const input of inputs) {
    if (input.key !== key) continue;
    if (typeof input.value !== "number" || !Number.isFinite(input.value)) {
      return { status: "conflict", reason: `carries a non-numeric ${key} input` };
    }
    matched.push(input.value);
  }
  const [first] = matched;
  if (first === undefined) return { status: "missing" };
  if (matched.some((v) => Math.abs(v - first) > 1e-6)) {
    return { status: "conflict", reason: `carries contradictory ${key} inputs (${matched.join(" vs ")})` };
  }
  return { status: "ok", value: first };
}

export function auditWithExtractedBase(
  model: Pick<ModelState, "elements">,
  partial: boolean,
): { readonly audit: UaTradeoffAudit; readonly effectiveSnapshot: EnvelopeSnapshot } {
  const extractedBase = extractEnvelopeBase(model);
  const baseSnapshot = projectEnvelopeSnapshot(extractedBase);
  const snapshotCache = new Map<string, EnvelopeSnapshot>([[baseSnapshot.effectiveClimateZone ?? "", baseSnapshot]]);
  const snapshotForZone = (cz: string | null): EnvelopeSnapshot => {
    const key = cz?.trim() ?? "";
    const cached = snapshotCache.get(key);
    if (cached) return cached;
    const built = projectEnvelopeSnapshot(extractedBase, cz);
    snapshotCache.set(key, built);
    return built;
  };

  const invalidByRecordId = new Map<string, string>();
  const studyCzFromRecords = new Set<string>();
  let validCount = 0;
  let hasExplicitFail = false;

  for (const record of elementsOfKind(model.elements, "determination").sort((a, b) => a.id.localeCompare(b.id))) {
    if (!stands(model.elements, record)) continue;
    const det = record.determination;
    if (det?.status !== "recorded") continue;
    if (det.key !== ENERGY_REMODEL_CALC_ID && det.key !== ENERGY_UA_PASS_DETERMINATION_KEY) continue;
    if (det.subject?.kind !== "model") {
      if (det.value === true || det.value === "pass") {
        invalidByRecordId.set(
          record.id,
          `Recorded Total UA tradeoff determination ${record.id} uses subject kind "${det.subject?.kind ?? "unknown"}" instead of "model" and cannot suppress envelope screening targets`,
        );
      }
      continue;
    }
    if (det.value === false || det.value === "fail") {
      hasExplicitFail = true;
      continue;
    }
    if (det.value !== true && det.value !== "pass") continue;

    const inputs = Array.isArray(det.inputs) ? det.inputs : [];
    const czParsed = readUniqueInputString(inputs, [ENERGY_UA_CLIMATE_ZONE_KEY, ENERGY_REMODEL_PARAM.climateZone], ENERGY_UA_CLIMATE_ZONE_KEY);
    if (czParsed.status === "ok") {
      studyCzFromRecords.add(czParsed.value);
    }

    if (partial) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is not checked on a partial model slice; load the full envelope and determinations before relying on it`,
      );
      continue;
    }

    const fpParsed = readUniqueInputString(inputs, [ENERGY_UA_FINGERPRINT_KEY, "residential.envelope_fingerprint"], ENERGY_UA_FINGERPRINT_KEY);
    if (fpParsed.status === "conflict") {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} ${fpParsed.reason}; rerun ${ENERGY_REMODEL_CALC_ID} and record one current fingerprint`,
      );
      continue;
    }
    if (fpParsed.status === "missing") {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is missing ${ENERGY_UA_FINGERPRINT_KEY} and is not checked against the current envelope and energy provisions; rerun ${ENERGY_REMODEL_CALC_ID} and record a current fingerprint`,
      );
      continue;
    }
    const recordedFp = fpParsed.value;

    const parsedDigest = parseContentDigest(recordedFp);
    if (!parsedDigest || (parsedDigest.alg !== "sha384" && parsedDigest.alg !== "sha512")) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} carries an unsupported ${ENERGY_UA_FINGERPRINT_KEY} digest format; record a sha384 or sha512 content digest from ${ENERGY_REMODEL_CALC_ID}`,
      );
      continue;
    }

    const propParsed = readUniqueInputNumber(inputs, "total_ua_proposed");
    if (propParsed.status === "conflict") {
      invalidByRecordId.set(record.id, `Recorded Total UA tradeoff determination ${record.id} ${propParsed.reason}`);
      continue;
    }
    const refParsed = readUniqueInputNumber(inputs, "total_ua_reference");
    if (refParsed.status === "conflict") {
      invalidByRecordId.set(record.id, `Recorded Total UA tradeoff determination ${record.id} ${refParsed.reason}`);
      continue;
    }
    const proposedUa = propParsed.status === "ok" ? propParsed.value : null;
    const referenceUa = refParsed.status === "ok" ? refParsed.value : null;
    if (proposedUa !== null && referenceUa !== null && proposedUa > referenceUa + 1e-6) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} states proposed UA (${proposedUa}) above reference UA (${referenceUa}) and cannot suppress component targets`,
      );
      continue;
    }

    const provParsed = readUniqueInputString(inputs, [ENERGY_UA_PROVISION_SET_KEY, "residential.provision_set_id"], ENERGY_UA_PROVISION_SET_KEY);
    if (provParsed.status === "conflict") {
      invalidByRecordId.set(record.id, `Recorded Total UA tradeoff determination ${record.id} ${provParsed.reason}`);
      continue;
    }
    if (provParsed.status === "ok" && provParsed.value !== baseSnapshot.thresholds.provisionSetId) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is stale: active energy provisions changed from ${provParsed.value} to ${baseSnapshot.thresholds.provisionSetId}; rerun ${ENERGY_REMODEL_CALC_ID} and refresh the determination`,
      );
      continue;
    }

    if (czParsed.status === "conflict") {
      invalidByRecordId.set(record.id, `Recorded Total UA tradeoff determination ${record.id} ${czParsed.reason}`);
      continue;
    }

    if (baseSnapshot.hasConflictingClimateDeterminations || baseSnapshot.climateZones.length > 1) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is stale: model states conflicting climate zone values (${baseSnapshot.climateZones.join(", ")}); align model climate zones, rerun ${ENERGY_REMODEL_CALC_ID}, and refresh the determination`,
      );
      continue;
    }

    const recordedCz = czParsed.status === "ok" ? czParsed.value : null;
    if (recordedCz !== null && baseSnapshot.governingClimateZone !== null && recordedCz !== baseSnapshot.governingClimateZone) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is stale: study climate zone ${recordedCz} does not match current model climate zone ${baseSnapshot.governingClimateZone}; rerun ${ENERGY_REMODEL_CALC_ID} and refresh the determination`,
      );
      continue;
    }

    const recordSnapshot =
      recordedCz !== null && baseSnapshot.governingClimateZone === null
        ? snapshotForZone(recordedCz)
        : baseSnapshot;

    if (recordSnapshot.elementCount === 0) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is stale: the model currently has no conditioned residential envelope elements`,
      );
      continue;
    }

    if (recordSnapshot.missingThermalIds.length > 0) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is incomplete: conditioned envelope elements (${recordSnapshot.missingThermalIds.join(", ")}) lack required thermal U/R/SHGC values`,
      );
      continue;
    }

    if (recordSnapshot.uncheckedSlabEdgeIds.length > 0) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is incomplete: slab-edge assemblies (${recordSnapshot.uncheckedSlabEdgeIds.join(", ")}) lack valid R-value/insulation depth or ${ENERGY_REMODEL_PARAM.slabFFactor}`,
      );
      continue;
    }

    if (recordSnapshot.overlappingHostIds.length > 0) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} cannot verify overlapping hosted openings or skylights on (${recordSnapshot.overlappingHostIds.join(", ")})`,
      );
      continue;
    }

    if (recordedFp !== recordSnapshot.fingerprint) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} is stale: current envelope inputs or active energy provisions no longer match the recorded study fingerprint; rerun ${ENERGY_REMODEL_CALC_ID} and refresh the determination`,
      );
      continue;
    }

    if (recordSnapshot.mandatoryCapFailuresById.size > 0) {
      const firstMsg = [...recordSnapshot.mandatoryCapFailuresById.values()][0]?.[0]?.message ?? "mandatory fenestration cap exceeded";
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} violates mandatory IECC fenestration limits (${firstMsg})`,
      );
      continue;
    }

    if (!recordSnapshot.passes) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} does not pass authoritative model Total UA (${round2(recordSnapshot.totalUaProposed)} > ${round2(recordSnapshot.totalUaReference)} Btu/(h·°F)); cannot suppress component targets`,
      );
      continue;
    }

    if (
      (proposedUa !== null && Math.abs(proposedUa - round2(recordSnapshot.totalUaProposed)) > 0.05) ||
      (referenceUa !== null && Math.abs(referenceUa - round2(recordSnapshot.totalUaReference)) > 0.05)
    ) {
      invalidByRecordId.set(
        record.id,
        `Recorded Total UA tradeoff determination ${record.id} states UA totals (${proposedUa ?? "?"} / ${referenceUa ?? "?"}) that do not match current model UA totals (${round2(recordSnapshot.totalUaProposed)} / ${round2(recordSnapshot.totalUaReference)})`,
      );
      continue;
    }

    validCount += 1;
  }

  const [soleRecordedStudyCz] = studyCzFromRecords.size === 1 ? [...studyCzFromRecords] : [];
  const effectiveSnapshot =
    baseSnapshot.governingClimateZone === null &&
    !baseSnapshot.hasConflictingClimateDeterminations &&
    baseSnapshot.climateZones.length === 0 &&
    soleRecordedStudyCz !== undefined
      ? snapshotForZone(soleRecordedStudyCz)
      : baseSnapshot;

  return {
    effectiveSnapshot,
    audit: {
      fingerprintStatus: invalidByRecordId.size ? "stale" : validCount ? "current" : "not recorded",
      uaPassed: !hasExplicitFail && validCount > 0 && invalidByRecordId.size === 0,
      hasInvalidPassRecord: invalidByRecordId.size > 0,
      currentFingerprint: effectiveSnapshot.fingerprint,
      thresholds: effectiveSnapshot.thresholds,
      governingClimateZone: effectiveSnapshot.governingClimateZone,
      effectiveClimateZone: effectiveSnapshot.effectiveClimateZone,
      overlappingHostIds: effectiveSnapshot.overlappingHostIds,
      coveredRoofIds: effectiveSnapshot.coveredRoofIds,
      hostedFillersById: effectiveSnapshot.hostedFillersById,
      mandatoryCapFailuresById: effectiveSnapshot.mandatoryCapFailuresById,
      anchorPoint: effectiveSnapshot.anchorPoint,
      invalidByRecordId,
    },
  };
}

export function auditRecordedUaTradeoff(model: Pick<ModelState, "elements">, partial = false): UaTradeoffAudit {
  return auditWithExtractedBase(model, partial).audit;
}

/**
 * Flags conditioned residential exterior envelope elements missing thermal
 * values (U-factor / R-value / applicable-zone SHGC / slab insulation depth),
 * exceeding mandatory 2021 IECC R402.5 / R402.1.2 area-weighted fenestration
 * caps, failing prescriptive screening defaults when no current fingerprinted
 * whole-building Total UA tradeoff pass is recorded, or relying on a stale /
 * unfingerprinted Total UA determination.
 */
export const ENVELOPE_THERMAL_CHECK_RULE: ScreeningRule = {
  id: ENERGY_REMODEL_LINT.envelopeThermalCheck,
  version: 4,
  pack: RESIDENTIAL_PACK_ID,
  severity: "warning",
  title: "Conditioned residential envelope element missing U-factor/R-value, failing screening target, or relying on a stale Total UA tradeoff study",
  scope: "element",
  get kinds() {
    return [
      ...new Set(["wall", "opening", "slab", "ceiling", ARCH_ROOF_KIND, "determination", ...envelopeVoidKinds()]),
    ] as NonNullable<ScreeningRule["kinds"]>;
  },
  get reads() {
    return [
      ...new Set([
        "wall",
        "opening",
        "slab",
        "ceiling",
        ARCH_ROOF_KIND,
        "room",
        "site",
        "component",
        "level",
        "organization",
        "element_type",
        "determination",
        ...envelopeVoidKinds(),
      ]),
    ] as NonNullable<ScreeningRule["reads"]>;
  },
  run(ctx, el, screened) {
    const elements = ctx.model.elements;
    if (!stands(elements, el)) return;

    const uaAudit = ctx.once(UA_AUDIT_CACHE_KEY, () => auditRecordedUaTradeoff(ctx.model, Boolean(ctx.partial)));
    const { thresholds, uaPassed, hasInvalidPassRecord, effectiveClimateZone } = uaAudit;
    const shgcRule = shgcRuleForZone(thresholds, effectiveClimateZone);
    const flag = (elementIds: readonly string[], at: { readonly x: number; readonly y: number }, problem: string, subject?: string): void =>
      emitFinding(ctx, el, {
        rule: ENERGY_REMODEL_LINT.envelopeThermalCheck,
        ...(subject ? { subject } : {}),
        severity: "warning",
        elementIds,
        at,
        message: `${problem} (${thresholds.provisionLabel}; ${thresholds.notice}).`,
      });

    if (el.kind === "determination") {
      const staleProblem = uaAudit.invalidByRecordId.get(el.id);
      if (staleProblem) {
        flag([el.id], uaAudit.anchorPoint, staleProblem, "ua_tradeoff_determination");
      }
      return;
    }

    const hostedFiller = el.kind !== "opening" ? uaAudit.hostedFillersById.get(el.id) : undefined;
    if (hostedFiller) {
      screened?.();
      const uaSuffix = hasInvalidPassRecord
        ? `while recorded ${ENERGY_REMODEL_CALC_ID} study is stale or unverified`
        : `with no recorded ${ENERGY_REMODEL_CALC_ID} pass`;
      const mandatoryFailures = uaAudit.mandatoryCapFailuresById.get(el.id) ?? [];
      for (const mf of mandatoryFailures) {
        flag([el.id, hostedFiller.hostId], hostedFiller.at, mf.message, mf.subject);
      }
      if (hostedFiller.uFactor === undefined) {
        flag(
          [el.id, hostedFiller.hostId],
          hostedFiller.at,
          `Hosted ${hostedFiller.category} ${el.id} on ${hostedFiller.hostId} is missing ${ARCH_SHARED_PARAM.thermalTransmittance}`,
        );
      } else if (
        !uaPassed &&
        !mandatoryFailures.some((m) => m.subject === "mandatory_u_cap") &&
        hostedFiller.uFactor > hostedFiller.maxU + 1e-6
      ) {
        flag(
          [el.id, hostedFiller.hostId],
          hostedFiller.at,
          `Hosted ${hostedFiller.category} ${el.id} U-factor ${round4(hostedFiller.uFactor)} exceeds screening target ${hostedFiller.maxU} Btu/(h·ft²·°F) ${uaSuffix}`,
        );
      }
      if (hostedFiller.isGlazedFenestration && hostedFiller.shgc === undefined && shgcRule.required) {
        flag(
          [el.id, hostedFiller.hostId],
          hostedFiller.at,
          `Hosted ${hostedFiller.category} ${el.id} on ${hostedFiller.hostId} is missing ${ARCH_SHARED_PARAM.shgc} in climate zone ${effectiveClimateZone}`,
          "shgc",
        );
      }
      return;
    }

    if (!isConditionedResidential(elements, el)) return;
    if (el.kind === "slab" && readBooleanValue(elements, el, DECK_PARAM.isWoodDeck)) return;

    const uaSuffix = hasInvalidPassRecord
      ? `while recorded ${ENERGY_REMODEL_CALC_ID} study is stale or unverified`
      : `with no recorded ${ENERGY_REMODEL_CALC_ID} pass`;

    const uSi = readNumberValue(elements, el, ARCH_SHARED_PARAM.thermalTransmittance);
    const rSi = readNumberValue(elements, el, ARCH_SHARED_PARAM.rValue);
    const uFactor = uSi === undefined ? undefined : to(qty("thermal_transmittance", uSi, "W/m2.K"), "Btu/h.ft2.degF");
    const rValue = rSi === undefined ? undefined : to(qty("thermal_resistance_area", rSi, "m2.K/W"), "h.ft2.degF/Btu");

    if (el.kind === "wall") {
      if (!isThermalEnvelopeWall(elements, el)) return;
      screened?.();
      const pt = elementPoint(el);
      const wallType = readWallThermalType(elements, el);
      const wallMaxU = wallMaxUForType(wallType, thresholds);
      const wallLabel = wallType === "wood_frame" ? "Exterior wall" : `${wallType.replace("_", "-")} wall`;
      if (uaAudit.overlappingHostIds.includes(el.id)) {
        flag([el.id], pt, `${wallLabel} ${el.id} has overlapping hosted openings; separate overlapping cuts before relying on Total UA tradeoff`, "overlapping_openings");
      }
      const wallShgc = readNumberValue(elements, el, ARCH_SHARED_PARAM.shgc);
      const wallGlazingFraction = readNumberValue(elements, el, ARCH_SHARED_PARAM.glazingAreaFraction);
      const isGlazedWall = wallShgc !== undefined || (wallGlazingFraction !== undefined && wallGlazingFraction > 0);
      if (isGlazedWall && wallShgc === undefined && shgcRule.required) {
        flag([el.id], pt, `${wallLabel} ${el.id} is glazed and missing ${ARCH_SHARED_PARAM.shgc} in climate zone ${effectiveClimateZone}`, "shgc");
      }
      for (const mf of uaAudit.mandatoryCapFailuresById.get(el.id) ?? []) {
        flag([el.id], pt, mf.message, mf.subject);
      }
      if (!((uFactor !== undefined && uFactor > 0) || (rValue !== undefined && rValue > 0))) {
        flag([el.id], pt, `${wallLabel} ${el.id} is missing ${ARCH_SHARED_PARAM.thermalTransmittance} or ${ARCH_SHARED_PARAM.rValue}`);
        return;
      }
      if (uaPassed) return;
      const effU = uFactor !== undefined && uFactor > 0 ? uFactor : rValue !== undefined && rValue > 0 ? 1 / rValue : undefined;
      if (effU !== undefined && effU > wallMaxU + 1e-6) {
        flag([el.id], pt, `${wallLabel} ${el.id} U-factor ${round4(effU)} exceeds screening target ${wallMaxU} Btu/(h·ft²·°F) ${uaSuffix}`);
      }
      return;
    }

    if (el.kind === "opening") {
      const host = elements[el.hostId];
      if (host?.kind !== "wall" || !isThermalEnvelopeWall(elements, host)) return;
      screened?.();
      const pt = liveOpeningWorldPoint(host, el);
      const label = el.mark ? `${el.openingType} ${el.mark}` : `${el.openingType} ${el.id}`;
      const shgc = readNumberValue(elements, el, ARCH_SHARED_PARAM.shgc);
      const glazedLeaf = readBooleanValue(elements, el, ARCH_SHARED_PARAM.glazedLeaf);
      const glazingFraction = readNumberValue(elements, el, ARCH_SHARED_PARAM.glazingAreaFraction);
      const isGlazed =
        el.openingType === "door"
          ? isGlazedDoorAssembly(glazedLeaf, glazingFraction, shgc)
          : glazingFraction === undefined || glazingFraction > 0;
      const mandatoryFailures = uaAudit.mandatoryCapFailuresById.get(el.id) ?? [];
      for (const mf of mandatoryFailures) {
        flag([el.id, host.id], pt, mf.message, mf.subject);
      }

      if (!(uFactor !== undefined && uFactor > 0)) {
        flag([el.id, host.id], pt, `${label} on exterior wall ${host.id} is missing ${ARCH_SHARED_PARAM.thermalTransmittance}`);
      } else if (!uaPassed && !mandatoryFailures.some((m) => m.subject === "mandatory_u_cap")) {
        const maxU =
          el.openingType === "door"
            ? thresholds.doorMaxU
            : el.openingType === "skylight"
              ? thresholds.skylightMaxU
              : thresholds.windowMaxU;
        if (uFactor > maxU + 1e-6) {
          flag([el.id, host.id], pt, `${label} U-factor ${round4(uFactor)} exceeds screening target ${maxU} Btu/(h·ft²·°F) ${uaSuffix}`);
        }
      }

      if (isGlazed && shgc === undefined && shgcRule.required) {
        flag([el.id, host.id], pt, `${label} on exterior wall ${host.id} is missing ${ARCH_SHARED_PARAM.shgc} in climate zone ${effectiveClimateZone}`, "shgc");
      }
      return;
    }

    if (el.kind === "slab") {
      screened?.();
      const pt = elementPoint(el);
      const edgeR = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.slabEdgeRValue);
      const insulDepthFt = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.slabInsulationDepthFt);
      const rawSlabF = readNumberValue(elements, el, ENERGY_REMODEL_PARAM.slabFFactor);
      const heated = readBooleanValue(elements, el, ENERGY_REMODEL_PARAM.slabHeated) === true;
      const fRef = heated ? thresholds.slabHeatedFFactor : thresholds.slabFFactor;
      const minR = heated ? thresholds.slabHeatedMinR : thresholds.slabEdgeMinR;
      const minDepthFt = heated ? thresholds.slabHeatedMinDepthFt : thresholds.slabMinDepthFt;

      if (rawSlabF !== undefined) {
        if (rawSlabF <= 0) {
          flag([el.id], pt, `Residential slab ${el.id} states non-positive ${ENERGY_REMODEL_PARAM.slabFFactor} (${rawSlabF}); supply a positive perimeter F-factor`);
          return;
        }
        if (!uaPassed && rawSlabF > fRef + 1e-6) {
          flag([el.id], pt, `${heated ? "Heated" : "Unheated"} slab ${el.id} F-factor ${round4(rawSlabF)} exceeds screening target ${fRef} Btu/(h·ft·°F) ${uaSuffix}`);
        }
        if (!uaPassed && edgeR !== undefined && edgeR >= 0 && edgeR + 1e-6 < minR) {
          flag([el.id], pt, `${heated ? "Heated" : "Unheated"} slab ${el.id} edge R-${edgeR} is below screening target R-${minR} ${uaSuffix}`, "slab_edge_r");
        }
        if (!uaPassed && insulDepthFt !== undefined && insulDepthFt + 1e-6 < minDepthFt) {
          flag([el.id], pt, `${heated ? "Heated" : "Unheated"} slab ${el.id} edge insulation depth ${insulDepthFt} ft is below screening target ${minDepthFt} ft ${uaSuffix}`, "slab_insulation_depth");
        }
        return;
      }

      if (edgeR !== undefined || insulDepthFt !== undefined) {
        if (edgeR === undefined || edgeR < 0) {
          flag(
            [el.id],
            pt,
            `${heated ? "Heated" : "Unheated"} slab ${el.id} states ${ENERGY_REMODEL_PARAM.slabInsulationDepthFt} without a valid ${ENERGY_REMODEL_PARAM.slabEdgeRValue} or ${ENERGY_REMODEL_PARAM.slabFFactor}`,
            "slab_edge_r",
          );
        } else if (edgeR + 1e-6 < minR) {
          flag(
            [el.id],
            pt,
            `${heated ? "Heated" : "Unheated"} slab ${el.id} edge R-${edgeR} is below screening target R-${minR} and lacks ${ENERGY_REMODEL_PARAM.slabFFactor} for Total UA tradeoff`,
          );
        }
        if (insulDepthFt === undefined || insulDepthFt <= 0) {
          flag(
            [el.id],
            pt,
            `${heated ? "Heated" : "Unheated"} slab ${el.id} is missing ${ENERGY_REMODEL_PARAM.slabInsulationDepthFt} (target ${minDepthFt} ft) and lacks ${ENERGY_REMODEL_PARAM.slabFFactor} for Total UA tradeoff`,
            "slab_insulation_depth",
          );
        } else if (insulDepthFt + 1e-6 < minDepthFt) {
          flag(
            [el.id],
            pt,
            `${heated ? "Heated" : "Unheated"} slab ${el.id} edge insulation depth ${insulDepthFt} ft is below screening target ${minDepthFt} ft and lacks ${ENERGY_REMODEL_PARAM.slabFFactor} for Total UA tradeoff`,
            "slab_insulation_depth",
          );
        }
        return;
      }

      if (!((uFactor !== undefined && uFactor > 0) || (rValue !== undefined && rValue > 0))) {
        flag([el.id], pt, `Residential slab ${el.id} is missing ${ENERGY_REMODEL_PARAM.slabEdgeRValue}, ${ENERGY_REMODEL_PARAM.slabFFactor}, ${ARCH_SHARED_PARAM.rValue}, or ${ARCH_SHARED_PARAM.thermalTransmittance}`);
        return;
      }
      if (!uaPassed) {
        const effU = uFactor !== undefined && uFactor > 0 ? uFactor : rValue !== undefined && rValue > 0 ? 1 / rValue : undefined;
        if (effU !== undefined && effU > thresholds.floorMaxU + 1e-6) {
          flag([el.id], pt, `Residential floor slab ${el.id} U-factor ${round4(effU)} exceeds screening target ${thresholds.floorMaxU} Btu/(h·ft²·°F) ${uaSuffix}`);
        }
      }
      return;
    }

    if (el.kind === "ceiling") {
      if (!isThermalEnvelopeCeiling(elements, el)) return;
      screened?.();
      const pt = elementPoint(el);
      if (uaAudit.overlappingHostIds.includes(el.id)) {
        flag([el.id], pt, `Residential ceiling ${el.id} has overlapping hosted skylights; separate overlapping cuts before relying on Total UA tradeoff`, "overlapping_skylights");
      }
      if (!((uFactor !== undefined && uFactor > 0) || (rValue !== undefined && rValue > 0))) {
        flag([el.id], pt, `Residential ceiling ${el.id} is missing ${ARCH_SHARED_PARAM.thermalTransmittance} or ${ARCH_SHARED_PARAM.rValue}`);
        return;
      }
      if (uaPassed) return;
      const effU = uFactor !== undefined && uFactor > 0 ? uFactor : rValue !== undefined && rValue > 0 ? 1 / rValue : undefined;
      if (effU !== undefined && effU > thresholds.ceilingMaxU + 1e-6) {
        flag([el.id], pt, `Residential ceiling ${el.id} U-factor ${round4(effU)} exceeds screening target ${thresholds.ceilingMaxU} Btu/(h·ft²·°F) ${uaSuffix}`);
      }
      return;
    }

    const kind: string = el.kind;
    if (kind === ARCH_ROOF_KIND) {
      const pt = elementPoint(el);
      if (uaAudit.overlappingHostIds.includes(el.id)) {
        flag([el.id], pt, `Residential roof/ceiling ${el.id} has overlapping hosted skylights; separate overlapping cuts before relying on Total UA tradeoff`, "overlapping_skylights");
      }
      if (uaAudit.coveredRoofIds.has(el.id)) return;
      screened?.();
      if (!((uFactor !== undefined && uFactor > 0) || (rValue !== undefined && rValue > 0))) {
        flag([el.id], pt, `Residential roof/ceiling ${el.id} is missing ${ARCH_SHARED_PARAM.thermalTransmittance} or ${ARCH_SHARED_PARAM.rValue}`);
        return;
      }
      if (uaPassed) return;
      const effU = uFactor !== undefined && uFactor > 0 ? uFactor : rValue !== undefined && rValue > 0 ? 1 / rValue : undefined;
      if (effU !== undefined && effU > thresholds.ceilingMaxU + 1e-6) {
        flag([el.id], pt, `Residential roof/ceiling ${el.id} U-factor ${round4(effU)} exceeds screening target ${thresholds.ceilingMaxU} Btu/(h·ft²·°F) ${uaSuffix}`);
      }
    }
  },
};

const uaAuditReadInputSchema = z.strictObject({}).optional();

export interface EnergyUaAuditReadResult {
  readonly format: "residential.energy-ua-audit/v1";
  readonly fingerprintStatus: UaTradeoffAudit["fingerprintStatus"];
  readonly uaPassed: boolean;
  readonly hasInvalidPassRecord: boolean;
  readonly currentFingerprint: string;
  readonly envelopeFingerprint: string | null;
  readonly provisionSetId: string;
  readonly provisionLabel: string;
  readonly governingClimateZone: string | null;
  readonly effectiveClimateZone: string | null;
  readonly climateZones: readonly string[];
  readonly complete: boolean;
  readonly envelopePassesUa: boolean;
  readonly totalUaProposed: number;
  readonly totalUaReference: number;
  readonly uaUnit: "Btu/(h·°F)";
  readonly elementCount: number;
  readonly missingThermalIds: readonly string[];
  readonly uncheckedSlabEdgeIds: readonly string[];
  readonly overlappingHostIds: readonly string[];
  readonly invalidDeterminations: readonly { readonly id: string; readonly reason: string }[];
}

export const ENERGY_UA_AUDIT_READ: PackReadDef = {
  id: ENERGY_UA_AUDIT_READ_ID,
  label: "Residential Total UA envelope fingerprint and recorded determination audit",
  run(model: ModelState, raw: unknown, scope) {
    const parsed = uaAuditReadInputSchema.safeParse(raw);
    if (!parsed.success) {
      return { refused: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    }
    if (scope && !scope.complete) {
      return { refused: "This audit needs the whole model. Set reads: { all: true }." };
    }
    const { audit, effectiveSnapshot } = auditWithExtractedBase(model, false);
    const result: EnergyUaAuditReadResult = {
      format: "residential.energy-ua-audit/v1",
      fingerprintStatus: audit.fingerprintStatus,
      uaPassed: audit.uaPassed,
      hasInvalidPassRecord: audit.hasInvalidPassRecord,
      currentFingerprint: effectiveSnapshot.fingerprint,
      envelopeFingerprint: effectiveSnapshot.complete ? effectiveSnapshot.fingerprint : null,
      provisionSetId: effectiveSnapshot.provisionSetId,
      provisionLabel: effectiveSnapshot.thresholds.provisionLabel,
      governingClimateZone: effectiveSnapshot.governingClimateZone,
      effectiveClimateZone: effectiveSnapshot.effectiveClimateZone,
      climateZones: effectiveSnapshot.climateZones,
      complete: effectiveSnapshot.complete,
      envelopePassesUa: effectiveSnapshot.passes,
      totalUaProposed: round2(effectiveSnapshot.totalUaProposed),
      totalUaReference: round2(effectiveSnapshot.totalUaReference),
      uaUnit: "Btu/(h·°F)",
      elementCount: effectiveSnapshot.elementCount,
      missingThermalIds: effectiveSnapshot.missingThermalIds,
      uncheckedSlabEdgeIds: effectiveSnapshot.uncheckedSlabEdgeIds,
      overlappingHostIds: effectiveSnapshot.overlappingHostIds,
      invalidDeterminations: [...audit.invalidByRecordId.entries()].map(([id, reason]) => ({ id, reason })),
    };
    return result;
  },
};

export const ENERGY_REMODEL_CALCS = [ENERGY_UA_TRADEOFF_CALC] as const;
