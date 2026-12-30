import { isIpc2021Basis } from "@permitzip/bim-calc";
import { z } from "zod";
import { PIPE_DEMAND_CURVES, PIPE_SIZING_MODES, SYSTEM_KINDS, systemKindSchema, type PipeDemandCurve, type PipeSizingMode, type SystemKind } from "@permitzip/bim-kernel";

export { PIPE_SIZING_MODES, type PipeSizingMode } from "@permitzip/bim-kernel";

/**
 * (Round 12 P12: moved from the kernel; the stored `plumbing_settings` record
 * and its values are frozen.) Where the plumbing design choices the Plumbing tab exposes are kept. The
 * code tables and the curves themselves live in the calc packs
 * (packages/bim-calc plumbing settings); the kernel only stores the choices,
 * with the same values, so the ribbon, a system's properties, lint and the
 * sizing command all read one place:
 *
 * - **Project** (a catalog record, `plumbing_settings`, one per model):
 *   auto-sizing on or off, the building type, the demand curve.
 * - **System** (`design.pipe.sizingMode` / `design.pipe.demandCurve`): an
 *   override for one pipe system; absent, the project's applies.
 *
 * Auto-sizing never turns itself on: absent everywhere, it is "check" (audit
 * and suggest; nothing in the model changes).
 *
 * The project's pipe insulation schedule is kept here too: thickness by
 * system kind and pipe size band. The adopted energy code's table is not in
 * the code library, so the rows are the project's (or the firm's) own; the
 * edit that applies them (`set_pipe_insulation`) is one undo.
 */

/** Stored values the kernel's system design writer checks (`design.ts`); the same lists, under this add-on's names. */
export const PLUMBING_DEMAND_CURVES = PIPE_DEMAND_CURVES;
export type PlumbingDemandCurve = PipeDemandCurve;

export const DEMAND_CURVE_LABEL: Readonly<Record<PlumbingDemandCurve, string>> = {
  ashrae_a: "ASHRAE Curve A (restaurants)",
  ashrae_b: "ASHRAE Curve B (hospitals, hotels, dormitories)",
  ashrae_c: "ASHRAE Curve C (apartments)",
  ashrae_d: "ASHRAE Curve D (offices, schools)",
  ipc_e_tank: "IPC Appendix E, flush tanks",
  ipc_e_valve: "IPC Appendix E, flushometer valves",
  firm: "Firm curve",
  legacy_fit: "Hunter-style power fit (old default)",
};

export const PLUMBING_BUILDING_TYPES = ["restaurant", "hospital", "nursing_home", "dormitory", "hotel", "motel", "apartment", "office", "school", "other"] as const;
export type PlumbingBuildingType = (typeof PLUMBING_BUILDING_TYPES)[number];

export const BUILDING_TYPE_LABEL: Readonly<Record<PlumbingBuildingType, string>> = {
  restaurant: "Restaurant",
  hospital: "Hospital",
  nursing_home: "Nursing home",
  dormitory: "Dormitory",
  hotel: "Hotel",
  motel: "Motel",
  apartment: "Apartment building",
  office: "Office",
  school: "School",
  other: "Other",
};

/** The name the one project record is saved under. */
export const PLUMBING_SETTINGS_NAME = "Project";

/** One row of the pipe insulation schedule: pipes of these system kinds up to this nominal size (inches, inclusive of smaller rows' remainder) take this thickness; 0 means none. */
export const pipeInsulationRowSchema = z
  .object({
    systemKinds: z.array(systemKindSchema).min(1).max(SYSTEM_KINDS.length),
    /** Pipes smaller than this nominal size (inches) take the row; the last row for a kind can be 48 for "and larger". */
    belowNominalIn: z.number().positive().max(48),
    thicknessIn: z.number().min(0).max(6),
    material: z.string().trim().min(1).max(60).optional(),
    /** Optional explicit thermal insulance R-value (h·ft²·°F/Btu); derived from thickness & material conductivity when absent. */
    rValue: z.number().finite().min(0).max(100).optional(),
  })
  .strict();
export type PipeInsulationRow = z.infer<typeof pipeInsulationRowSchema>;

/** Municipal hydrant or water-service flow test inputs (NFPA 291 / Hazen-Williams N^1.85 curve). */
export const waterFlowTestSchema = z
  .object({
    /** Static pressure at 0 gpm (psi). */
    staticPsi: z.number().finite().positive().max(300),
    /** Residual pressure measured during the flow test (psi). */
    residualPsi: z.number().finite().min(0).max(300),
    /** Flow rate measured during the flow test (gpm). */
    testGpm: z.number().finite().positive().max(100_000),
    /** Elevation of the test hydrant / gauge relative to project zero datum (ft). */
    elevationFt: z.number().finite().min(-1_000).max(20_000).optional(),
    /** Optional safety margin subtracted from available pressure (psi). */
    safetyMarginPsi: z.number().finite().min(0).max(100).optional(),
    /** Optional test date / identifier metadata. */
    testedAt: z.string().trim().min(1).max(80).optional(),
    location: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export type WaterFlowTest = z.infer<typeof waterFlowTestSchema>;

/** Domestic hot water recirculation (DHWR) loop design inputs. */
export const dhwrDesignSchema = z
  .object({
    /** Explicit recirculation loop flow (gpm). Overrides heat-loss / delta-T calculation when set. */
    designFlowGpm: z.number().finite().positive().max(1_000).optional(),
    /** Allowable loop temperature drop (°F), default 10 °F. */
    deltaTF: z.number().finite().positive().max(60).optional(),
    /** Explicit total loop heat loss (Btu/h), overrides per-segment pipe heat-loss calculation. */
    heatLossBtuh: z.number().finite().min(0).max(10_000_000).optional(),
    /** Override heat loss per linear foot of piping (Btu/h·ft). */
    heatLossBtuhPerFt: z.number().finite().min(0).max(500).optional(),
    /** Optional DHW supply loop length included in heat loss (ft). When omitted, DHW supply length is estimated from the return loop. */
    supplyLoopLengthFt: z.number().finite().min(0).max(100_000).optional(),
    /** Ambient air temperature around piping (°F), default 70 °F. */
    ambientTempF: z.number().finite().min(0).max(130).optional(),
    /** Fitting equivalent length allowance as a percent of developed loop length, default 30%. */
    fittingAllowancePct: z.number().finite().min(0).max(200).optional(),
    /** Velocity limit for DHWR sizing (ft/s), default 3 ft/s. */
    maxVelocityFps: z.number().finite().positive().max(15).optional(),
    /** Optional friction limit for DHWR sizing (psi per 100 ft). */
    maxFrictionPsiPer100Ft: z.number().finite().positive().max(20).optional(),
    /** Buffer / storage tank volume (gal), when separate from a modeled part. */
    bufferTankGal: z.number().finite().min(0).max(50_000).optional(),
    /** Buffer / storage tank standby heat loss (Btu/h). */
    bufferTankLossBtuh: z.number().finite().min(0).max(500_000).optional(),
    /** Whether the recirc pump is external to the water heater. */
    externalPump: z.boolean().optional(),
  })
  .strict();
export type DhwrDesign = z.infer<typeof dhwrDesignSchema>;

/** Configurable horizontal drain cleanout spacing band, smallest maxNominalIn first. */
export const cleanoutSpacingBandSchema = z
  .object({
    /** Applies to horizontal drains at or below this nominal diameter (inches). */
    maxNominalIn: z.number().finite().positive().max(1000),
    /** Maximum developed spacing between cleanouts (ft). */
    spacingFt: z.number().finite().positive().max(1000),
  })
  .strict();
export type CleanoutSpacingBand = z.infer<typeof cleanoutSpacingBandSchema>;

/** Configurable drainage minimum slope band, smallest maxNominalIn first. */
export const drainMinSlopeBandSchema = z
  .object({
    maxNominalIn: z.number().finite().positive().max(1000),
    inPerFt: z.number().finite().positive().max(2),
  })
  .strict();
export type DrainMinSlopeBand = z.infer<typeof drainMinSlopeBandSchema>;

// This replaces the entire table. Every key must resolve to one distinct row
// when the vent check looks up a trap size in inches.
const trapLengthTableSchema = z.record(z.string().min(1).max(16), z.number().finite().positive().max(1000))
  .refine((table) => {
    const keys = Object.keys(table);
    return keys.length > 0 && keys.every((key) => /^\d+(?:\.\d+)?$/.test(key) && Number(key) > 0)
      && new Set(keys.map(Number)).size === keys.length;
  }, "Enter at least one trap size in decimal inches, such as 1.5. Each size must be positive and listed only once.");

/**
 * Project/firm-configurable plumbing code rule thresholds stored on the
 * `plumbing_settings` catalog entry. Defaults follow IPC 2021 / ASPE, while
 * allowing UPC, state-amended, or firm-specific criteria without hardcoding.
 */
export const plumbingCodeRulesSchema = z
  .object({
    /** Jurisdiction / code basis label (e.g. "IPC 2021", "UPC 2021", "Virginia VPC 2021"). */
    codeBasis: z.string().trim().min(1).max(120).optional(),
    /** Horizontal drain cleanout rules (IPC 708 / UPC 707). */
    cleanouts: z
      .object({
        /** Max horizontal cleanout spacing (ft) for >= 4" drains (default 100 ft). */
        maxSpacingFt: z.number().finite().positive().max(1000).optional(),
        /** Max horizontal cleanout spacing (ft) for <= 3" drains (IPC/VPC 2021 default 100 ft). */
        maxSpacingSmallDrainFt: z.number().finite().positive().max(1000).optional(),
        /** Optional per-size spacing bands (overrides maxSpacingFt / maxSpacingSmallDrainFt). */
        spacingBySize: z.array(cleanoutSpacingBandSchema).min(1).max(20).optional(),
        /** Explicit cumulative turn limit (degrees). Without an override IPC/VPC 2021 708.1.4 tests each turn separately. */
        maxDirectionChangeDeg: z.number().finite().positive().max(360).optional(),
        /** One cleanout serves every change of direction within this developed length after it (ft; IPC 708.1.4 default 40). */
        directionChangeRunFt: z.number().finite().nonnegative().max(1000).optional(),
        /**
         * Require a cleanout at the base of each drainage stack. Default by the code edition in `codeBasis`:
         * on for IPC 2015 and earlier (708.3.4), off for IPC 2018 and later and the codes built on them (VPC 2021).
         */
        requireAtStackBase: z.boolean().optional(),
        /** Require a cleanout at the upper terminal of each horizontal drain. Default by `codeBasis`: on for the UPC (707.4), off for the IPC. */
        requireAtUpperEnd: z.boolean().optional(),
        /** Require a cleanout near the junction of the building drain and the building sewer (IPC 708.1.3, default true). */
        requireAtBuildingExit: z.boolean().optional(),
        /**
         * Count cleanout equivalents (IPC 708.1.6): a water closet (integral trap) and a removable P-trap, for drain piping
         * up to one size larger than the trap (708.1.5 Exception 1). Never at the building drain/sewer junction (708.1.3). Default true.
         */
        creditEquivalents: z.boolean().optional(),
        /** Distance (ft) within which an existing cleanout satisfies a required spot (default 3 ft). */
        existingClearanceFt: z.number().finite().positive().max(50).optional(),
      })
      .strict()
      .optional(),
    /** Venting limits (IPC 905 dry vents, 909 trap to vent, 912 wet, 913 waste stack, 914 circuit, 916 island, 918 air admittance valves). */
    venting: z
      .object({
        /** Wet vent max DFU by nominal pipe size in inches (default IPC Table 912.3: {"1.5":1,"2":4,"2.5":6,"3":12}). */
        wetVentMaxDfuBySizeIn: z.record(z.string().min(1).max(16), z.number().finite().min(0).max(10_000)).optional(),
        /** Circuit venting (IPC 914.1): max fixtures on one circuit-vented horizontal branch (default 8). */
        circuitVentMaxFixtures: z.number().int().positive().max(100).optional(),
        /** Circuit venting (IPC 914.3): minimum circuit vent diameter in inches (default 2"). */
        circuitVentMinSizeIn: z.number().finite().positive().max(24).optional(),
        /** Circuit venting (IPC 914.4): require a relief vent when connected to a multi-story stack (default true). */
        circuitVentRequireReliefVent: z.boolean().optional(),
        /** Island fixture venting (IPC 916.1): prohibit water closets / urinals on island vents (default true). */
        islandVentProhibitWaterCloset: z.boolean().optional(),
        /** Island fixture venting (IPC 916.2): require return/foot vent rising above flood-level rim (default true). */
        islandVentRequireReturnVent: z.boolean().optional(),
        /** Island fixture venting (IPC 916.2/916.3): require cleanouts on the island loop / foot vent (default true). */
        islandVentRequireCleanout: z.boolean().optional(),
        /** Optional firm or jurisdiction limit on the stories a waste stack vent's unvented fixtures may span. Not an IPC requirement; no limit when unset. */
        stackVentMaxStories: z.number().int().positive().max(100).optional(),
        /** Optional max DFU cap on a stack-vented vertical drain (overrides IPC Table 913.4 by-size table when set). */
        stackVentMaxDfu: z.number().finite().positive().max(10_000).optional(),
        /** Trap to vent (IPC Table 909.1): the most developed length (ft) of a fixture drain from trap weir to vent fitting, by trap size in inches (default {"1.25":5,"1.5":6,"2":8,"3":12,"4":16}). */
        trapToVentMaxFtByTrapIn: trapLengthTableSchema.optional(),
        /** Trap to vent (IPC 909.2): the most a fixture drain may fall between trap weir and vent, in fixture drain diameters (default 1). */
        trapArmMaxFallDiameters: z.number().finite().positive().max(100).optional(),
        /** Back-to-back water closets on a double sanitary tee pattern (IPC 706.3 exception, 2018 and 2021): the least horizontal developed length (in.) from each closet outlet to the fitting that lets them share one (default 18). 0: no such exception, as where the adopted code has none. */
        backToBackWcMinIn: z.number().finite().min(0).max(240).optional(),
        /** Pumping-action discharge on a short-pattern double sanitary tee (IPC 706.3): prohibit pumped fixtures, appliances or lifted runs from discharging into a short-pattern double sanitary tee (default true). Set false where the adopted code allows it. */
        doubleSanitaryTeeProhibitPumped: z.boolean().optional(),
        /** Fixture outlet to trap weir (IPC 1002.1): the most vertical drop (in.) read as the fixture's tailpiece ahead of its trap (default 24). */
        fixtureOutletToTrapMaxIn: z.number().finite().min(0).max(240).optional(),
        /** Horizontal wet vent (IPC 912.2.1): the most wet-vented fixture drains upstream of the dry-vented fixture drain connection (default 1). */
        wetVentMaxUpstreamFixtures: z.number().int().min(0).max(100).optional(),
        /** Dry vents (IPC 905.4 / 905.5): how far above the flood level rim of the highest fixture served a dry vent rises before it turns level or joins other vent piping (in.; default 6). */
        dryVentMinRiseAboveFloodRimIn: z.number().finite().min(0).max(120).optional(),
        /** Air admittance valves (IPC 918.4): least height (in.) of an individual or branch valve above the fixture drain or horizontal branch it vents (default 4). */
        aavMinAboveDrainIn: z.number().finite().min(0).max(120).optional(),
        /** Air admittance valves (IPC 918.4): least height (in.) of a stack valve above the flood level rim of the highest fixture vented (default 6). */
        aavStackMinAboveFloodRimIn: z.number().finite().min(0).max(120).optional(),
        /** Air admittance valves (IPC 918.3.1): the valve and the fixtures it vents are on one floor, on a horizontal branch (default true). */
        aavRequireSameFloor: z.boolean().optional(),
        /** Air admittance valves (IPC 918.7): each drainage system keeps one stack vent or vent stack to the open air (default true). */
        aavRequireOpenAirVent: z.boolean().optional(),
        /** Vents (IPC 906.2): a vent over this developed length (ft) is one nominal size larger (default 40). */
        ventUpsizeOverFt: z.number().finite().positive().max(10_000).optional(),
      })
      .strict()
      .optional(),
    /** Water velocity & static pressure limits (IPC 604.8 / ASPE). */
    water: z
      .object({
        maxColdVelocityFps: z.number().finite().positive().max(30).optional(),
        maxHotVelocityFps: z.number().finite().positive().max(30).optional(),
        maxDhwrVelocityFps: z.number().finite().positive().max(30).optional(),
        /** Maximum static supply pressure before a PRV is required (psi; IPC 604.8 default 80 psi). */
        maxStaticPressurePsi: z.number().finite().positive().max(300).optional(),
      })
      .strict()
      .optional(),
    /** Drainage minimum slopes & VTR clearances (IPC Table 704.1 / 903.5). */
    drainage: z
      .object({
        /** Minimum horizontal drain slopes by size (default by `codeBasis`: IPC Table 704.1, or UPC 708.1). */
        minSlopes: z.array(drainMinSlopeBandSchema).min(1).max(20).optional(),
        /** VTR horizontal clearance to outdoor air intake / operable opening (ft; default 10 ft). */
        vtrIntakeHorizClearanceFt: z.number().finite().positive().max(100).optional(),
        /** VTR vertical clearance above intake when within horizontal clearance (ft; default 3 ft). */
        vtrIntakeVertClearanceFt: z.number().finite().positive().max(50).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type PlumbingCodeRules = z.infer<typeof plumbingCodeRulesSchema>;

export interface ResolvedPlumbingCodeRules {
  readonly codeBasis: string;
  readonly configured: boolean;
  readonly cleanouts: {
    readonly maxSpacingFt: number;
    readonly maxSpacingSmallDrainFt: number;
    readonly spacingBySize: readonly CleanoutSpacingBand[];
    readonly maxDirectionChangeDeg: number;
    readonly directionChangeRunFt: number;
    readonly requireAtStackBase: boolean;
    readonly requireAtUpperEnd: boolean;
    readonly requireAtBuildingExit: boolean;
    readonly creditEquivalents: boolean;
    readonly existingClearanceFt: number;
  };
  readonly venting: {
    readonly wetVentMaxDfuBySizeIn: Readonly<Record<string, number>>;
    readonly circuitVentMaxFixtures: number;
    readonly circuitVentMinSizeIn: number;
    readonly circuitVentRequireReliefVent: boolean;
    readonly islandVentProhibitWaterCloset: boolean;
    readonly islandVentRequireReturnVent: boolean;
    readonly islandVentRequireCleanout: boolean;
    readonly stackVentMaxStories: number | null;
    readonly stackVentMaxDfu: number | null;
    readonly trapToVentMaxFtByTrapIn: Readonly<Record<string, number>>;
    readonly trapArmMaxFallDiameters: number;
    readonly backToBackWcMinIn: number;
    readonly doubleSanitaryTeeProhibitPumped: boolean;
    readonly fixtureOutletToTrapMaxIn: number;
    readonly wetVentMaxUpstreamFixtures: number;
    readonly dryVentMinRiseAboveFloodRimIn: number;
    readonly aavMinAboveDrainIn: number;
    readonly aavStackMinAboveFloodRimIn: number;
    readonly aavRequireSameFloor: boolean;
    readonly aavRequireOpenAirVent: boolean;
    readonly ventUpsizeOverFt: number;
  };
  readonly water: {
    readonly maxColdVelocityFps: number;
    readonly maxHotVelocityFps: number;
    readonly maxDhwrVelocityFps: number;
    readonly maxStaticPressurePsi: number;
  };
  readonly drainage: {
    readonly minSlopes: readonly DrainMinSlopeBand[];
    readonly vtrIntakeHorizClearanceFt: number;
    readonly vtrIntakeVertClearanceFt: number;
  };
}

export const DEFAULT_PLUMBING_CODE_RULES: ResolvedPlumbingCodeRules = {
  codeBasis: "IPC 2021",
  configured: false,
  cleanouts: {
    maxSpacingFt: 100,
    maxSpacingSmallDrainFt: 100,
    spacingBySize: [
      { maxNominalIn: 3, spacingFt: 100 },
      { maxNominalIn: 1000, spacingFt: 100 },
    ],
    maxDirectionChangeDeg: 45,
    directionChangeRunFt: 40,
    requireAtStackBase: false,
    requireAtUpperEnd: false,
    requireAtBuildingExit: true,
    creditEquivalents: true,
    existingClearanceFt: 3,
  },
  venting: {
    wetVentMaxDfuBySizeIn: { "1.5": 1, "2": 4, "2.5": 6, "3": 12 },
    circuitVentMaxFixtures: 8,
    circuitVentMinSizeIn: 2,
    circuitVentRequireReliefVent: true,
    islandVentProhibitWaterCloset: true,
    islandVentRequireReturnVent: true,
    islandVentRequireCleanout: true,
    stackVentMaxStories: null,
    stackVentMaxDfu: null,
    // IPC Table 909.1 (the same rows as `ipcTables.TABLE_909_1` in bim-calc; a test holds the two together).
    trapToVentMaxFtByTrapIn: { "1.25": 5, "1.5": 6, "2": 8, "3": 12, "4": 16 },
    trapArmMaxFallDiameters: 1,
    // IPC 706.3 exception (2018, 2021) and pumping-action discharge prohibition.
    backToBackWcMinIn: 18,
    doubleSanitaryTeeProhibitPumped: true,
    fixtureOutletToTrapMaxIn: 24,
    wetVentMaxUpstreamFixtures: 1,
    dryVentMinRiseAboveFloodRimIn: 6,
    aavMinAboveDrainIn: 4,
    aavStackMinAboveFloodRimIn: 6,
    aavRequireSameFloor: true,
    aavRequireOpenAirVent: true,
    ventUpsizeOverFt: 40,
  },
  water: {
    maxColdVelocityFps: 8,
    maxHotVelocityFps: 5,
    maxDhwrVelocityFps: 3,
    maxStaticPressurePsi: 80,
  },
  drainage: {
    minSlopes: [
      { maxNominalIn: 2.5, inPerFt: 0.25 },
      { maxNominalIn: 6, inPerFt: 0.125 },
      { maxNominalIn: 1000, inPerFt: 0.0625 },
    ],
    vtrIntakeHorizClearanceFt: 10,
    vtrIntakeVertClearanceFt: 3,
  },
};

declare module "@permitzip/bim-kernel" {
  interface PipeDesign {
    /** Hydrant or service flow-test curve inputs for domestic water systems. */
    readonly flowTest?: WaterFlowTest;
    /** Domestic hot water recirculation loop sizing inputs. */
    readonly dhwr?: DhwrDesign;
  }
}

export const plumbingSettingsEntrySchema = z
  .object({
    type: z.literal("plumbing_settings"),
    name: z.literal(PLUMBING_SETTINGS_NAME).default(PLUMBING_SETTINGS_NAME),
    sizingMode: z.enum(PIPE_SIZING_MODES).default("check"),
    buildingType: z.enum(PLUMBING_BUILDING_TYPES).optional(),
    demandCurve: z.enum(PLUMBING_DEMAND_CURVES).optional(),
    /** Pipe insulation by system kind and size band; absent: no schedule yet. */
    pipeInsulation: z.array(pipeInsulationRowSchema).max(80).optional(),
    /** Where the schedule's values come from, in words ("IECC 2021 Table C403.12.3 via the firm's spec"). */
    pipeInsulationSource: z.string().trim().min(1).max(200).optional(),
    /** Project-level hydrant/service flow test data (overridden by per-system flowTests or system design). */
    flowTest: waterFlowTestSchema.optional(),
    /** Per-system hydrant/service flow test data, keyed by system element id. */
    flowTests: z.record(z.string().min(1).max(200), waterFlowTestSchema).optional(),
    /** Project-level DHWR loop design defaults. */
    dhwr: dhwrDesignSchema.optional(),
    /** Per-system DHWR loop design overrides, keyed by system element id. */
    dhwrBySystem: z.record(z.string().min(1).max(200), dhwrDesignSchema).optional(),
    /** Flat cleanout spacing override (ft), overrides cleanoutSpacingBySize when set. */
    cleanoutSpacingFt: z.number().finite().positive().max(1000).optional(),
    /** Per-size horizontal drain cleanout spacing bands (IPC/VPC 2021 default 100 ft for all sizes). */
    cleanoutSpacingBySize: z.array(cleanoutSpacingBandSchema).min(1).max(20).optional(),
    /** Project/firm-configurable plumbing code compliance rule thresholds (IPC, UPC, state, or firm standards). */
    codeRules: plumbingCodeRulesSchema.optional(),
  })
  .strict();
export type PlumbingSettingsEntry = z.infer<typeof plumbingSettingsEntrySchema>;

/**
 * The cleanout spots a code edition requires beyond spacing, changes of direction and the building
 * drain junction, read from the project's code basis label:
 *  - the base of each stack: IPC 2015 and earlier (708.3.4), and the state codes built on them; IPC 2018 dropped it,
 *  - the upper terminal of each horizontal drain: the UPC (707.4).
 * The VPC 2021 is built on the IPC 2021, so it asks for neither. A project sets either rule outright with
 * `codeRules.cleanouts.requireAtStackBase` / `requireAtUpperEnd`.
 */
export function cleanoutEditionDefaults(codeBasis: string): { readonly requireAtStackBase: boolean; readonly requireAtUpperEnd: boolean; readonly stackBaseCite: string } {
  const upc = isUpc(codeBasis);
  const year = Number(/\b(19|20)\d{2}\b/.exec(codeBasis)?.[0] ?? NaN);
  const stackBase = !upc && Number.isFinite(year) && year <= 2015;
  return { requireAtStackBase: stackBase, requireAtUpperEnd: upc, stackBaseCite: upc ? "UPC 707" : "IPC 2015 708.3.4" };
}

/** The code basis names the Uniform Plumbing Code. */
const isUpc = (codeBasis: string): boolean => /\bUPC\b|uniform plumbing/i.test(codeBasis);

/**
 * UPC 708.1: 1/4 in. per ft, and 1/8 in. per ft for 4 in. and larger where the authority having jurisdiction
 * approves it. The model can't record that approval, so 4 in. and larger stay at 1/8 as before.
 */
const UPC_MIN_SLOPES: readonly DrainMinSlopeBand[] = [
  { maxNominalIn: 3, inPerFt: 0.25 },
  { maxNominalIn: 1000, inPerFt: 0.125 },
];

/** The minimum drain slopes of a code basis with no project slopes of its own. */
export function drainSlopeEditionDefaults(codeBasis: string): readonly DrainMinSlopeBand[] {
  return isUpc(codeBasis) ? UPC_MIN_SLOPES : DEFAULT_PLUMBING_CODE_RULES.drainage.minSlopes;
}

/** Resolve effective plumbing code rules by merging `plumbing_settings` overrides over IPC 2021 / ASPE defaults. */
export function resolvePlumbingCodeRulesFromEntry(entry: PlumbingSettingsEntry | null | undefined): ResolvedPlumbingCodeRules {
  const cr = entry?.codeRules;
  const configured = Boolean(cr || entry?.cleanoutSpacingFt !== undefined || entry?.cleanoutSpacingBySize !== undefined);
  const codeBasis = cr?.codeBasis ?? DEFAULT_PLUMBING_CODE_RULES.codeBasis;
  const maxSpacingFt = cr?.cleanouts?.maxSpacingFt ?? entry?.cleanoutSpacingFt ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.maxSpacingFt;
  const maxSpacingSmallDrainFt =
    cr?.cleanouts?.maxSpacingSmallDrainFt ??
    (cr?.cleanouts?.maxSpacingFt !== undefined || entry?.cleanoutSpacingFt !== undefined
      ? maxSpacingFt
      : isIpc2021Basis(codeBasis) ? DEFAULT_PLUMBING_CODE_RULES.cleanouts.maxSpacingSmallDrainFt : 50);
  const spacingBySize: readonly CleanoutSpacingBand[] =
    cr?.cleanouts?.spacingBySize ??
    entry?.cleanoutSpacingBySize ?? [
      { maxNominalIn: 3, spacingFt: maxSpacingSmallDrainFt },
      { maxNominalIn: 1000, spacingFt: maxSpacingFt },
    ];

  return {
    codeBasis,
    configured,
    cleanouts: {
      maxSpacingFt,
      maxSpacingSmallDrainFt,
      spacingBySize,
      maxDirectionChangeDeg: cr?.cleanouts?.maxDirectionChangeDeg ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.maxDirectionChangeDeg,
      directionChangeRunFt: cr?.cleanouts?.directionChangeRunFt ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.directionChangeRunFt,
      requireAtStackBase: cr?.cleanouts?.requireAtStackBase ?? cleanoutEditionDefaults(codeBasis).requireAtStackBase,
      requireAtUpperEnd: cr?.cleanouts?.requireAtUpperEnd ?? cleanoutEditionDefaults(codeBasis).requireAtUpperEnd,
      requireAtBuildingExit: cr?.cleanouts?.requireAtBuildingExit ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.requireAtBuildingExit,
      creditEquivalents: cr?.cleanouts?.creditEquivalents ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.creditEquivalents,
      existingClearanceFt: cr?.cleanouts?.existingClearanceFt ?? DEFAULT_PLUMBING_CODE_RULES.cleanouts.existingClearanceFt,
    },
    venting: {
      wetVentMaxDfuBySizeIn: {
        ...DEFAULT_PLUMBING_CODE_RULES.venting.wetVentMaxDfuBySizeIn,
        ...(cr?.venting?.wetVentMaxDfuBySizeIn ?? {}),
      },
      circuitVentMaxFixtures: cr?.venting?.circuitVentMaxFixtures ?? DEFAULT_PLUMBING_CODE_RULES.venting.circuitVentMaxFixtures,
      circuitVentMinSizeIn: cr?.venting?.circuitVentMinSizeIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.circuitVentMinSizeIn,
      circuitVentRequireReliefVent: cr?.venting?.circuitVentRequireReliefVent ?? DEFAULT_PLUMBING_CODE_RULES.venting.circuitVentRequireReliefVent,
      islandVentProhibitWaterCloset: cr?.venting?.islandVentProhibitWaterCloset ?? DEFAULT_PLUMBING_CODE_RULES.venting.islandVentProhibitWaterCloset,
      islandVentRequireReturnVent: cr?.venting?.islandVentRequireReturnVent ?? DEFAULT_PLUMBING_CODE_RULES.venting.islandVentRequireReturnVent,
      islandVentRequireCleanout: cr?.venting?.islandVentRequireCleanout ?? DEFAULT_PLUMBING_CODE_RULES.venting.islandVentRequireCleanout,
      stackVentMaxStories: cr?.venting?.stackVentMaxStories ?? DEFAULT_PLUMBING_CODE_RULES.venting.stackVentMaxStories,
      stackVentMaxDfu: cr?.venting?.stackVentMaxDfu ?? DEFAULT_PLUMBING_CODE_RULES.venting.stackVentMaxDfu,
      // A project's table replaces the built-in one whole: a jurisdiction that drops a row must not get the IPC row back.
      trapToVentMaxFtByTrapIn: cr?.venting?.trapToVentMaxFtByTrapIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.trapToVentMaxFtByTrapIn,
      trapArmMaxFallDiameters: cr?.venting?.trapArmMaxFallDiameters ?? DEFAULT_PLUMBING_CODE_RULES.venting.trapArmMaxFallDiameters,
      backToBackWcMinIn: cr?.venting?.backToBackWcMinIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.backToBackWcMinIn,
      doubleSanitaryTeeProhibitPumped: cr?.venting?.doubleSanitaryTeeProhibitPumped ?? DEFAULT_PLUMBING_CODE_RULES.venting.doubleSanitaryTeeProhibitPumped,
      fixtureOutletToTrapMaxIn: cr?.venting?.fixtureOutletToTrapMaxIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.fixtureOutletToTrapMaxIn,
      wetVentMaxUpstreamFixtures: cr?.venting?.wetVentMaxUpstreamFixtures ?? DEFAULT_PLUMBING_CODE_RULES.venting.wetVentMaxUpstreamFixtures,
      dryVentMinRiseAboveFloodRimIn: cr?.venting?.dryVentMinRiseAboveFloodRimIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.dryVentMinRiseAboveFloodRimIn,
      aavMinAboveDrainIn: cr?.venting?.aavMinAboveDrainIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.aavMinAboveDrainIn,
      aavStackMinAboveFloodRimIn: cr?.venting?.aavStackMinAboveFloodRimIn ?? DEFAULT_PLUMBING_CODE_RULES.venting.aavStackMinAboveFloodRimIn,
      aavRequireSameFloor: cr?.venting?.aavRequireSameFloor ?? DEFAULT_PLUMBING_CODE_RULES.venting.aavRequireSameFloor,
      aavRequireOpenAirVent: cr?.venting?.aavRequireOpenAirVent ?? DEFAULT_PLUMBING_CODE_RULES.venting.aavRequireOpenAirVent,
      ventUpsizeOverFt: cr?.venting?.ventUpsizeOverFt ?? DEFAULT_PLUMBING_CODE_RULES.venting.ventUpsizeOverFt,
    },
    water: {
      maxColdVelocityFps: cr?.water?.maxColdVelocityFps ?? DEFAULT_PLUMBING_CODE_RULES.water.maxColdVelocityFps,
      maxHotVelocityFps: cr?.water?.maxHotVelocityFps ?? DEFAULT_PLUMBING_CODE_RULES.water.maxHotVelocityFps,
      maxDhwrVelocityFps: cr?.water?.maxDhwrVelocityFps ?? DEFAULT_PLUMBING_CODE_RULES.water.maxDhwrVelocityFps,
      maxStaticPressurePsi: cr?.water?.maxStaticPressurePsi ?? DEFAULT_PLUMBING_CODE_RULES.water.maxStaticPressurePsi,
    },
    drainage: {
      minSlopes: cr?.drainage?.minSlopes ?? drainSlopeEditionDefaults(codeBasis),
      vtrIntakeHorizClearanceFt: cr?.drainage?.vtrIntakeHorizClearanceFt ?? DEFAULT_PLUMBING_CODE_RULES.drainage.vtrIntakeHorizClearanceFt,
      vtrIntakeVertClearanceFt: cr?.drainage?.vtrIntakeVertClearanceFt ?? DEFAULT_PLUMBING_CODE_RULES.drainage.vtrIntakeVertClearanceFt,
    },
  };
}

export const DEFAULT_PLUMBING_SETTINGS_ENTRY: PlumbingSettingsEntry = { type: "plumbing_settings", name: PLUMBING_SETTINGS_NAME, sizingMode: "check" };

/**
 * The project record and a system override in the shape the calc pack's
 * `resolveSizingMode` / `resolveDemandCurve` take (packages/bim-calc
 * plumbing settings), so the kernel never decides the mode on its own.
 */
export function sizingInputs(
  project: PlumbingSettingsEntry | null,
  system: { readonly sizingMode?: PipeSizingMode | null; readonly demandCurve?: PlumbingDemandCurve | null } | null | undefined,
): { readonly project: { readonly sizing_mode: PipeSizingMode; readonly building_type?: PlumbingBuildingType; readonly demand_curve?: PlumbingDemandCurve }; readonly system: { readonly sizing_mode?: PipeSizingMode; readonly demand_curve?: PlumbingDemandCurve } } {
  const p = project ?? DEFAULT_PLUMBING_SETTINGS_ENTRY;
  return {
    project: { sizing_mode: p.sizingMode, ...(p.buildingType ? { building_type: p.buildingType } : {}), ...(p.demandCurve ? { demand_curve: p.demandCurve } : {}) },
    system: { ...(system?.sizingMode ? { sizing_mode: system.sizingMode } : {}), ...(system?.demandCurve ? { demand_curve: system.demandCurve } : {}) },
  };
}

/**
 * Nominal thermal insulance R-value (h·ft²·°F/Btu) for pipe insulation of thickness `thicknessIn`
 * and optional `material`, using standard ASHRAE/ASTM C547 conductivity factors when `explicitRValue` is absent.
 */
export function pipeInsulationRValue(thicknessIn: number, material?: string, explicitRValue?: number): number {
  if (explicitRValue !== undefined && Number.isFinite(explicitRValue) && explicitRValue >= 0) {
    return Math.round(explicitRValue * 100) / 100;
  }
  if (!Number.isFinite(thicknessIn) || thicknessIn <= 0) return 0;
  const m = (material ?? "").toLowerCase();
  // Typical k-values in Btu·in/(h·ft²·°F) at 75–100 °F mean temperature.
  let k = 0.25; // fiberglass / mineral wool default (R-4.0 / in)
  if (m.includes("phenolic")) k = 0.16;
  else if (m.includes("polyisocyanurate") || m.includes("polyiso") || m.includes("pir")) k = 0.18;
  else if (m.includes("elastomeric") || m.includes("armaflex") || m.includes("rubber")) k = 0.27;
  else if (m.includes("cellular") || m.includes("foamglass")) k = 0.29;
  else if (m.includes("calcium") || m.includes("silicate")) k = 0.38;
  return Math.round((thicknessIn / k) * 10) / 10;
}

/**
 * The schedule's insulation for one pipe: the first row for its system kind
 * whose band the size is below (rows are read smallest band first). Null:
 * the schedule says nothing for this pipe; `{ thicknessIn: 0 }`: it says none.
 */
export function scheduledPipeInsulation(
  rows: readonly PipeInsulationRow[] | undefined,
  kind: SystemKind,
  nominalIn: number,
): { readonly thicknessIn: number; readonly material?: string; readonly rValue?: number } | null {
  const mine = (rows ?? []).filter((r) => r.systemKinds.includes(kind)).sort((a, b) => a.belowNominalIn - b.belowNominalIn);
  const row = mine.find((r) => nominalIn < r.belowNominalIn - 1e-9) ?? null;
  return row
    ? {
        thicknessIn: row.thicknessIn,
        ...(row.material ? { material: row.material } : {}),
        ...(row.rValue !== undefined ? { rValue: row.rValue } : {}),
      }
    : null;
}
