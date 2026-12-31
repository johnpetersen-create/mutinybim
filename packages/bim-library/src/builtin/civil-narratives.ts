// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_UNIT_SYSTEM,
  type SheetTableGraphics,
  type SpecSheetSection,
  type SpecSheetTableSpec,
  type UnitSystem,
} from "@permitzip/bim-kernel";

/**
 * Reusable, versioned Civil Narrative & Specification Table Blocks
 * (Issue #319 Scope Item 2).
 *
 * Provides structured multi-column civil construction notes, utility notes,
 * E&SC construction sequence, stabilization/seeding schedule tables, and
 * site-plan certification/approval blocks that flow cleanly onto Arch D sheets
 * and bind honestly to live model quantities (reporting `"not modeled"` when
 * a quantity is absent or zero — never fabricating numbers).
 *
 * 100% original synthetic Apache-2.0 engineering content: zero copyrighted
 * DOT/municipal verbatim text, zero real client/parcel data.
 */

export type CivilNarrativeCategory = "general_notes" | "utilities" | "esc" | "certification";
export type CivilNarrativeKind = "spec_sheet" | "table";

export const CIVIL_NARRATIVE_IDS = {
  generalNotes: "civil_general_notes",
  utilityNotes: "civil_utility_notes",
  escSequence: "civil_esc_sequence",
  escSeedingTable: "civil_esc_seeding_table",
  certificationBlock: "civil_certification_block",
} as const;

export type CivilNarrativeId = (typeof CIVIL_NARRATIVE_IDS)[keyof typeof CIVIL_NARRATIVE_IDS];
export const ALL_CIVIL_NARRATIVE_IDS: readonly CivilNarrativeId[] = Object.values(CIVIL_NARRATIVE_IDS);

export type CivilQuantityKey =
  | "disturbedAreaM2"
  | "imperviousAreaM2"
  | "parcelAreaM2"
  | "seedingAreaM2"
  | "stormPipeLengthM"
  | "sanitaryPipeLengthM"
  | "waterPipeLengthM"
  | "firePipeLengthM"
  | "siltFenceLengthM"
  | "curbLengthM"
  | "constructionEntranceCount"
  | "inletProtectionCount";

/** Live model quantities in canonical SI units (or counts) bound into civil narratives. */
export interface CivilNarrativeQuantities {
  readonly disturbedAreaM2?: number;
  readonly imperviousAreaM2?: number;
  readonly parcelAreaM2?: number;
  readonly seedingAreaM2?: number;
  readonly stormPipeLengthM?: number;
  readonly sanitaryPipeLengthM?: number;
  readonly waterPipeLengthM?: number;
  readonly firePipeLengthM?: number;
  readonly siltFenceLengthM?: number;
  readonly curbLengthM?: number;
  readonly constructionEntranceCount?: number;
  readonly inletProtectionCount?: number;
}

export interface CivilNarrativeDescriptor {
  readonly id: CivilNarrativeId;
  readonly revision: number;
  readonly discipline: "civil";
  readonly category: CivilNarrativeCategory;
  readonly kind: CivilNarrativeKind;
  readonly name: string;
  readonly defaultTitle: string;
  readonly description: string;
  readonly supportedQuantities: readonly CivilQuantityKey[];
}

export interface CivilNarrativeFilter {
  readonly category?: CivilNarrativeCategory;
  readonly kind?: CivilNarrativeKind;
  readonly search?: string;
}

export interface RenderCivilNarrativeOptions {
  readonly unitSystem?: UnitSystem;
  readonly title?: string;
  readonly bindQuantities?: boolean;
  readonly quantities?: CivilNarrativeQuantities;
  readonly columns?: 2 | 3 | 4;
  readonly widthMm?: number;
  readonly maxHeightMm?: number;
  readonly columnGapMm?: number;
  readonly projectName?: string;
  readonly preparedBy?: string;
  readonly jurisdictionNote?: string;
  readonly extraNotes?: readonly string[];
  readonly graphics?: SheetTableGraphics;
}

export interface CivilNarrativeTableColumn {
  readonly key: string;
  readonly label: string;
  readonly align?: "left" | "right" | "center";
  readonly widthMm?: number;
}

export interface CivilBoundQuantityRow {
  readonly key: CivilQuantityKey;
  readonly label: string;
  readonly rawValue: number | null;
  readonly formatted: string;
  readonly modeled: boolean;
}

export type RenderedCivilNarrative =
  | {
      readonly kind: "spec_sheet";
      readonly id: CivilNarrativeId;
      readonly revision: number;
      readonly title: string;
      readonly spec: SpecSheetTableSpec;
      readonly boundQuantities: readonly CivilBoundQuantityRow[];
    }
  | {
      readonly kind: "table";
      readonly id: CivilNarrativeId;
      readonly revision: number;
      readonly title: string;
      readonly columns: readonly CivilNarrativeTableColumn[];
      readonly rows: readonly Readonly<Record<string, string>>[];
      readonly footerNotes: readonly string[];
      readonly boundQuantities: readonly CivilBoundQuantityRow[];
    };

const SQM_PER_ACRE = 4046.8564224;
const SQFT_PER_SQM = 10.763910416709722;
const FT_PER_M = 3.280839895013123;

export const NOT_MODELED_LABEL = "not modeled";

const QUANTITY_META: Readonly<Record<CivilQuantityKey, { readonly label: string; readonly kind: "area" | "length" | "count" }>> = {
  disturbedAreaM2: { label: "Limit of Disturbance (LOD) Area", kind: "area" },
  imperviousAreaM2: { label: "Modeled Impervious / Pavement Area", kind: "area" },
  parcelAreaM2: { label: "Modeled Parcel Area", kind: "area" },
  seedingAreaM2: { label: "Modeled Seeding / Stabilization Area", kind: "area" },
  stormPipeLengthM: { label: "Storm Drainage Pipe Length", kind: "length" },
  sanitaryPipeLengthM: { label: "Sanitary Sewer Pipe Length", kind: "length" },
  waterPipeLengthM: { label: "Potable Water Pipe Length", kind: "length" },
  firePipeLengthM: { label: "Fire Protection Water Pipe Length", kind: "length" },
  siltFenceLengthM: { label: "Perimeter Silt Fence Length", kind: "length" },
  curbLengthM: { label: "Curb & Gutter Feature Length", kind: "length" },
  constructionEntranceCount: { label: "Stabilized Construction Entrances", kind: "count" },
  inletProtectionCount: { label: "Protected Storm Inlets", kind: "count" },
};

/** Validates explicit quantity overrides fail-closed (no negative or non-finite values). */
export function validateCivilNarrativeQuantities(quantities?: CivilNarrativeQuantities): void {
  if (quantities === undefined) return;
  if (typeof quantities !== "object" || quantities === null || Array.isArray(quantities)) {
    throw new Error("Civil narrative quantities must be a plain object.");
  }
  const known = new Set<string>(Object.keys(QUANTITY_META));
  for (const [key, value] of Object.entries(quantities)) {
    if (!known.has(key)) {
      throw new Error(`Unknown civil narrative quantity "${key}". Valid keys: ${[...known].join(", ")}`);
    }
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`Civil narrative quantity "${key}" must be a non-negative finite number (got ${String(value)}).`);
    }
  }
}

/** Formats a single civil model quantity in display units, returning `"not modeled"` when absent or zero. */
export function formatCivilNarrativeQuantity(
  value: number | undefined,
  kind: "area" | "length" | "count",
  unitSystem: UnitSystem = DEFAULT_UNIT_SYSTEM,
): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return NOT_MODELED_LABEL;
  }
  if (kind === "count") {
    return `${Math.round(value)} EA`;
  }
  if (kind === "length") {
    if (unitSystem === "metric") {
      return `${value >= 100 ? Math.round(value).toLocaleString("en-US") : value.toFixed(1)} m`;
    }
    const lf = value * FT_PER_M;
    return `${Math.round(lf).toLocaleString("en-US")} LF`;
  }
  // area (m²)
  if (unitSystem === "metric") {
    if (value >= 1000) {
      const ha = value / 10000;
      return `${ha.toFixed(2)} ha (${Math.round(value).toLocaleString("en-US")} m²)`;
    }
    return `${Math.round(value).toLocaleString("en-US")} m²`;
  }
  const sqFt = value * SQFT_PER_SQM;
  const acres = value / SQM_PER_ACRE;
  if (acres >= 0.25) {
    return `${acres.toFixed(2)} ac (${Math.round(sqFt).toLocaleString("en-US")} sq ft)`;
  }
  return `${Math.round(sqFt).toLocaleString("en-US")} sq ft (${acres.toFixed(2)} ac)`;
}

function bindQuantityRows(
  keys: readonly CivilQuantityKey[],
  quantities: CivilNarrativeQuantities | undefined,
  unitSystem: UnitSystem,
  bind: boolean,
): readonly CivilBoundQuantityRow[] {
  if (!bind) return [];
  return keys.map((key) => {
    const meta = QUANTITY_META[key];
    const raw = quantities?.[key];
    const modeled = raw !== undefined && Number.isFinite(raw) && raw > 0;
    return {
      key,
      label: meta.label,
      rawValue: modeled ? raw : null,
      formatted: modeled ? formatCivilNarrativeQuantity(raw, meta.kind, unitSystem) : NOT_MODELED_LABEL,
      modeled,
    };
  });
}

function formatQuantityParagraphs(rows: readonly CivilBoundQuantityRow[]): string[] {
  if (rows.length === 0) return [];
  return rows.map((row) => `${row.label}: ${row.formatted}.`);
}

interface CivilNarrativeTemplate extends CivilNarrativeDescriptor {
  readonly render: (opts: RenderCivilNarrativeOptions, unitSystem: UnitSystem) => RenderedCivilNarrative;
}

const GENERAL_NOTES_TEMPLATE: CivilNarrativeTemplate = {
  id: CIVIL_NARRATIVE_IDS.generalNotes,
  revision: 1,
  discipline: "civil",
  category: "general_notes",
  kind: "spec_sheet",
  name: "General Civil Construction Notes",
  defaultTitle: "GENERAL CIVIL CONSTRUCTION NOTES",
  description: "Multi-column general site construction notes covering layout, earthwork compaction, paving, concrete, and record documentation with live site quantity bindings.",
  supportedQuantities: ["parcelAreaM2", "disturbedAreaM2", "imperviousAreaM2", "curbLengthM"],
  render(opts, unitSystem) {
    const bind = opts.bindQuantities !== false;
    const bound = bindQuantityRows(this.supportedQuantities, opts.quantities, unitSystem, bind);
    const title = (opts.title?.trim() || this.defaultTitle).toUpperCase();
    const sections: SpecSheetSection[] = [
      {
        code: "1.0",
        heading: "GENERAL & SITE LAYOUT",
        paragraphs: [
          "1.1 Verify all site dimensions, benchmarks, property corners, and existing utility elevations in the field prior to commencing earthwork or utility installation. Do not scale drawings.",
          "1.2 Contact the regional underground utility notification service at least 72 hours before excavation and expose existing crossing utilities by hand digging or vacuum excavation.",
          "1.3 Maintain uninterrupted access for emergency vehicles and adjacent occupied parcels throughout all phases of construction.",
          ...(opts.jurisdictionNote ? [`1.4 Project Basis: ${opts.jurisdictionNote.trim()}`] : []),
        ],
      },
      {
        code: "2.0",
        heading: "EARTHWORK & SUBGRADE PREPARATION",
        paragraphs: [
          "2.1 Strip topsoil, vegetation, and organic material from all areas receiving structural fill, slabs, or pavements. Stockpile reusable topsoil within designated stabilized areas.",
          "2.2 Proof-roll exposed subgrades prior to placing aggregate base or fill. Undercut soft or yielding pockets and replace with compacted granular fill.",
          "2.3 Place structural earth fill in loose lifts not exceeding 200 mm (8 in.) and compact to minimum 95% standard Proctor dry density beneath pavements, curbs, and walks (90% in landscape areas).",
        ],
      },
      {
        code: "3.0",
        heading: "PAVEMENT, CURBING & ACCESSIBILITY",
        paragraphs: [
          "3.1 Construct asphalt pavements, concrete curb and gutter, and pedestrian walks to the sections, thicknesses, and cross slopes shown on the Civil Standard Detail sheets.",
          "3.2 All exterior cast-in-place site concrete shall achieve minimum 28-day compressive strength of 28 MPa (4,000 psi) with 5%–7% air entrainment where subject to freeze-thaw exposure.",
          "3.3 Accessible routes, curb ramps, detectable warnings, and accessible parking stalls shall maintain cross slopes not exceeding 2.0% and longitudinal grades within applicable accessibility limits.",
        ],
      },
      {
        code: "4.0",
        heading: "PROTECTION & RECORD DRAWINGS",
        paragraphs: [
          "4.1 Protect existing trees, pavements, curbing, monuments, and adjacent structures outside the limit of disturbance; repair or replace damaged items to equal or better condition.",
          "4.2 Maintain a marked set of field record drawings documenting invert elevations, utility alignments, valve ties, and approved field adjustments for turnover at substantial completion.",
          ...(opts.extraNotes ?? []).map((n, i) => `4.${i + 3} ${n.trim()}`).filter((s) => s.length > 5),
        ],
      },
    ];

    if (bound.length > 0) {
      sections.push({
        code: "5.0",
        heading: "MODELED SITE QUANTITIES SUMMARY",
        paragraphs: [
          ...(opts.projectName ? [`Project: ${opts.projectName.trim()}.`] : []),
          ...formatQuantityParagraphs(bound),
          "Quantities listed above are derived directly from active site model geometry at sheet generation; items labeled \"not modeled\" were absent from the model.",
        ],
      });
    }

    const spec: SpecSheetTableSpec = {
      kind: "spec_sheet",
      title,
      columns: opts.columns ?? 3,
      ...(opts.columnGapMm !== undefined ? { columnGapMm: opts.columnGapMm } : { columnGapMm: 6 }),
      ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : { widthMm: 360 }),
      ...(opts.maxHeightMm !== undefined ? { maxHeightMm: opts.maxHeightMm } : {}),
      sections,
      ...(opts.graphics ? { graphics: opts.graphics } : {}),
    };

    return { kind: "spec_sheet", id: this.id, revision: this.revision, title, spec, boundQuantities: bound };
  },
};

const UTILITY_NOTES_TEMPLATE: CivilNarrativeTemplate = {
  id: CIVIL_NARRATIVE_IDS.utilityNotes,
  revision: 1,
  discipline: "civil",
  category: "utilities",
  kind: "spec_sheet",
  name: "Site Utility Construction & Separation Notes",
  defaultTitle: "SITE UTILITY CONSTRUCTION & SEPARATION NOTES",
  description: "Structured site utility specification notes covering storm, sanitary, water/fire mains, trench bedding, horizontal/vertical clearances, and pressure/leakage testing.",
  supportedQuantities: ["stormPipeLengthM", "sanitaryPipeLengthM", "waterPipeLengthM", "firePipeLengthM"],
  render(opts, unitSystem) {
    const bind = opts.bindQuantities !== false;
    const bound = bindQuantityRows(this.supportedQuantities, opts.quantities, unitSystem, bind);
    const title = (opts.title?.trim() || this.defaultTitle).toUpperCase();
    const sections: SpecSheetSection[] = [
      {
        code: "1.0",
        heading: "UTILITY COORDINATION & COVER",
        paragraphs: [
          "1.1 Field verify invert elevations, pipe materials, and sizes of all existing mains prior to ordering structures or commencing trenching.",
          "1.2 Maintain minimum cover over pressurized water and fire lines below local frost depth (typically 1.2 m / 4'-0\" min.) and minimum 0.9 m (3'-0\") over storm and sanitary lines unless encased.",
          "1.3 Install detectable underground warning tape 300 mm to 450 mm (12\" to 18\") below finished grade over all newly installed buried utility trenches.",
        ],
      },
      {
        code: "2.0",
        heading: "WATER & SEWER SEPARATION",
        paragraphs: [
          "2.1 Maintain minimum 3.0 m (10'-0\") clear horizontal separation between parallel potable water mains and sanitary or storm sewer lines wherever feasible.",
          "2.2 Where water lines cross sewers, place the water main at least 450 mm (18\") clear vertically above the sewer and center a full pipe length across the crossing to maximize joint distance.",
          "2.3 Where vertical clearance cannot be met, provide pressure-rated carrier pipe, restrained joints, or structural concrete encasement extending at least 3.0 m (10'-0\") on each side of the crossing.",
        ],
      },
      {
        code: "3.0",
        heading: "TRENCH BEDDING, RESTRAINT & APPURTENANCES",
        paragraphs: [
          "3.1 Bed all gravity and pressure pipes on minimum 150 mm (6\") compacted washed crushed stone with hand-tamped haunches and granular initial backfill to 300 mm (12\") above pipe crown.",
          "3.2 Provide concrete thrust blocking bearing against undisturbed trench earth and/or restrained mechanical joints at all bends, tees, dead ends, valves, and fire hydrants.",
          "3.3 Set valve boxes, manhole frames, and cleanout covers flush with finished pavement or 25 mm above landscaped grades with concrete collars per standard details.",
        ],
      },
      {
        code: "4.0",
        heading: "TESTING, FLUSHING & DISINFECTION",
        paragraphs: [
          "4.1 Hydrostatically pressure-test potable water and fire mains (typically 1,380 kPa / 200 psi for 2 hours on fire lines, or 1.5x working pressure on domestic mains) and flush until clear.",
          "4.2 Disinfect and bacteriologically test potable water piping prior to connection to active domestic service.",
          "4.3 Perform low-pressure air testing, mandrel deflection testing on flexible pipe, and video inspection on gravity sanitary and storm sewers prior to final paving.",
          ...(opts.extraNotes ?? []).map((n, i) => `4.${i + 4} ${n.trim()}`).filter((s) => s.length > 5),
        ],
      },
    ];

    if (bound.length > 0) {
      sections.push({
        code: "5.0",
        heading: "MODELED UTILITY PIPE QUANTITIES",
        paragraphs: [
          ...formatQuantityParagraphs(bound),
          "Lengths reflect active pipe run segments modeled by utility service; services labeled \"not modeled\" have no modeled run segments.",
        ],
      });
    }

    const spec: SpecSheetTableSpec = {
      kind: "spec_sheet",
      title,
      columns: opts.columns ?? 3,
      ...(opts.columnGapMm !== undefined ? { columnGapMm: opts.columnGapMm } : { columnGapMm: 6 }),
      ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : { widthMm: 360 }),
      ...(opts.maxHeightMm !== undefined ? { maxHeightMm: opts.maxHeightMm } : {}),
      sections,
      ...(opts.graphics ? { graphics: opts.graphics } : {}),
    };

    return { kind: "spec_sheet", id: this.id, revision: this.revision, title, spec, boundQuantities: bound };
  },
};

const ESC_SEQUENCE_TEMPLATE: CivilNarrativeTemplate = {
  id: CIVIL_NARRATIVE_IDS.escSequence,
  revision: 1,
  discipline: "civil",
  category: "esc",
  kind: "spec_sheet",
  name: "E&SC Construction Sequence & Maintenance Notes",
  defaultTitle: "EROSION & SEDIMENT CONTROL CONSTRUCTION SEQUENCE",
  description: "Phased erosion and sediment control sequence, inspection cadence, and maintenance requirements bound to live disturbed area, silt fence, entrance, and inlet counts.",
  supportedQuantities: ["disturbedAreaM2", "siltFenceLengthM", "constructionEntranceCount", "inletProtectionCount"],
  render(opts, unitSystem) {
    const bind = opts.bindQuantities !== false;
    const bound = bindQuantityRows(this.supportedQuantities, opts.quantities, unitSystem, bind);
    const title = (opts.title?.trim() || this.defaultTitle).toUpperCase();
    const sections: SpecSheetSection[] = [
      {
        code: "PHASE 1",
        heading: "PRE-DISTURBANCE & PERIMETER CONTROLS",
        paragraphs: [
          "1.1 Stake the Limit of Disturbance (LOD) and tree protection limits prior to mobilizing earthmoving equipment.",
          "1.2 Construct stabilized stone construction entrance(s) at designated site access point(s) and install perimeter silt fence along downslope contours with anchor trenches compacted.",
          "1.3 Install sediment protection at all existing downstream storm drainage inlets receiving site runoff prior to clearing or topsoil stripping.",
        ],
      },
      {
        code: "PHASE 2",
        heading: "CLEARING, ROUGH GRADING & STOCKPILING",
        paragraphs: [
          "2.1 Clear only the area necessary for active construction operations; strip and stockpile topsoil inside perimeter sediment controls and seed stockpiles idle more than 14 days.",
          "2.2 Establish temporary diversion swales and sediment traps as rough grading progresses so turbid runoff is routed to sediment controls before leaving the site.",
          "2.3 Apply temporary seed and mulch within 7–14 calendar days on any disturbed slope or graded pad that will remain inactive.",
        ],
      },
      {
        code: "PHASE 3",
        heading: "UTILITY INSTALLATION & SITE SURFACING",
        paragraphs: [
          "3.1 Install storm inlet protection immediately upon setting each new catch basin or area drain structure.",
          "3.2 Dewater excavations through approved filter bags or sediment basins; never discharge sediment-laden water directly into storm drains or waterways.",
          "3.3 Complete curb, aggregate base, paving, and fine grading operations promptly to reduce exposed soil area.",
        ],
      },
      {
        code: "PHASE 4",
        heading: "FINAL STABILIZATION, INSPECTION & REMOVAL",
        paragraphs: [
          "4.1 Inspect all E&SC measures at least weekly and within 24 hours after rainfall events of 13 mm (0.5 in.) or greater; repair damaged fabric or overtopped berms promptly.",
          "4.2 Clean accumulated sediment from silt fence and inlet filters once deposits reach one-half the barrier height; sweep tracked sediment from public roadways daily.",
          "4.3 Remove temporary sediment barriers only after contributing drainage areas achieve uniform perennial vegetative cover (minimum 70%–80% density) or permanent hardscape stabilization.",
          ...(opts.extraNotes ?? []).map((n, i) => `4.${i + 4} ${n.trim()}`).filter((s) => s.length > 5),
        ],
      },
    ];

    if (bound.length > 0) {
      sections.push({
        code: "QUANTITIES",
        heading: "MODELED E&SC CONTROL QUANTITIES",
        paragraphs: [
          ...formatQuantityParagraphs(bound),
          "Quantities reflect modeled E&SC zones, perimeter feature lines, and BMP parts; controls labeled \"not modeled\" must be added or verified in the model.",
        ],
      });
    }

    const spec: SpecSheetTableSpec = {
      kind: "spec_sheet",
      title,
      columns: opts.columns ?? 3,
      ...(opts.columnGapMm !== undefined ? { columnGapMm: opts.columnGapMm } : { columnGapMm: 6 }),
      ...(opts.widthMm !== undefined ? { widthMm: opts.widthMm } : { widthMm: 360 }),
      ...(opts.maxHeightMm !== undefined ? { maxHeightMm: opts.maxHeightMm } : {}),
      sections,
      ...(opts.graphics ? { graphics: opts.graphics } : {}),
    };

    return { kind: "spec_sheet", id: this.id, revision: this.revision, title, spec, boundQuantities: bound };
  },
};

const ESC_SEEDING_TABLE_TEMPLATE: CivilNarrativeTemplate = {
  id: CIVIL_NARRATIVE_IDS.escSeedingTable,
  revision: 1,
  discipline: "civil",
  category: "esc",
  kind: "table",
  name: "E&SC Stabilization & Seeding Specification Table",
  defaultTitle: "STABILIZATION & SEEDING SPECIFICATION TABLE",
  description: "Structured temporary and permanent stabilization/seeding schedule table linking directly to modeled disturbed and seeding areas.",
  supportedQuantities: ["disturbedAreaM2", "seedingAreaM2"],
  render(opts, unitSystem) {
    const bind = opts.bindQuantities !== false;
    const bound = bindQuantityRows(this.supportedQuantities, opts.quantities, unitSystem, bind);
    const title = (opts.title?.trim() || this.defaultTitle).toUpperCase();

    const disturbedText = bind
      ? formatCivilNarrativeQuantity(opts.quantities?.disturbedAreaM2, "area", unitSystem)
      : "not bound";
    const seedingText = bind
      ? formatCivilNarrativeQuantity(opts.quantities?.seedingAreaM2 ?? opts.quantities?.disturbedAreaM2, "area", unitSystem)
      : "not bound";

    const columns: readonly CivilNarrativeTableColumn[] = [
      { key: "application", label: "Stabilization Type", align: "left", widthMm: 46 },
      { key: "window", label: "Seeding Window", align: "left", widthMm: 34 },
      { key: "mix", label: "Seed Mix / Material Basis", align: "left", widthMm: 68 },
      { key: "rate", label: "Application Rate", align: "left", widthMm: 38 },
      { key: "mulch", label: "Mulch / Tackifier", align: "left", widthMm: 52 },
      { key: "area", label: "Modeled Area", align: "right", widthMm: 42 },
    ];

    const metric = unitSystem === "metric";
    const rows: Readonly<Record<string, string>>[] = [
      {
        application: "Temporary (Cool Season)",
        window: "Early Spring / Fall",
        mix: "Annual Ryegrass or Cereal Oats (quick cover)",
        rate: metric ? "110 kg/ha" : "100 lb/acre",
        mulch: metric ? "Straw 4.5 t/ha, crimped" : "Straw 2.0 ton/ac, crimped",
        area: disturbedText,
      },
      {
        application: "Temporary (Warm Season)",
        window: "Late Spring / Summer",
        mix: "German Millet or Sudangrass cover crop",
        rate: metric ? "55 kg/ha" : "50 lb/acre",
        mulch: metric ? "Straw 4.5 t/ha w/ tackifier" : "Straw 2.0 ton/ac w/ tackifier",
        area: disturbedText,
      },
      {
        application: "Permanent Turf",
        window: "Spring / Late Summer",
        mix: "Turf-Type Tall Fescue (80%) + Perennial Ryegrass (20%)",
        rate: metric ? "225 kg/ha" : "200 lb/acre",
        mulch: metric ? "Hydro-mulch 2.2 t/ha or straw" : "Hydro-mulch 2,000 lb/ac or straw",
        area: seedingText,
      },
      {
        application: "Slopes >= 3H:1V & Swales",
        window: "Immediate upon grading",
        mix: "Permanent Turf Mix + Biodegradable Erosion Control Blanket",
        rate: metric ? "250 kg/ha + ECB" : "225 lb/acre + ECB",
        mulch: "Stapled straw/coconut mat per mfr.",
        area: seedingText,
      },
      {
        application: "Topsoil & Soil Amendments",
        window: "Prior to Permanent Seed",
        mix: metric ? "100 mm screened topsoil; lime & 10-10-10 fertilizer per soil test" : "4\" screened topsoil; lime & 10-10-10 fertilizer per soil test",
        rate: metric ? "4.5 t/ha lime; 560 kg/ha fert." : "2.0 ton/ac lime; 500 lb/ac fert.",
        mulch: "Incorporate top 75 mm (3\") soil",
        area: seedingText,
      },
    ];

    const footerNotes = [
      "1. Verify regional seed varieties, dates, and soil test amendments against project soils and local E&SC handbook requirements.",
      `2. Modeled LOD Area: ${disturbedText} | Modeled Seeding/Stabilization Area: ${seedingText}.`,
      ...(opts.extraNotes ?? []).map((n, i) => `${i + 3}. ${n.trim()}`),
    ];

    return {
      kind: "table",
      id: this.id,
      revision: this.revision,
      title,
      columns,
      rows,
      footerNotes,
      boundQuantities: bound,
    };
  },
};

const CERTIFICATION_BLOCK_TEMPLATE: CivilNarrativeTemplate = {
  id: CIVIL_NARRATIVE_IDS.certificationBlock,
  revision: 1,
  discipline: "civil",
  category: "certification",
  kind: "table",
  name: "Site Plan Certification & Approval Block",
  defaultTitle: "SITE PLAN CERTIFICATION & APPROVAL BLOCK",
  description: "Structured owner authorization, site-plan preparation, E&SC compliance acknowledgment, and municipal review/approval sign-off block for Arch D cover/general sheets.",
  supportedQuantities: ["parcelAreaM2", "disturbedAreaM2"],
  render(opts, unitSystem) {
    const bind = opts.bindQuantities !== false;
    const bound = bindQuantityRows(this.supportedQuantities, opts.quantities, unitSystem, bind);
    const title = (opts.title?.trim() || this.defaultTitle).toUpperCase();

    const parcelText = bind
      ? formatCivilNarrativeQuantity(opts.quantities?.parcelAreaM2, "area", unitSystem)
      : "not bound";
    const disturbedText = bind
      ? formatCivilNarrativeQuantity(opts.quantities?.disturbedAreaM2, "area", unitSystem)
      : "not bound";

    const projectLabel = opts.projectName?.trim() || "[Project Name]";
    const preparerLabel = opts.preparedBy?.trim() || "[Preparer / Firm Name]";

    const columns: readonly CivilNarrativeTableColumn[] = [
      { key: "block", label: "Block", align: "left", widthMm: 46 },
      { key: "statement", label: "Certification / Review Statement", align: "left", widthMm: 144 },
      { key: "signoff", label: "Signature & Date", align: "left", widthMm: 62 },
    ];

    const rows: Readonly<Record<string, string>>[] = [
      {
        block: "Owner / Applicant",
        statement: `The undersigned owner or authorized agent for ${projectLabel} acknowledges these site plans and authorizes submission for applicable site and construction permits.`,
        signoff: "Signature: ________________   Date: ________",
      },
      {
        block: "Plan Preparation",
        statement: `Prepared by ${preparerLabel}. Site plan layout, grading, utility, and detail geometry are provided for project coordination and permitting submission. Parcel Area: ${parcelText}; LOD Area: ${disturbedText}.`,
        signoff: "By: _______________________   Date: ________",
      },
      {
        block: "E&SC Acknowledgment",
        statement: "Contractor shall install, inspect, and maintain all erosion and sediment control measures shown on this plan set throughout land disturbance until final stabilization is achieved.",
        signoff: "Contractor: _______________   Date: ________",
      },
      {
        block: "Municipal / Agency Review",
        statement: "Space reserved for municipal engineering, planning, utility, or fire department review stamp, permit reference number, and approval conditions.",
        signoff: "Permit / Stamp: ___________   Date: ________",
      },
    ];

    const footerNotes = [
      ...(opts.jurisdictionNote ? [`Jurisdiction / Submittal Basis: ${opts.jurisdictionNote.trim()}`] : []),
      "Template block only — populate project party names, permit numbers, and signatures prior to official submittal.",
      ...(opts.extraNotes ?? []).map((n) => n.trim()).filter(Boolean),
    ];

    return {
      kind: "table",
      id: this.id,
      revision: this.revision,
      title,
      columns,
      rows,
      footerNotes,
      boundQuantities: bound,
    };
  },
};

const CIVIL_NARRATIVE_TEMPLATES: readonly CivilNarrativeTemplate[] = [
  GENERAL_NOTES_TEMPLATE,
  UTILITY_NOTES_TEMPLATE,
  ESC_SEQUENCE_TEMPLATE,
  ESC_SEEDING_TABLE_TEMPLATE,
  CERTIFICATION_BLOCK_TEMPLATE,
];

const BY_ID = new Map<string, CivilNarrativeTemplate>(CIVIL_NARRATIVE_TEMPLATES.map((t) => [t.id, t]));

function resolveNarrativeTemplate(narrativeId: string): CivilNarrativeTemplate {
  const raw = narrativeId.trim();
  const direct = BY_ID.get(raw);
  if (direct) return direct;
  const normalized = raw.replace(/-/g, "_");
  const alias = BY_ID.get(normalized) ?? BY_ID.get(`civil_${normalized}`);
  if (alias) return alias;
  const valid = CIVIL_NARRATIVE_TEMPLATES.map((t) => t.id).join(", ");
  throw new Error(`Unknown civil narrative template "${narrativeId}". Available templates: ${valid}`);
}

/** Lists all built-in civil narrative & specification table templates. */
export function listCivilNarrativeTemplates(filter?: CivilNarrativeFilter): readonly CivilNarrativeDescriptor[] {
  const wantCategory = filter?.category?.trim().toLowerCase();
  const wantKind = filter?.kind?.trim().toLowerCase();
  const needle = filter?.search?.trim().toLowerCase();
  return CIVIL_NARRATIVE_TEMPLATES.filter((t) => {
    if (wantCategory && t.category !== wantCategory) return false;
    if (wantKind && t.kind !== wantKind) return false;
    if (needle) {
      const hay = `${t.id} ${t.name} ${t.category} ${t.kind} ${t.description} ${t.supportedQuantities.join(" ")}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  }).map(({ render: _render, ...descriptor }) => descriptor);
}

/** Returns one civil narrative template descriptor by id, or undefined if absent. */
export function getCivilNarrativeTemplate(narrativeId: string): CivilNarrativeDescriptor | undefined {
  try {
    const { render: _render, ...descriptor } = resolveNarrativeTemplate(narrativeId);
    return descriptor;
  } catch {
    return undefined;
  }
}

/** Renders a civil narrative or specification table block with optional live model-quantity bindings. */
export function renderCivilNarrativeBlock(
  narrativeId: string,
  options: RenderCivilNarrativeOptions = {},
): RenderedCivilNarrative {
  const template = resolveNarrativeTemplate(narrativeId);
  validateCivilNarrativeQuantities(options.quantities);
  if (options.columns !== undefined && options.columns !== 2 && options.columns !== 3 && options.columns !== 4) {
    throw new Error(`Civil narrative "${template.id}": columns must be 2, 3, or 4 (got ${String(options.columns)}).`);
  }
  if (options.widthMm !== undefined && (!Number.isFinite(options.widthMm) || options.widthMm < 80)) {
    throw new Error(`Civil narrative "${template.id}": widthMm must be at least 80 mm (got ${String(options.widthMm)}).`);
  }
  if (options.maxHeightMm !== undefined && (!Number.isFinite(options.maxHeightMm) || options.maxHeightMm < 40)) {
    throw new Error(`Civil narrative "${template.id}": maxHeightMm must be at least 40 mm (got ${String(options.maxHeightMm)}).`);
  }
  if (options.columnGapMm !== undefined && (!Number.isFinite(options.columnGapMm) || options.columnGapMm < 2)) {
    throw new Error(`Civil narrative "${template.id}": columnGapMm must be at least 2 mm (got ${String(options.columnGapMm)}).`);
  }
  const unitSystem = options.unitSystem ?? DEFAULT_UNIT_SYSTEM;
  return template.render(options, unitSystem);
}
