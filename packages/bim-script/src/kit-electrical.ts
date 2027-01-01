import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import {
  ARC_FLASH_IEEE1584_CALC_ID,
  SUPPLY_STANDARD_NAME,
  TRANSFORMER_SIZING_CALC_ID,
  TRANSFORMER_SIZING_SHEET_ID,
  arcFlashIeee1584InputSchema,
  arcFlashIeee1584SheetOptions,
  supplyStandardOf,
  transformerSizingBlockOptions,
  transformerSizingInputSchema,
  transformerSizingInputsFromOptions,
  type ArcFlashEquipmentClass,
  type ArcFlashIeee1584Detail,
  type ElectrodeConfig,
  type ArcFlashProjectStatus,
  type ArcRatingDecision,
  type SupplyStandard,
} from "@permitzip/bim-pack-electrical";
import { partMountState, isReadonlyArray, elementsOfKind, type Command, type ConduitType, type InputRef, type ModelState, type ParamValue, type PartTypeDefinition, type ViewElement, type ViewProps } from "@permitzip/bim-kernel";
import { refuseExtraUnit } from "./length-option";
import { measureIn, type Measure, type MoneyAmount } from "@permitzip/bim-units";
import { DEMAND_FACT_NAME, type RunResult } from "@permitzip/bim-calc";
import { schoolLightingMinimum2020 } from "@permitzip/bim-library/bim-calc";
import { officeReceptacleMinimum2020, type DemandProfileItem } from "@permitzip/bim-library";
import { ScriptRunError, type ScriptContext } from "./context";
import { editElementValues, type ScriptExportRequest } from "./output";
import type { PlacedPart } from "./kit-building";
import { onWorking, onWorkingWithTouched, sliceOf } from "./working";
import { reviewEquipmentSupply } from "./kit-equipment-supply";
export type { EquipmentSupplyReview, EquipmentSupplySpec } from "./kit-equipment-supply";
import { placeConduitBox as placeConduitBoxImpl, type PlacedConduitBox, type PlaceConduitBoxSpec } from "./kit-run-parts";
export type { PlacedConduitBox, PlaceConduitBoxSpec } from "./kit-run-parts";
import { powerScenario } from "./kit-power-scenario";
import { comparePowerVariants } from "./kit-power-variants";
import { loadBasis } from "./kit-load-basis";
import { utilityBoundary } from "./kit-utility-boundary";
import { transformerCandidates } from "./kit-transformer-candidates";
import { lpdCompliance, lpdComplianceBlock } from "./kit-lpd-compliance";
import { annualDaylightStudy } from "./kit-annual-daylight";
import { generatorSizing, generatorSizingBlock } from "./kit-generator-sizing";
import { harmonicDistortionBlock, harmonicDistortionCheck } from "./kit-harmonic-distortion";
import { solarPv } from "./kit-solar-pv";
import { groundGrid } from "./kit-ground-grid";
import { batteryUpsIeee485Kit } from "./kit-battery-ups";
import { lightningNfpa780, lightningNfpa780Block } from "./kit-lightning-nfpa780";
import { powerFactorCapacitor, powerFactorCapacitorBlock } from "./kit-power-factor-capacitor";
import {
  motorStartingVd,
  motorStartingVdBlock,
  type MotorStartingVdBlockResult,
  type MotorStartingVdBlockSpec,
  type MotorStartingVdResult,
  type MotorStartingVdSpec,
} from "./kit-motor-starting-vd";
import { evseEmsNec625, evseEmsNec625Block } from "./kit-evse-ems-nec625";
import {
  cableTrayNec392,
  cableTrayNec392Block,
  type CableTrayNec392BlockResult,
  type CableTrayNec392BlockSpec,
  type CableTrayNec392Result,
  type CableTrayNec392Spec,
} from "./kit-cable-tray-nec392";
import { nacVoltageDrop, nacVoltageDropBlock } from "./kit-nac-voltage-drop";
import { selectiveCoordination, selectiveCoordinationBlock } from "./kit-selective-coordination";
import { documents } from "./kit-documents";

export type ElectricalSupplyStandard = SupplyStandard;
export type {
  ArcFlashCaseResult,
  ArcFlashEnclosureDetail,
  ArcFlashEquipmentClass,
  ArcFlashIeee1584Detail,
  ElectrodeConfig,
  EnclosureType,
  ArcFlashProjectStatus,
  ArcRatingDecision,
} from "@permitzip/bim-pack-electrical";

/** Input specification for `electrical.arcFlashIeee1584` (IEEE Std 1584-2018 / NFPA 70E-2024). */
export interface ArcFlashIeee1584Spec {
  readonly equipment_label?: string;
  readonly v_oc_kv: number;
  readonly i_bf_ka: number;
  readonly electrode_config: ElectrodeConfig;
  readonly equipment_class?: ArcFlashEquipmentClass;
  readonly gap_mm?: number;
  readonly working_distance_mm?: number;
  readonly enclosure_height_mm?: number;
  readonly enclosure_width_mm?: number;
  readonly enclosure_depth_mm?: number;
  readonly arc_duration_ms: number;
  readonly reduced_arc_duration_ms?: number;
  readonly transformer_kva?: number;
  readonly max_incident_energy_cal_cm2?: number;
}

/** Result returned by `electrical.arcFlashIeee1584`. */
export interface ArcFlashIeee1584Result {
  readonly calc: "electrical.arc_flash_ieee1584";
  readonly projectLimitStatus: ArcFlashProjectStatus;
  readonly exceeds40Cal: boolean;
  readonly ratingDecision: ArcRatingDecision;
  readonly minimumArcRatingCalCm2: number | null;
  readonly boundaryCase: "nominal" | "reduced";
  readonly governingCase: "nominal" | "reduced";
  readonly incidentEnergyCalCm2: number;
  readonly afbMm: number;
  readonly detail: ArcFlashIeee1584Detail;
  readonly calculation: RunResult;
}

/** Input specification for `electrical.arcFlashIeee1584Block` (live `CALC_SHEET_POINT` block). */
export interface ArcFlashIeee1584BlockSpec extends ArcFlashIeee1584Spec {
  /** Optional mark appended to the sheet block heading (e.g. "MCC-1"). */
  readonly mark?: string;
  /** Optional explicit sheet block title; defaults to an IEEE 1584-2018 / NFPA 70E-2024 heading. */
  readonly title?: string;
}

/** Ready-to-place block payload returned by `electrical.arcFlashIeee1584Block`. */
export interface ArcFlashIeee1584BlockOptions {
  readonly template: "electrical.arc_flash_ieee1584";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number>>;
}

export type {
  BatteryChemistry,
  BatteryDutyPeriodSpec,
  BatteryDutySectionResult,
  BatterySystemMode,
  BatteryUpsIeee485BlockResult,
  BatteryUpsIeee485CheckResult,
  BatteryUpsIeee485Result,
  BatteryUpsIeee485Spec,
  BatteryUpsStatus,
} from "./kit-battery-ups";

export type { DeclaredPowerTransfer, DeclaredPowerVariant, PowerVariantComparisonSpec, PowerVariantComparison } from "./kit-power-variants";
export type { PowerScenarioDevice, PowerScenarioConnection, PowerScenarioSpec, PowerScenarioReport } from "./kit-power-scenario";
export type { LoadBasisSpec, LoadBasisConsumerInput, LoadBasisFacts, LoadBasisReport, LoadBasisRow } from "./kit-load-basis";
export type { UtilityAmountInput, UtilityBoundarySpec, UtilityBoundaryReport, UtilityEndpoint } from "./kit-utility-boundary";
export type { TransformerCandidateCheck, TransformerCandidatesResult, TransformerCandidatesSpec } from "./kit-transformer-candidates";
export type {
  LpdAdditionalAllowanceCategory,
  LpdAdditionalAllowanceSpec,
  LpdAllowanceOverrideSpec,
  LpdBuildingType,
  LpdCodeEdition,
  LpdComplianceBlockSpec,
  LpdComplianceSpec,
  LpdFixtureSpec,
  LpdPafCreditSpec,
  LpdSpaceSpec,
  LpdSpaceType,
} from "./kit-lpd-compliance";
export type {
  SolarPvInterconnectionMethod,
  SolarPvInterconnectionStatus,
  SolarPvResult,
  SolarPvSizingBlockResult,
  SolarPvSizingResult,
  SolarPvSizingSpec,
  SolarPvStatus,
} from "./kit-solar-pv";
export type {
  LightningConductorMaterial,
  LightningConsequenceClass,
  LightningConstructionClass,
  LightningContentsClass,
  LightningLocationClass,
  LightningNfpa780Block,
  LightningNfpa780BlockSpec,
  LightningNfpa780Spec,
  LightningOccupancyClass,
  LightningSystemClass,
} from "./kit-lightning-nfpa780";
export type {
  PowerFactorCapacitorBlock,
  PowerFactorCapacitorDetail,
  PowerFactorCapacitorResult,
  PowerFactorCapacitorSpec,
  PowerFactorCapacitorStatus,
  PowerFactorDirection,
  ShortCircuitSource,
} from "./kit-power-factor-capacitor";
export type {
  MotorStarterComparisonRow,
  MotorStarterType,
  MotorStartingImpedanceSummary,
  MotorStartingVdBlockResult,
  MotorStartingVdBlockSpec,
  MotorStartingVdResult,
  MotorStartingVdSpec,
  NemaMotorCodeLetter,
} from "./kit-motor-starting-vd";
export type {
  CableTrayAmpacityOutput,
  CableTrayCableEntrySpec,
  CableTrayCableOutput,
  CableTrayCategory,
  CableTrayFillOutput,
  CableTrayNec392BlockResult,
  CableTrayNec392BlockSpec,
  CableTrayNec392Result,
  CableTrayNec392Spec,
  CableTrayStructuralOutput,
  CableTrayType,
  CableTrayVoltageSeparationOutput,
  CableVoltageClass,
  NemaLoadClass,
} from "./kit-cable-tray-nec392";
export type {
  ElectricalSelectiveCoordinationBlock,
  ElectricalSelectiveCoordinationBlockSpec,
  ElectricalSelectiveCoordinationSpec,
  ElectricalSelectiveDeviceType,
  ElectricalSelectiveSystemClass,
} from "./kit-selective-coordination";
export type {
  AnnualDaylightNoteCode,
  AnnualDaylightOccupiedHoursSpec,
  AnnualDaylightRoomResult,
  AnnualDaylightSiteSpec,
  AnnualDaylightSiteSummary,
  AnnualDaylightStudyResult,
  AnnualDaylightStudySpec,
  AnnualDaylightThresholdsSpec,
  AnnualDaylightUnstudiedRoom,
  AnnualDaylightWeatherSummary,
  HourlySkyPoint,
} from "./kit-annual-daylight";
export type {
  GeneratorAspiration,
  GeneratorDuty,
  GeneratorFuel,
  GeneratorFuelLoadBasis,
  GeneratorFuelResult,
  GeneratorGeneralLoadSpec,
  GeneratorGoverningCriterion,
  GeneratorLoadResult,
  GeneratorLoadSpec,
  GeneratorMotorLoadSpec,
  GeneratorResistiveLoadSpec,
  GeneratorSizingBlockOptions,
  GeneratorSizingBlockSpec,
  GeneratorSizingCheckResult,
  GeneratorSizingResult,
  GeneratorSizingSpec,
  GeneratorStepResult,
  GeneratorStepSpec,
  GeneratorUpsLoadSpec,
  GeneratorXdSourcedInput,
  MotorStartingMethod,
  NemaCodeLetter,
} from "./kit-generator-sizing";
export type {
  CurrentHarmonicCheckRow,
  CurrentHarmonicEntry,
  HarmonicBandId,
  HarmonicDistortionBlockOptions,
  HarmonicDistortionBlockSpec,
  HarmonicDistortionCheckResult,
  HarmonicDistortionCheckSpec,
  HarmonicDistortionResult,
  HarmonicLoadPreset,
  HarmonicSystemType,
  IscIlTierId,
  KRatingTier,
  VoltageHarmonicCheckRow,
  VoltageHarmonicEntry,
  VoltageLimitTierId,
} from "./kit-harmonic-distortion";

export type {
  GroundGridBodyWeight,
  GroundGridConductorMaterial,
  GroundGridIeee80BlockResult,
  GroundGridIeee80CheckResult,
  GroundGridIeee80Result,
  GroundGridIeee80Spec,
  GroundGridStatus,
} from "./kit-ground-grid";
export type {
  EvseChargerLevel,
  EvseComplianceStatus,
  EvseConductorSelection,
  EvseConduitType,
  EvseEmsMode,
  EvseEmsNec625BlockResult,
  EvseEmsNec625BlockSpec,
  EvseEmsNec625CheckResult,
  EvseEmsNec625Result,
  EvseEmsNec625Spec,
  EvsePhase,
  EvseServiceVoltage,
} from "./kit-evse-ems-nec625";
export type {
  NacBatterySizingOutput,
  NacCalculationMethod,
  NacCircuitClass,
  NacComplianceFlagsOutput,
  NacComplianceStatus,
  NacFeedDirection,
  NacSegmentOutput,
  NacSegmentSpec,
  NacVoltageDropBlockResult,
  NacVoltageDropBlockSpec,
  NacVoltageDropResult,
  NacVoltageDropSpec,
  NacWireAwg,
  NacWireOptionOutput,
} from "./kit-nac-voltage-drop";

/**
 * `electrical`: photometric & emergency egress lighting helpers for scripts.
 *
 * Uses the working model for reads and issues
 * ordinary kernel edits (`save_catalog_entry`, `set_element_values`,
 * `set_view_properties`) and invokes the Electrical pack's registered
 * `CALC_POINT` calculations (`electrical.photometrics_normal`,
 * `electrical.photometrics_egress`) on the script's live working model.
 */

/** Segment-wide declarations. Omit a field to keep it, pass null to clear it. */
export interface RacewayInstallation {
  readonly grade?: "above" | "below" | null;
  readonly pvcSchedule?: "40" | "80" | null;
}

export type LuminaireEmergencyMode = "none" | "battery_pack" | "generator_circuit" | "inverter" | "self_powered";
export type LuminaireEmergencyRole = "luminaire" | "emergency_heads" | "exit_sign";
export type PhotometricOverlayMode = "off" | "normal" | "egress" | "site";

export interface ExteriorPhotometricsSpec {
  /** Calculation grid spacing (length Measure or feet number; default 10 ft). */
  readonly gridSpacing?: Measure | number;
  /** Property-line perimeter sample spacing (length Measure or feet number; default 10 ft). */
  readonly propertyLineSpacing?: Measure | number;
  /** Max allowable light trespass at the property line (fc; default 0.5 fc). */
  readonly maxPropertyLineFc?: number;
  /** Target average site illuminance (fc; default 1.0 fc). */
  readonly targetAvgFc?: number;
  /** Target minimum site illuminance (fc; default 0.2 fc). */
  readonly targetMinFc?: number;
  /** Max-to-min uniformity ratio limit (default 15:1). */
  readonly maxToMinRatio?: number;
  /** Cast 3D building shadows across exterior grids (default true). */
  readonly includeBuildingShadows?: boolean;
}

/** One drawing record. All section and hub dimensions use mm, except the nominal inch trade size. */
export type RacewayProductSpec = {
  readonly maker: string;
  readonly catalog: string;
  readonly source: string;
  readonly conduitType: Exclude<ConduitType, "ser" | "seu">;
  readonly tradeInches: number;
  readonly outsideDiameterMm: number;
  readonly internalAreaMm2: number;
} & ({
  readonly kind: "LB" | "LL" | "LR" | "T" | "C";
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly depthMm: number;
  readonly hubs: readonly {
    readonly face: "top" | "bottom" | "left" | "right" | "back";
    readonly offsetMm: readonly [number, number];
    readonly projectionMm: number;
    readonly diameterMm: number;
  }[];
  readonly pullPointSource?: string;
} | {
  readonly kind: "sweep";
  readonly angleDeg: number;
  readonly radiusMm: number;
  readonly inletStraightMm: number;
  readonly outletStraightMm: number;
});

export interface LuminaireSourceEvidenceSpec {
  /** Exact placed native lighting fixture IDs, at most eight. */
  readonly fixtureIds: readonly string[];
  /** Optionally require the same saved model or working copy. */
  readonly expectedModelId?: string;
  /** A known saved revision. Refuses instead of silently reporting from another revision. */
  readonly expectedRevision?: number;
}

export interface LuminaireIesSpec {
  /** Built-in profile id (`"troffer_2x4_led"`, `"downlight_6_led"`, `"linear_pendant_led"`, `"exit_combo_wall_pack"`, `"exterior_wall_pack_led"`) or a model catalog profile name. */
  readonly profile?: string;
  /** Custom IES LM-63-1995/2002/19 file text. When `saveAsProfile` is given, saved once as a deduplicated `photometric_profile` catalog record. */
  readonly iesText?: string;
  /** Optional catalog name to save `iesText` under (`save_catalog_entry` type `"photometric_profile"`), then reference via `electrical.photometric_profile`. */
  readonly saveAsProfile?: string;
  /** Emergency lighting mode for NFPA 101 / IBC egress compliance. */
  readonly emergencyMode?: LuminaireEmergencyMode;
  /** Rated emergency lumen output (lm). */
  readonly emergencyLumens?: number;
  /** Emergency ballast/driver factor in [0, 1]. */
  readonly emergencyBallastFactor?: number;
  /** Supported minutes on the stated source at connected load. */
  readonly emergencyRuntimeMin?: number;
  /** Minimum fraction of initial emergency output through that duration, in [0, 1]. */
  readonly emergencyEndFactor?: number;
  /** Explicitly mark luminaire as an emergency egress fixture. */
  readonly egressFixture?: boolean;
  /** What it does in an emergency, stated rather than read from its name: `"luminaire"`, `"emergency_heads"` (light the floor on power failure only) or `"exit_sign"` (lights no floor). */
  readonly emergencyRole?: LuminaireEmergencyRole;
  /** Lamp Lumen Depreciation factor (default 0.90). */
  readonly lld?: number;
  /** Luminaire Dirt Depreciation factor (default 0.92). */
  readonly ldd?: number;
  /** Overall Light Loss Factor override (defaults to `lld * ldd`). */
  readonly llf?: number;
  /** Luminaire aiming tilt angle from nadir in degrees. */
  readonly tiltDeg?: number;
}

export type PhotometricsCalculationMode = "simplified" | "detailed" | "surfaces";
export type RadiosityMethod = "patch_radiosity" | "cavity";
export type DaylightSkyModel = "cie_overcast" | "cie_clear" | "cie_intermediate";

export interface DaylightSpec {
  /** Enable CIE sky dome + direct solar daylighting (default true when object is passed). */
  readonly enabled?: boolean;
  /** CIE sky luminance distribution (`"cie_overcast"` for Daylight Factor, `"cie_clear"`, or `"cie_intermediate"`). */
  readonly skyModel?: DaylightSkyModel;
  /** Unobstructed outdoor horizontal diffuse sky illuminance in fc (default 1000 fc). */
  readonly outdoorHorizontalFc?: number;
  /** Solar azimuth in degrees clockwise from +Y North (default 180°). */
  readonly sunAzimuthDeg?: number;
  /** Solar altitude above horizon in degrees (default 45°). */
  readonly sunElevationDeg?: number;
  /** Direct normal solar beam illuminance in fc for clear/intermediate skies. */
  readonly directSunNormalFc?: number;
  /** Include electric luminaires alongside daylight (default true in `runPhotometrics`, false in `runDaylightAnalysis`). */
  readonly includeElectric?: boolean;
}

export interface PhotometricsRunSpec {
  /** Optional level id or level name filter. */
  readonly level?: string;
  /** Optional subset of space/room ids. */
  readonly spaceIds?: readonly string[];
  /** Grid spacing (length Measure or feet number; default 2 ft). */
  readonly gridSpacing?: Measure | number;
  /** Workplane elevation AFF (length Measure or inches number; defaults to 30" for rooms, 0" for corridors/stairs). */
  readonly workplaneHeight?: Measure | number;
  /**
   * Calculation fidelity mode:
   * - `"simplified"`: shell-only space plane at `workplaneHeight` with standard reflectances (ignores furniture).
   * - `"detailed"` (default): derives ceiling/wall/floor reflectances from the Materials Library, applies glazing transmittance, runs 4-bounce spatially-resolved patch radiosity, and includes furniture & stair occlusion.
   * - `"surfaces"`: full `"detailed"` physics plus fine-grid evaluation on kitchen countertops, islands, worktables, vanities & rising 3D stair treads.
   */
  readonly calculationMode?: PhotometricsCalculationMode;
  /** Derive ceiling/wall/floor reflectances from assigned Materials Library entries. */
  readonly useMaterialReflectances?: boolean;
  /** Include furniture, casework, kitchen counters & equipment in 3D ray occlusion. */
  readonly includeFurnitureOcclusion?: boolean;
  /** Evaluate horizontal task surfaces (counters, desks, vanities) & multi-flight 3D stair treads. */
  readonly includeTaskSurfaces?: boolean;
  /** Include diffuse inter-reflectance (default true). */
  readonly interReflectance?: boolean;
  /** Inter-reflectance solver: `"patch_radiosity"` (4-bounce spatially-resolved patch radiosity, default in detailed/surfaces) or `"cavity"` (fast uniform room average). */
  readonly radiosityMethod?: RadiosityMethod;
  /** Optional CIE sky dome + direct solar daylighting through windows, glazed curtain walls, and skylights. */
  readonly daylight?: DaylightSpec;
  /** Optional room surface reflectances overriding Materials Library & defaults. */
  readonly reflectances?: { readonly ceiling?: number; readonly wall?: number; readonly floor?: number };
}

export interface DaylightAnalysisSpec extends Omit<PhotometricsRunSpec, "daylight"> {
  /** CIE sky model (default `"cie_overcast"` for LEED / EN 17037 Daylight Factor). */
  readonly skyModel?: DaylightSkyModel;
  /** Unobstructed outdoor horizontal sky illuminance in fc (default 1000 fc). */
  readonly outdoorHorizontalFc?: number;
  /** Solar azimuth in degrees clockwise from +Y North (default 180°). */
  readonly sunAzimuthDeg?: number;
  /** Solar altitude above horizon in degrees (default 45°). */
  readonly sunElevationDeg?: number;
  /** Direct normal solar beam illuminance in fc for clear/intermediate skies. */
  readonly directSunNormalFc?: number;
  /** Include electric luminaires in addition to daylight (default false — pure Daylight Factor). */
  readonly includeElectric?: boolean;
}

export interface RadianceExportSpec {
  /** Sky model for `sky.rad` `!gensky` header (default `"cie_overcast"`). */
  readonly skyModel?: DaylightSkyModel;
  /** Solar azimuth in degrees clockwise from +Y North (default 180°). */
  readonly sunAzimuthDeg?: number;
  /** Solar altitude above horizon in degrees (default 45°). */
  readonly sunElevationDeg?: number;
  /** Include electric luminaires & `.ies` files (default true). */
  readonly includeLuminaires?: boolean;
  /** Sensor grid spacing for `sensors.pts` (length Measure or feet number; default 2 ft). */
  readonly gridSpacing?: Measure | number;
  /** Workplane elevation AFF for `sensors.pts` (length Measure or inches number; default 30"). */
  readonly workplaneHeight?: Measure | number;
}

export interface RadianceExportFileSpec extends RadianceExportSpec {
  /** Optional download file name (`.zip` appended if omitted). */
  readonly fileName?: string;
  /** Optional label shown in `exported_files`. */
  readonly label?: string;
}

export interface EgressLightingCheckSpec {
  /** Optional level id or level name filter. */
  readonly level?: string;
  /** Grid spacing (length Measure or feet number; default 2 ft). */
  readonly gridSpacing?: Measure | number;
  /** Floor plane elevation AFF (length Measure or inches number; default 0"). */
  readonly workplaneHeight?: Measure | number;
  /** Calculation fidelity mode (`"simplified"` ignores furniture occlusion; `"detailed"` includes furniture & 3D multi-flight stair treads). */
  readonly calculationMode?: PhotometricsCalculationMode;
  /** Include furniture/casework occlusion along egress paths. */
  readonly includeFurnitureOcclusion?: boolean;
  /** Include diffuse inter-reflectance (default false — conservative direct-only per NFPA 101). */
  readonly interReflectance?: boolean;
  /** Battery 90-minute end-of-discharge derate factor (default 0.60). */
  readonly battery90MinDerate?: number;
  /** Optional explicit egress path polygons or polylines (coordinates in length Measures or mm). */
  readonly egressPaths?: readonly {
    readonly id: string;
    readonly name: string;
    readonly levelId?: string;
    readonly levelName?: string;
    readonly outline?: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
    readonly polyline?: readonly { readonly x: Measure | number; readonly y: Measure | number }[];
    readonly widthFt?: number;
  }[];
  /** Evaluate only explicit `egressPaths`, skipping auto-derived corridor/stair/exit-discharge zones. */
  readonly explicitOnly?: boolean;
  /**
   * Which doors get an exit discharge pad. `"designated"`: the doors whose Designated exit (Openings) value is Yes, read
   * from the doors in the script's reads (list `"opening"` in `reads.kinds`). An id list: those doors. A listed door that
   * isn't an exterior ground-floor door is reported as not checked. Absent: every exterior ground-floor door.
   */
  readonly exitDoors?: "designated" | readonly string[];
}

/** The Openings add-on's stored Yes/No "Designated exit" door value (`openings.egress_door`). Only an authored Yes counts. */
const DESIGNATED_EXIT_KEY = "openings.egress_door";

function designatedExitDoors(ctx: ScriptContext): string[] {
  return ctx.model
    .ofKind("opening")
    .filter((el) => {
      if (el.kind !== "opening" || el.openingType !== "door") return false;
      const value = el.values?.[DESIGNATED_EXIT_KEY];
      if (value == null || (typeof value === "string" && !value.trim())) return false;
      if (typeof value !== "boolean") throw new Error(`Door ${el.mark || el.id} has an unreadable Designated exit value. Set it to Yes or No before checking egress lighting.`);
      return value;
    })
    .map((el) => el.id)
    .sort();
}

export interface PhotometricOverlaySpec {
  readonly mode: PhotometricOverlayMode;
  readonly showContours?: boolean;
  /** Show a filled footcandle heatmap and color key on normal lighting plans (default false). */
  readonly showHeatmap?: boolean;
  /** Limit normal lighting to these space or room IDs on the view level. */
  readonly spaceIds?: readonly string[];
  readonly showGridValues?: boolean;
  readonly showFailingHighlights?: boolean;
  readonly gridSpacing?: Measure | number;
  readonly workplaneHeight?: Measure | number;
  readonly contourLevels?: readonly number[];
}

export interface InsertDisconnectSpec {
  /** Optional explicit disconnect part ID (defaults to `disc-<equipmentId>`). */
  readonly disconnectId?: string;
  /** Disconnect mark shown on plan & One-Line (defaults to `SD-<equipment.mark>`). */
  readonly mark?: string;
  /** Optional explicit built-in or model part type ID (defaults to NEMA 3R/1 non-fused or fused disconnect matched to ratingA). */
  readonly typeId?: string;
  /** Choose a fused disconnect switch when auto-selecting the built-in type (default false). */
  readonly fused?: boolean;
  /** Optional XY offset from the equipment's position (defaults to `[-900 mm, 0]`, within sight per NEC 440.14). */
  readonly offset?: { readonly x?: Measure | number; readonly y?: Measure | number };
  /** Optional mounting height AFF (defaults to the equipment's offsetMm or 1200 mm). */
  readonly height?: Measure | number;
  /** Optional upstream panel/bus ID when the equipment is not yet circuited. */
  readonly sourceId?: string;
  /** Optional breaker positions on `sourceId` when creating a new upstream link. */
  readonly positions?: readonly number[];
  /**
   * Amps the switch must carry (defaults to the existing circuit's rating or 30 A). An existing
   * circuit keeps its own breaker rating, and the switch covers that too. With `sourceId` and no
   * circuit yet, this is also the new circuit's breaker.
   */
  readonly ratingA?: number;
  /** Optional downstream link ID (defaults to `ckt-<disconnectId>-to-<equipmentId>`). */
  readonly downstreamLinkId?: string;
}

export interface InsertDisconnectResult {
  readonly disconnectId: string;
  readonly mark: string;
  readonly typeId: string;
  readonly upstreamLinkId: string | null;
  readonly downstreamLinkId: string;
  /** What to check: the unit moved off a shared circuit, or the switch's fuses or breaker differ from the rating. */
  readonly notes: readonly string[];
}

function asFt(value: Measure | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  refuseExtraUnit(value, "The length");
  return typeof value === "number" ? value : measureIn(value, "ft");
}

function asIn(value: Measure | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  refuseExtraUnit(value, "The length");
  return typeof value === "number" ? value : measureIn(value, "in");
}

function asMm(value: Measure | number): number {
  refuseExtraUnit(value, "The length");
  return typeof value === "number" ? value : measureIn(value, "mm");
}

function resolveView(model: ModelState, ref: string): ViewElement {
  const exact = model.elements[ref];
  if (exact?.kind === "view") return exact;
  const low = ref.trim().toLowerCase();
  const byName = [...elementsOfKind(model.elements, "view")].find((v) => v.name.trim().toLowerCase() === low);
  if (byName) return byName;
  throw new Error(`No view "${ref}" in the model. Create or pass a floor/ceiling plan view id or name.`);
}

function resolveLuminaireIds(
  model: ModelState,
  target: string | PlacedPart | readonly (string | PlacedPart)[],
): string[] {
  const refs = isReadonlyArray(target) ? target : [target];
  const ids = new Set<string>();
  for (const r of refs) {
    const id = typeof r === "string" ? r : r.id;
    const el = model.elements[id];
    if (!el) throw new Error(`No element "${id}" found in the working model.`);
    if (el.kind === "part") {
      ids.add(el.id);
    } else if (el.kind === "part_type") {
      // Apply to every placed luminaire instance of this part type
      for (const part of elementsOfKind(model.elements, "part")) {
        if (part.typeId === el.id) ids.add(part.id);
      }
    } else {
      throw new Error(`Expected a lighting fixture part or part_type, got ${el.kind} (${id}).`);
    }
  }
  return [...ids];
}

/** A demand profile as it is saved: whole (schema 2) or derived (`base` and `overrides`, a reason on each). */
export type DemandProfileData = { readonly id: string; readonly inventoryOnly?: boolean } & Readonly<Record<string, unknown>>;

export interface DemandProfileSaveSpec {
  /** The profile. Its id is the name schedules, panels and reads use for it. */
  readonly profile: DemandProfileData;
  /** The code edition whose conductor and device tables go with it ("2020", "2023"). */
  readonly edition: string;
  readonly description?: string;
  /** Values for the facts the profile declares, each in its declared unit. */
  readonly facts?: Readonly<Record<string, number>>;
}

export interface NodeDemandProfileSpec {
  /** The id of a registered rule set or of a profile saved in the model. `null` clears the node's own profile. */
  readonly profile: string | null;
  /** Why this node departs from the schedule's rules. Required with a profile; it prints under the node's schedule. */
  readonly reason?: string;
  /** Facts the profile reads about this node (`{ floor_area: 120 }`). `null` clears them; absent leaves them as they are. */
  readonly facts?: Readonly<Record<string, number>> | null;
}

/** Check one rectangular section. Include non-current-carrying conductors in the inventory. */
export interface WirewayFillSpec {
  readonly necEdition?: "2020" | "2023";
  readonly enclosure: "metal_wireway" | "sheet_metal_auxiliary_gutter";
  readonly clearHeight: Measure;
  readonly clearDepth: Measure;
  readonly conductors: readonly { readonly size: string; readonly insulation: "THHN" | "XHHW-2"; readonly count: number }[];
  readonly currentCarrying: number;
  /** Occupied area beyond the conductors at this section. Give zero for no splices or taps. */
  readonly additionalSpliceArea: Measure;
  /** Optional tighter conductor fill target in percent, at most 20. */
  readonly targetPct?: number;
}

/** What is in one outlet, device or junction box, for `electrical.boxFill`. Give 0 or an empty list for a part that isn't there. */
export interface BoxFillSpec {
  readonly box?: string;
  /** The volume of this one space, as marked on the box or listed for a standard one. */
  readonly boxVolume?: Measure;
  readonly volumeSource?: string;
  /** Insulated conductors that enter, end in or pass through. `longLoop` marks an uncut loop at least twice the free length 300.14 asks for. */
  readonly conductors?: readonly { readonly size: string; readonly count: number; readonly longLoop?: boolean }[];
  /** One for each yoke or strap, with the largest conductor connected to it. */
  readonly devices?: readonly { readonly label: string; readonly largestConductor?: string; readonly gangs: number }[];
  readonly internalClamps?: number;
  readonly luminaireStuds?: number;
  readonly luminaireHickeys?: number;
  readonly equipmentGrounds?: readonly { readonly size: string; readonly count: number }[];
  readonly terminalBlocks?: readonly { readonly label: string; readonly largestConductor?: string }[];
  /** Left out, the project's recorded electrical code decides. */
  readonly necEdition?: "2020" | "2023";
}

/** Inputs for `electrical.transformerSizing` (NEC Article 450 Table 450.3(B), Table 310.16, Table 250.66 & Table 250.102(C)(1)). */
export interface TransformerSizingSpec {
  /** Transformer nameplate kVA rating (positive, up to 10,000 kVA). */
  readonly kva: number;
  /** Phase count: 1 or 3 (default 3). */
  readonly phases?: 1 | 3;
  /** Primary line-to-line voltage in volts (<= 1000 V nominal per Table 450.3(B)). */
  readonly primaryVoltageV: number;
  /** Secondary line-to-line voltage in volts (<= 1000 V nominal per Table 450.3(B)). */
  readonly secondaryVoltageV: number;
  /** Protection method: "primary_only" or "primary_and_secondary" (default "primary_and_secondary"). */
  readonly protectionMethod?: "primary_only" | "primary_and_secondary";
  /** Conductor material for primary, secondary, GEC and SBJ (default "copper"). */
  readonly conductorMaterial?: "copper" | "aluminum";
  /** Table 310.16 temperature column in °C (default 75 per NEC 110.14(C)). */
  readonly insulationTempC?: 60 | 75 | 90;
  /** Continuous-load sizing multiplier for primary conductors (default 1.25; pass 1.0 for explicitly non-continuous). */
  readonly primaryContinuousFactor?: number;
  /** Number of parallel primary phase conductor sets (default 1; >= 1/0 AWG per NEC 310.10(G) when > 1). */
  readonly primaryConductorSets?: number;
  /** Number of parallel secondary phase conductor sets (default 1; >= 1/0 AWG per NEC 310.10(G) when > 1). */
  readonly secondaryConductorSets?: number;
  /** Optional nameplate %Z impedance for upper-bound infinite-bus bolted secondary fault current estimate. */
  readonly impedancePct?: number;
  /** NEC edition ("2020" or "2023"). Left out, the project's recorded electrical code decides. */
  readonly necEdition?: "2020" | "2023";
}

/** Inputs for `electrical.transformerSizingBlock` (live calculation block for `documents.placeCalcBlock`). */
export interface TransformerSizingBlockSpec extends TransformerSizingSpec {
  /** Optional transformer mark printed in the calculation block title (e.g. "T-1"). */
  readonly mark?: string;
}

/** Template id and flat scalar options returned by `electrical.transformerSizingBlock` for `documents.placeCalcBlock`. */
export interface TransformerSizingBlock {
  readonly template: "electrical.transformer_sizing";
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const RADIANCE_FILE_OPTIONS = knownOptionKeys<RadianceExportFileSpec>({
  skyModel: true, sunAzimuthDeg: true, sunElevationDeg: true, includeLuminaires: true,
  gridSpacing: true, workplaneHeight: true, fileName: true, label: true,
});
const WIREWAY_OPTIONS = knownOptionKeys<WirewayFillSpec>({
  necEdition: true, enclosure: true, clearHeight: true, clearDepth: true, conductors: true, currentCarrying: true, additionalSpliceArea: true, targetPct: true,
});
const WIREWAY_WIRE_KEYS = knownOptionKeys<WirewayFillSpec["conductors"][number]>({ size: true, count: true, insulation: true });

const BOX_FILL_OPTIONS = knownOptionKeys<BoxFillSpec>({
  box: true, boxVolume: true, volumeSource: true, conductors: true, devices: true,
  internalClamps: true, luminaireStuds: true, luminaireHickeys: true, equipmentGrounds: true,
  terminalBlocks: true, necEdition: true,
});

const BOX_WIRE_KEYS = knownOptionKeys<NonNullable<BoxFillSpec["conductors"]>[number]>({ size: true, count: true, longLoop: true });
const BOX_DEVICE_KEYS = knownOptionKeys<NonNullable<BoxFillSpec["devices"]>[number]>({ label: true, largestConductor: true, gangs: true });
const BOX_GROUND_KEYS = knownOptionKeys<NonNullable<BoxFillSpec["equipmentGrounds"]>[number]>({ size: true, count: true });
const BOX_BLOCK_KEYS = knownOptionKeys<NonNullable<BoxFillSpec["terminalBlocks"]>[number]>({ label: true, largestConductor: true });

const TRANSFORMER_SIZING_OPTIONS = knownOptionKeys<TransformerSizingSpec>({
  kva: true,
  phases: true,
  primaryVoltageV: true,
  secondaryVoltageV: true,
  protectionMethod: true,
  conductorMaterial: true,
  insulationTempC: true,
  primaryContinuousFactor: true,
  primaryConductorSets: true,
  secondaryConductorSets: true,
  impedancePct: true,
  necEdition: true,
});

const TRANSFORMER_SIZING_BLOCK_OPTIONS = knownOptionKeys<TransformerSizingBlockSpec>({
  kva: true,
  phases: true,
  primaryVoltageV: true,
  secondaryVoltageV: true,
  protectionMethod: true,
  conductorMaterial: true,
  insulationTempC: true,
  primaryContinuousFactor: true,
  primaryConductorSets: true,
  secondaryConductorSets: true,
  impedancePct: true,
  necEdition: true,
  mark: true,
});

/** One declared simultaneous-load scenario on a panel's circuits (#2323). The assumptions are yours. */
export interface LoadScenarioSpec {
  readonly name: string;
  /** Circuits running together, by id or by name as the panel schedule prints it ("LP-1-1"). */
  readonly circuits: readonly string[];
  /** The declared share of their connected load that runs at once, 0 to 1. */
  readonly coincidence: number;
  /** A declared extra starting load added on top, in VA (a number) or as a power measure. Absent: none declared. */
  readonly inrushVa?: number | Measure;
  /** Where the assumptions come from: a reviewed schedule, an engineer's note. */
  readonly basis: string;
}

/** One scenario's totals: null totals and the reasons when it is unresolved. */
export interface LoadScenarioPhaseTotalResult {
  readonly phase: "A" | "B" | "C";
  readonly connectedVa: number;
  readonly simultaneousVa: number;
  /** Equivalent amps from the VA allocated to this phase, excluding unassigned starting load. Not a conductor current or rating. */
  readonly simultaneousA: number;
}

export interface LoadScenarioRowResult {
  readonly name: string;
  readonly basis: string;
  readonly circuits: readonly { readonly linkId: string; readonly name: string; readonly connectedVa: number }[];
  readonly knownConnectedVa: number;
  readonly connectedVa: number | null;
  readonly coincidence: number;
  readonly inrushVa: number | null;
  readonly simultaneousVa: number | null;
  /** Equivalent line current at the panel's voltage: not a phase current or a rating. */
  readonly simultaneousA: number | null;
  /** Per-phase totals from each named circuit's panel phase assignments at coincidence (excludes unassigned inrushVa); null when unresolved. */
  readonly perPhase: readonly LoadScenarioPhaseTotalResult[] | null;
  readonly unresolved: readonly string[];
}

export interface LoadScenariosResult {
  readonly purpose: "declared_assumptions";
  readonly panel: string;
  readonly panelId: string;
  readonly system: string;
  readonly rows: readonly LoadScenarioRowResult[];
  readonly largest: string | null;
  readonly largestCandidates: readonly string[];
  readonly notes: readonly string[];
  readonly reviewedModel: { readonly id: string; readonly revision: number };
}

export interface PlaceLoadScenariosOptions {
  readonly id?: string;
  readonly title?: string;
  readonly textSize?: Measure;
}

export interface RecordLoadScenarioDraftOptions {
  /** Who is drafting this declared scenario assumption. */
  readonly decidedBy: string;
  /** Optional explicit determination id; generated deterministically via `ctx.id("det")` when omitted. */
  readonly determinationId?: string;
  /** Optional anonymized rationale safe to share across teams/exports. */
  readonly publicNote?: string;
  /** Optional org/team-scoped internal note (excluded from public exports/snapshots). */
  readonly privateNote?: string;
  /** Confidence level of the declared assumption (default `"low"`). */
  readonly confidence?: "high" | "medium" | "low";
}

const SCENARIO_KEYS = knownOptionKeys<LoadScenarioSpec>({ name: true, circuits: true, coincidence: true, inrushVa: true, basis: true });
const PLACE_SCENARIO_KEYS = knownOptionKeys<PlaceLoadScenariosOptions>({ id: true, title: true, textSize: true });
const RECORD_SCENARIO_DRAFT_KEYS = knownOptionKeys<RecordLoadScenarioDraftOptions>({ decidedBy: true, determinationId: true, publicNote: true, privateNote: true, confidence: true });
const BLOCK_TEXT_MAX = 400;

function scenarioInput(spec: readonly LoadScenarioSpec[]): readonly Record<string, unknown>[] {
  if (!isReadonlyArray(spec)) throw new ScriptRunError("Give the scenarios as a list: [{ name, circuits, coincidence, basis }].");
  return spec.map((s, i) => {
    if (typeof s !== "object" || s === null) throw new ScriptRunError(`Scenario ${i + 1} is not an object: give { name, circuits, coincidence, basis }.`);
    assertKnownOptions(s, SCENARIO_KEYS, `electrical.loadScenarios scenario ${i + 1}`);
    const inrush = s.inrushVa;
    const inrushVa = inrush === undefined ? undefined : typeof inrush === "number" ? inrush : measureIn(inrush, "VA");
    return { name: s.name, circuits: s.circuits, coincidence: s.coincidence, ...(inrushVa !== undefined ? { inrush_va: inrushVa } : {}), basis: s.basis };
  });
}

/** Chapter 9 fill is separate from the current-carrying screen. Neither verifies final ampacity. */
/** One currency. Per-metre material rates include no waste. Labor is on installed length. */
export interface RacewayCostSpec {
  readonly currency: string;
  readonly rateSource: string;
  readonly wastePct: number;
  readonly ambientC: number;
  readonly terminalC: 60 | 75;
  readonly maxDropPct: number;
  readonly circuits: readonly { readonly id: string; readonly loadA: number; readonly breakerA: number; readonly volts: number; readonly powerFactor: number }[];
  readonly wire: readonly { readonly size: string; readonly materialMinorPerM?: number; readonly laborMinorPerM?: number }[];
  readonly emt: readonly { readonly metric: number; readonly materialMinorPerM?: number; readonly laborMinorPerM?: number }[];
  readonly alternatives: readonly {
    readonly id: string;
    /** Fixed fittings, support and hardware cost, then fixed installation and setup labor. */
    readonly hardwareMinor?: number;
    readonly laborMinor?: number;
    readonly groups: readonly {
      /** Conduit lengths from model QTO. Supply any additional length such as fitting arcs separately. */
      readonly segmentIds: readonly string[];
      readonly extraLengthM?: number;
      /** NEC metric designator, e.g. 16 for half-inch EMT. */
      readonly metric: number;
      readonly circuits: readonly { readonly id: string; readonly size: string }[];
    }[];
  }[];
}

export interface RacewayCostComparison {
  readonly edition: string;
  readonly basis: string;
  readonly rateSource: string;
  readonly currency: string;
  readonly winner: string | null;
  readonly alternatives: readonly {
    readonly id: string;
    readonly issues: readonly string[];
    readonly total: MoneyAmount | null;
    readonly hardwareMinor?: number;
    readonly laborMinor?: number;
    readonly groups: readonly {
      readonly metric: number;
      readonly lengthM: number | null;
      readonly currentCarrying: number;
      readonly fill: "within_limit" | "over_limit" | "unverified";
      readonly fillPct: number | null;
      readonly circuits: readonly {
        readonly id: string; readonly size: string; readonly adjustment: number;
        readonly allowableA: number | null; readonly dropPct: number | null;
      }[];
    }[];
    readonly lines: readonly {
      readonly item: string; readonly lengthM: number; readonly purchaseM: number;
      readonly material: MoneyAmount; readonly labor: MoneyAmount;
    }[];
  }[];
}

/** Additional phase-size wires on a single assigned conduit span. */
export interface ExtraConductor {
  readonly segmentId: string;
  readonly role: "traveler" | "switched_hot" | "spare";
  readonly count: number;
  /** Number carrying current simultaneously, in addition to the base circuit. */
  readonly currentCarrying: number;
}

export type ConduitAdjustment = {
  readonly cite: { readonly text: string };
  readonly assumptions: string;
  readonly review: string;
} & ({
  readonly status: "screen";
  readonly currentCarrying: number;
  readonly factor: number;
} | {
  readonly status: "neutral_review";
  readonly reason: string;
  readonly currentCarrying: null;
  readonly factor: null;
  readonly unresolvedNeutralLinkIds: readonly string[];
  readonly minimumCount: { readonly currentCarrying: number; readonly factor: number };
  readonly maximumCount: { readonly currentCarrying: number; readonly factor: number };
});

/** Common conditions for every assigned set. Use the lowest applicable terminal rating. */
export type ConduitThermal = { readonly ambientC: number; readonly terminalC: 60 | 75 };

export type ConduitAmpacity = ConduitThermal & {
  readonly scope: string;
  readonly currentCarrying: number;
  readonly links: readonly ({
    readonly linkId: string; readonly status: "unverified"; readonly reason: string;
  } | {
    readonly linkId: string; readonly status: "meets_trip" | "review_trip";
    readonly breakerA: number; readonly material: "copper" | "aluminum";
    readonly paths: readonly {
      readonly role: "phase" | "neutral"; readonly size: string; readonly insulation: string;
      readonly baseA: number; readonly ambientFactor: number; readonly adjustmentFactor: number;
      readonly correctedA: number; readonly terminalLimitA: number; readonly allowableA: number;
      readonly deficitA: number; readonly protected: boolean; readonly reason: string;
      readonly citations: readonly string[];
    }[];
  })[];
};

export type ConduitReview = {
  readonly segmentId: string;
  readonly linkIds: readonly string[];
  readonly edition: string | null;
} & ({
  readonly status: "unverified";
  readonly reason: string;
  /** Conditional evidence for short EMT only. Eligibility remains unverified. */
  readonly ordinaryScreen?: {
    readonly exceptionApplied: false;
    readonly comparison: "within_ordinary_limit" | "above_ordinary_limit";
    readonly conductors: number;
    readonly inventory: readonly {
      readonly role: string; readonly size: string; readonly insulation: string; readonly count: number;
    }[];
    readonly phaseOnlyLinkIds: readonly string[];
    readonly extraConductors: readonly (ExtraConductor & { readonly linkId: string })[];
    readonly areaIn2: number;
    readonly allowedIn2: number;
    readonly fillPercent: number;
    readonly usedPct: number;
    readonly adjustment: ConduitAdjustment;
  };
  readonly adjustment: { readonly status: "unverified"; readonly reason: string };
} | {
  readonly status: "within_limit" | "over_limit";
  /** Only when thermal conditions are supplied and the carrying count is resolved. */
  readonly ampacity?: ConduitAmpacity;
  readonly conduitType: "emt" | "fmc" | "pvc40" | "pvc80";
  /** Links using a complete feeder type set with explicit neutralCount: 0. */
  readonly phaseOnlyLinkIds: readonly string[];
  readonly conductors: number;
  readonly extraConductors: readonly (ExtraConductor & { readonly linkId: string })[];
  readonly areaIn2: number;
  readonly allowedIn2: number;
  readonly usedPct: number;
  readonly adjustment: ConduitAdjustment;
});

/** Project copper wire sizes in AWG by breaker rating in amps, and branch voltage drop target in percent. */
export interface BranchWireSettings {
  readonly copper: { readonly 15: string; readonly 20: string; readonly 30: string };
  readonly dropPct: number;
}

export interface BranchWireDecision {
  readonly decidedBy: string;
  /** ISO timestamp with time zone. */
  readonly decidedAt: string;
  readonly reasoning: string;
}

export interface BranchWireReview {
  readonly linkId: string;
  readonly name: string;
  readonly ratingA: number;
  readonly baseline: string;
  readonly actual: string;
  /** Estimated voltage drop in percent, or null when unavailable. */
  readonly dropPct: number | null;
  readonly issues: readonly string[];
}

export interface BranchWireResult {
  readonly edition: string;
  readonly minimum: string;
  readonly tableGround: string;
  readonly conductors: { readonly sets: number; readonly phaseSize: string; readonly material: "cu" | "al"; readonly neutralSize?: string; readonly groundSize: string };
}

const RACEWAY_BASE = {
  maker: true, catalog: true, source: true, conduitType: true, tradeInches: true,
  outsideDiameterMm: true, internalAreaMm2: true, kind: true,
} as const satisfies Record<keyof RacewayProductSpec, true>;
const SWEEP_OPTIONS = knownOptionKeys<Extract<RacewayProductSpec, { kind: "sweep" }>>({
  ...RACEWAY_BASE, angleDeg: true, radiusMm: true, inletStraightMm: true, outletStraightMm: true,
});
const BODY_OPTIONS = knownOptionKeys<Exclude<RacewayProductSpec, { kind: "sweep" }>>({
  ...RACEWAY_BASE, widthMm: true, lengthMm: true, depthMm: true, hubs: true, pullPointSource: true,
});

const RACEWAY_COST_OPTIONS = knownOptionKeys<RacewayCostSpec>({
  currency: true, rateSource: true, wastePct: true, ambientC: true, terminalC: true,
  maxDropPct: true, circuits: true, wire: true, emt: true, alternatives: true,
});
const COST_CIRCUIT_KEYS = knownOptionKeys<RacewayCostSpec["circuits"][number]>({
  id: true, loadA: true, breakerA: true, volts: true, powerFactor: true,
});
const COST_WIRE_KEYS = knownOptionKeys<RacewayCostSpec["wire"][number]>({ size: true, materialMinorPerM: true, laborMinorPerM: true });
const COST_EMT_KEYS = knownOptionKeys<RacewayCostSpec["emt"][number]>({ metric: true, materialMinorPerM: true, laborMinorPerM: true });
type CostAlternative = RacewayCostSpec["alternatives"][number];
type CostGroup = CostAlternative["groups"][number];
const COST_ALTERNATIVE_KEYS = knownOptionKeys<CostAlternative>({ id: true, hardwareMinor: true, laborMinor: true, groups: true });
const COST_GROUP_KEYS = knownOptionKeys<CostGroup>({ segmentIds: true, extraLengthM: true, metric: true, circuits: true });
const COST_PLACEMENT_KEYS = knownOptionKeys<CostGroup["circuits"][number]>({ id: true, size: true });

// Name the exact row with the typo. The pack's strict schema still checks values and shapes.
function checkCostRows<T extends object>(rows: readonly T[], keys: ReadonlySet<string>, path: string, nested?: (row: T, label: string) => void): void {
  if (!isReadonlyArray(rows)) return;
  for (const [i, row] of rows.entries()) {
    if (!row || typeof row !== "object") continue;
    const label = `${path}[${i}]`;
    assertKnownOptions(row, keys, label);
    nested?.(row, label);
  }
}

const THERMAL_KEYS = knownOptionKeys<ConduitThermal>({ ambientC: true, terminalC: true });
const EXTRA_CONDUCTOR_KEYS = knownOptionKeys<ExtraConductor>({ segmentId: true, role: true, count: true, currentCarrying: true });
const BRANCH_WIRE_SETTINGS_KEYS = knownOptionKeys<BranchWireSettings>({ copper: true, dropPct: true });
const BRANCH_COPPER_KEYS = knownOptionKeys<BranchWireSettings["copper"]>({ 15: true, 20: true, 30: true });
const BRANCH_WIRE_DECISION_KEYS = knownOptionKeys<BranchWireDecision>({ decidedBy: true, decidedAt: true, reasoning: true });
const INSTALLATION_KEYS = knownOptionKeys<RacewayInstallation>({ grade: true, pvcSchedule: true });
const BRANCH_WIRE_OPTIONS = knownOptionKeys<Parameters<typeof electrical.setBranchWire>[1]>({ linkId: true, phaseSize: true, necEdition: true });
const ARC_FLASH_OPTIONS = knownOptionKeys<ArcFlashIeee1584Spec>({
  equipment_label: true,
  v_oc_kv: true,
  i_bf_ka: true,
  electrode_config: true,
  equipment_class: true,
  gap_mm: true,
  working_distance_mm: true,
  enclosure_height_mm: true,
  enclosure_width_mm: true,
  enclosure_depth_mm: true,
  arc_duration_ms: true,
  reduced_arc_duration_ms: true,
  transformer_kva: true,
  max_incident_energy_cal_cm2: true,
});
const ARC_FLASH_BLOCK_OPTIONS = knownOptionKeys<ArcFlashIeee1584BlockSpec>({
  equipment_label: true,
  v_oc_kv: true,
  i_bf_ka: true,
  electrode_config: true,
  equipment_class: true,
  gap_mm: true,
  working_distance_mm: true,
  enclosure_height_mm: true,
  enclosure_width_mm: true,
  enclosure_depth_mm: true,
  arc_duration_ms: true,
  reduced_arc_duration_ms: true,
  transformer_kva: true,
  max_incident_energy_cal_cm2: true,
  mark: true,
  title: true,
});

function arcFlashInputPayload(spec: ArcFlashIeee1584Spec): Record<string, unknown> {
  return {
    ...(spec.equipment_label !== undefined ? { equipment_label: spec.equipment_label } : {}),
    v_oc_kv: spec.v_oc_kv,
    i_bf_ka: spec.i_bf_ka,
    electrode_config: spec.electrode_config,
    ...(spec.equipment_class !== undefined ? { equipment_class: spec.equipment_class } : {}),
    ...(spec.gap_mm !== undefined ? { gap_mm: spec.gap_mm } : {}),
    ...(spec.working_distance_mm !== undefined ? { working_distance_mm: spec.working_distance_mm } : {}),
    ...(spec.enclosure_height_mm !== undefined ? { enclosure_height_mm: spec.enclosure_height_mm } : {}),
    ...(spec.enclosure_width_mm !== undefined ? { enclosure_width_mm: spec.enclosure_width_mm } : {}),
    ...(spec.enclosure_depth_mm !== undefined ? { enclosure_depth_mm: spec.enclosure_depth_mm } : {}),
    arc_duration_ms: spec.arc_duration_ms,
    ...(spec.reduced_arc_duration_ms !== undefined ? { reduced_arc_duration_ms: spec.reduced_arc_duration_ms } : {}),
    ...(spec.transformer_kva !== undefined ? { transformer_kva: spec.transformer_kva } : {}),
    ...(spec.max_incident_energy_cal_cm2 !== undefined ? { max_incident_energy_cal_cm2: spec.max_incident_energy_cal_cm2 } : {}),
  };
}

export const electrical = {
  /** Compile one documented conduit body or sweep. Saving and placing it are separate edits. */
  racewayProduct(ctx: ScriptContext, spec: RacewayProductSpec): PartTypeDefinition {
    assertKnownOptions(spec, spec.kind === "sweep" ? SWEEP_OPTIONS : BODY_OPTIONS, "electrical.racewayProduct");
    return ctx.read<PartTypeDefinition>("electrical.raceway_product", spec);
  },
  /** Declare field conditions once for every feeder assigned to this segment. */
  setRacewayInstallation(ctx: ScriptContext, segmentId: string, spec: RacewayInstallation): void {
    assertKnownOptions(spec, INSTALLATION_KEYS, "electrical.setRacewayInstallation");
    const run = ctx.model.get(segmentId);
    if (run.kind !== "run_segment" || run.domain !== "conduit" || run.size.shape !== "conduit" ||
        run.size.conduitType === "ser" || run.size.conduitType === "seu") {
      throw new ScriptRunError(`Choose a conduit raceway segment instead of ${segmentId}.`);
    }
    const { grade, pvcSchedule } = spec;
    if (grade === undefined && pvcSchedule === undefined) throw new ScriptRunError("Give a grade or PVC schedule, or null to clear it.");
    if (grade != null && grade !== "above" && grade !== "below") throw new ScriptRunError('Use grade "above" or "below".');
    if (pvcSchedule != null) {
      if (run.size.conduitType !== "pvc") throw new ScriptRunError(`Only PVC conduit takes a PVC schedule. Check ${segmentId}.`);
      if (pvcSchedule !== "40" && pvcSchedule !== "80") throw new ScriptRunError('Use PVC schedule "40" or "80".');
    }
    editElementValues(ctx, [segmentId], {
      ...(grade !== undefined ? { "electrical.raceway_grade": grade } : {}),
      ...(pvcSchedule !== undefined ? { "electrical.pvc_schedule": pvcSchedule } : {}),
    });
  },

  /** Read the project's starting wire sizes before circuiting. */
  branchWireSettings(ctx: ScriptContext): BranchWireSettings {
    return ctx.read<BranchWireSettings>("electrical.branch_wire_settings");
  },

  /** Record the project defaults without rewriting manual conductor sets. */
  setBranchWireSettings(ctx: ScriptContext, settings: BranchWireSettings, decision: BranchWireDecision): void {
    assertKnownOptions(settings, BRANCH_WIRE_SETTINGS_KEYS, "electrical.setBranchWireSettings");
    if (settings.copper) assertKnownOptions(settings.copper, BRANCH_COPPER_KEYS, "electrical.setBranchWireSettings.copper");
    assertKnownOptions(decision, BRANCH_WIRE_DECISION_KEYS, "electrical.setBranchWireSettings.decision");
    const { command } = ctx.read<{ command: Command }>("electrical.branch_wire_settings", {
      plan: { id: ctx.id("branch-wire-settings"), settings, decision },
    });
    ctx.edit(command);
  },

  /** Check the working copy against project sizes and voltage drop before applying edits. */
  reviewBranchWires(ctx: ScriptContext): readonly BranchWireReview[] {
    return ctx.read<readonly BranchWireReview[]>("electrical.branch_wire_review");
  },

  /**
   * Puts a pull or junction box on a straight conduit already drawn. The run ends at one hub and carries on from
   * the opposite one, so its bends count from zero again past the box (360° between pull points). The other two
   * hubs are free to start runs from: conduit has no tee, and a run that splits, splits here. Refused where the
   * box doesn't fit the piece, covers a branch, or has no hub the conduit's size. Box fill, angle pulls and
   * support aren't checked.
   */
  placeConduitBox(ctx: ScriptContext, spec: PlaceConduitBoxSpec): PlacedConduitBox {
    return placeConduitBoxImpl(ctx, spec);
  },
  /** Override a single-set branch for voltage drop, keeping its breaker and material. */
  setBranchWire(ctx: ScriptContext, spec: { linkId: string; phaseSize: string; necEdition?: "2020" | "2023" }): BranchWireResult {
    assertKnownOptions(spec, BRANCH_WIRE_OPTIONS, "electrical.setBranchWire");
    // Only the branch checked by the pack may receive this conductor set.
    const { linkId, ...result } = ctx.read<BranchWireResult & { linkId: string }>("electrical.branch_wire", spec);
    ctx.edit({ type: "edit_service_link", linkId, electrical: { conductors: result.conductors } });
    return result;
  },

  /** Rank proposed two-wire groups using measured run lengths and declared rates. */
  compareRacewayCosts(ctx: ScriptContext, spec: RacewayCostSpec): RacewayCostComparison {
    assertKnownOptions(spec, RACEWAY_COST_OPTIONS, "electrical.compareRacewayCosts");
    checkCostRows(spec.circuits, COST_CIRCUIT_KEYS, "electrical.compareRacewayCosts.circuits");
    checkCostRows(spec.wire, COST_WIRE_KEYS, "electrical.compareRacewayCosts.wire");
    checkCostRows(spec.emt, COST_EMT_KEYS, "electrical.compareRacewayCosts.emt");
    checkCostRows(spec.alternatives, COST_ALTERNATIVE_KEYS, "electrical.compareRacewayCosts.alternatives", (alternative, path) => {
      checkCostRows(alternative.groups, COST_GROUP_KEYS, path + ".groups", (group, groupPath) => {
        checkCostRows(group.circuits, COST_PLACEMENT_KEYS, groupPath + ".circuits");
      });
    });
    return ctx.read<RacewayCostComparison>("electrical.raceway_cost", spec);
  },

  /** Replace all extra phase-size wires on this link. Pass [] to remove them. */
  setExtraConductors(ctx: ScriptContext, linkId: string, rows: readonly ExtraConductor[]): void {
    for (const row of rows) assertKnownOptions(row, EXTRA_CONDUCTOR_KEYS, "electrical.setExtraConductors");
    const { command } = ctx.read<{ command: Command }>("electrical.extra_conductors", { linkId, rows });
    ctx.edit(command);
  },

  /** Read the modeled span and its assigned circuit inventory together. */
  conduitReview(ctx: ScriptContext, segmentId: string, thermal?: ConduitThermal): ConduitReview {
    if (thermal !== undefined) assertKnownOptions(thermal, THERMAL_KEYS, "electrical.conduitReview");
    return ctx.read<ConduitReview>("electrical.conduit_fill", { segmentId, thermal });
  },

  /** Screen one metal wireway or sheet metal auxiliary gutter section from a declared inventory. */
  wirewayFill(ctx: ScriptContext, spec: WirewayFillSpec): RunResult {
    assertKnownOptions(spec, WIREWAY_OPTIONS, "electrical.wirewayFill");
    for (const row of spec.conductors ?? []) assertKnownOptions(row, WIREWAY_WIRE_KEYS, "electrical.wirewayFill.conductors");
    if (spec.clearHeight?.kind !== "length" || spec.clearDepth?.kind !== "length") throw new ScriptRunError("Give clearHeight and clearDepth as lengths inside the enclosure.");
    if (spec.additionalSpliceArea?.kind !== "area") throw new ScriptRunError('Give additionalSpliceArea as an area, such as units.of("area", 0, "in2") for no splices or taps.');
    return ctx.calc({
      calc: "nec.wireway_fill",
      ...(spec.necEdition !== undefined ? { necEdition: spec.necEdition } : {}),
      inputs: {
        enclosure: spec.enclosure, clear_height_in: measureIn(spec.clearHeight, "in"), clear_depth_in: measureIn(spec.clearDepth, "in"),
        conductors: spec.conductors, current_carrying: spec.currentCarrying,
        additional_splice_area_in2: measureIn(spec.additionalSpliceArea, "in2"), target_pct: spec.targetPct,
      },
    });
  },

  /** Runs `electrical.arc_flash_ieee1584` (IEEE Std 1584-2018 / NFPA 70E-2024) for arcing current, reduced-current variation, enclosure CF, incident energy, arc-flash boundary, and exposure-based minimum arc rating. Read only. */
  arcFlashIeee1584(ctx: ScriptContext, spec: ArcFlashIeee1584Spec): ArcFlashIeee1584Result {
    if (typeof spec !== "object" || spec === null) {
      throw new ScriptRunError("electrical.arcFlashIeee1584: pass an input object with v_oc_kv, i_bf_ka, electrode_config, and arc_duration_ms.");
    }
    assertKnownOptions(spec, ARC_FLASH_OPTIONS, "electrical.arcFlashIeee1584");
    const calculation = ctx.calc({
      calc: ARC_FLASH_IEEE1584_CALC_ID,
      inputs: arcFlashInputPayload(spec),
    });
    if (!calculation.ok) throw new ScriptRunError(calculation.reason);
    const detail = calculation.run.detail as ArcFlashIeee1584Detail;
    return {
      calc: ARC_FLASH_IEEE1584_CALC_ID,
      projectLimitStatus: detail.projectLimitStatus,
      exceeds40Cal: detail.exceeds40Cal,
      ratingDecision: detail.ratingDecision,
      minimumArcRatingCalCm2: detail.minimumArcRatingCalCm2,
      boundaryCase: detail.boundaryCase,
      governingCase: detail.governingCase,
      incidentEnergyCalCm2: detail.governing.incidentEnergyCalCm2,
      afbMm: detail.boundary.afbMm,
      detail,
      calculation,
    };
  },

  /** Validates IEEE 1584-2018 arc-flash inputs and builds flat options for a live `electrical.arc_flash_ieee1584` calculation block (`documents.placeCalcBlock`). */
  arcFlashIeee1584Block(spec: ArcFlashIeee1584BlockSpec): ArcFlashIeee1584BlockOptions {
    if (typeof spec !== "object" || spec === null) {
      throw new ScriptRunError("electrical.arcFlashIeee1584Block: pass an input object with v_oc_kv, i_bf_ka, electrode_config, and arc_duration_ms.");
    }
    assertKnownOptions(spec, ARC_FLASH_BLOCK_OPTIONS, "electrical.arcFlashIeee1584Block");
    const { mark, title, ...rest } = spec;
    const parsed = arcFlashIeee1584InputSchema.safeParse(arcFlashInputPayload(rest));
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new ScriptRunError(
        `electrical.arcFlashIeee1584Block: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "invalid inputs"}`,
      );
    }
    const cleanMark = typeof mark === "string" && mark.trim() ? mark.trim() : parsed.data.equipment_label;
    const blockTitle =
      typeof title === "string" && title.trim()
        ? title.trim()
        : `ARC-FLASH HAZARD ANALYSIS (IEEE 1584-2018)${cleanMark ? ` - ${cleanMark}` : ""}`;
    return {
      template: ARC_FLASH_IEEE1584_CALC_ID,
      title: blockTitle,
      options: arcFlashIeee1584SheetOptions(parsed.data, cleanMark),
    };
  },

  /** Checks one box's volume against what NEC 314.16(B) asks for its contents (`nec.box_fill`). Reads nothing from the model and edits nothing. */
  boxFill(ctx: ScriptContext, spec: BoxFillSpec): RunResult {
    assertKnownOptions(spec, BOX_FILL_OPTIONS, "electrical.boxFill");
    for (const row of spec.conductors ?? []) assertKnownOptions(row, BOX_WIRE_KEYS, "electrical.boxFill.conductors");
    for (const row of spec.devices ?? []) assertKnownOptions(row, BOX_DEVICE_KEYS, "electrical.boxFill.devices");
    for (const row of spec.equipmentGrounds ?? []) assertKnownOptions(row, BOX_GROUND_KEYS, "electrical.boxFill.equipmentGrounds");
    for (const row of spec.terminalBlocks ?? []) assertKnownOptions(row, BOX_BLOCK_KEYS, "electrical.boxFill.terminalBlocks");
    if (spec.boxVolume !== undefined && spec.boxVolume.kind !== "volume") throw new ScriptRunError(`electrical.boxFill: boxVolume must be a volume, such as units.of("volume", 21, "in3"), not a ${spec.boxVolume.kind}.`);
    const connected = <T extends { readonly largestConductor?: string }>({ largestConductor, ...rest }: T) => ({ ...rest, largest_conductor: largestConductor });
    return ctx.calc({
      calc: "nec.box_fill",
      ...(spec.necEdition ? { necEdition: spec.necEdition } : {}),
      inputs: {
        box: spec.box,
        box_volume_in3: spec.boxVolume === undefined ? undefined : measureIn(spec.boxVolume, "in3"),
        volume_source: spec.volumeSource,
        conductors: spec.conductors?.map(({ longLoop, ...c }) => ({ ...c, long_loop: longLoop })),
        devices: spec.devices?.map(connected),
        internal_clamps: spec.internalClamps,
        luminaire_studs: spec.luminaireStuds,
        luminaire_hickeys: spec.luminaireHickeys,
        equipment_grounds: spec.equipmentGrounds,
        terminal_blocks: spec.terminalBlocks?.map(connected),
      },
    });
  },
  schoolLightingMinimum2020,
  officeReceptacleMinimum2020,
  powerScenario,
  reviewEquipmentSupply,
  comparePowerVariants,
  loadBasis,
  utilityBoundary,
  transformerCandidates,
  /**
   * Sizes primary and secondary overcurrent protection (NEC Table 450.3(B), §240.6(A)),
   * primary and secondary conductors (Table 310.16, §240.4, §240.21(C), §310.10(G)),
   * Grounding Electrode Conductor (Table 250.66), System Bonding Jumper (Table 250.102(C)(1)
   * including the 12.5% rule), and optional infinite-bus bolted secondary fault current for a
   * transformer rated 1000 V nominal or less (`electrical.transformer_sizing`). Reads nothing
   * from the model and edits nothing.
   */
  transformerSizing(ctx: ScriptContext, spec: TransformerSizingSpec): RunResult {
    assertKnownOptions(spec, TRANSFORMER_SIZING_OPTIONS, "electrical.transformerSizing");
    return ctx.calc({
      calc: TRANSFORMER_SIZING_CALC_ID,
      ...(spec.necEdition !== undefined ? { necEdition: spec.necEdition } : {}),
      inputs: {
        kva: spec.kva,
        ...(spec.phases !== undefined ? { phases: spec.phases } : {}),
        primary_voltage_v: spec.primaryVoltageV,
        secondary_voltage_v: spec.secondaryVoltageV,
        ...(spec.protectionMethod !== undefined ? { protection_method: spec.protectionMethod } : {}),
        ...(spec.conductorMaterial !== undefined ? { conductor_material: spec.conductorMaterial } : {}),
        ...(spec.insulationTempC !== undefined ? { insulation_temp_c: spec.insulationTempC } : {}),
        ...(spec.primaryContinuousFactor !== undefined ? { primary_continuous_factor: spec.primaryContinuousFactor } : {}),
        ...(spec.primaryConductorSets !== undefined ? { primary_conductor_sets: spec.primaryConductorSets } : {}),
        ...(spec.secondaryConductorSets !== undefined ? { secondary_conductor_sets: spec.secondaryConductorSets } : {}),
        ...(spec.impedancePct !== undefined ? { impedance_pct: spec.impedancePct } : {}),
      },
    });
  },
  /**
   * Builds a live `electrical.transformer_sizing` calculation block descriptor (`{ template, options }`)
   * for `documents.placeCalcBlock`. Validates options upfront and refuses unknown or out-of-scope inputs.
   */
  transformerSizingBlock(spec: TransformerSizingBlockSpec): TransformerSizingBlock {
    const helper = "electrical.transformerSizingBlock";
    if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
      throw new ScriptRunError(`${helper}({ kva, primaryVoltageV, secondaryVoltageV, ... }) takes a transformer sizing spec object.`);
    }
    assertKnownOptions(spec, TRANSFORMER_SIZING_BLOCK_OPTIONS, helper);
    const options = transformerSizingBlockOptions({
      kva: spec.kva,
      ...(spec.phases !== undefined ? { phases: spec.phases } : {}),
      primary_voltage_v: spec.primaryVoltageV,
      secondary_voltage_v: spec.secondaryVoltageV,
      ...(spec.protectionMethod !== undefined ? { protection_method: spec.protectionMethod } : {}),
      ...(spec.conductorMaterial !== undefined ? { conductor_material: spec.conductorMaterial } : {}),
      ...(spec.insulationTempC !== undefined ? { insulation_temp_c: spec.insulationTempC } : {}),
      ...(spec.primaryContinuousFactor !== undefined ? { primary_continuous_factor: spec.primaryContinuousFactor } : {}),
      ...(spec.primaryConductorSets !== undefined ? { primary_conductor_sets: spec.primaryConductorSets } : {}),
      ...(spec.secondaryConductorSets !== undefined ? { secondary_conductor_sets: spec.secondaryConductorSets } : {}),
      ...(spec.impedancePct !== undefined ? { impedance_pct: spec.impedancePct } : {}),
      ...(spec.necEdition !== undefined ? { nec_edition: spec.necEdition } : {}),
      ...(spec.mark !== undefined ? { mark: spec.mark } : {}),
    });
    const checked = transformerSizingInputsFromOptions(options);
    if ("refused" in checked) throw new ScriptRunError(`${helper}: ${checked.refused}`);
    const parsed = transformerSizingInputSchema.safeParse(checked.inputs);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new ScriptRunError(`${helper}: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "invalid inputs"}`);
    }
    return { template: TRANSFORMER_SIZING_SHEET_ID, options };
  },
  lpdCompliance,
  lpdComplianceBlock,
  annualDaylightStudy,
  generatorSizing,
  generatorSizingBlock,
  harmonicDistortionCheck,
  harmonicDistortionBlock,
  ...solarPv,
  ...groundGrid,
  powerFactorCapacitor,
  powerFactorCapacitorBlock,
  /** Review the selected saved fixture distributions and aiming, without exporting any IES text. */
  luminaireSourceEvidence<T = unknown>(ctx: ScriptContext, spec: LuminaireSourceEvidenceSpec): T | { readonly refused: string } {
    const slice = sliceOf(ctx);
    const kinds = new Set(slice?.reads.kinds ?? []);
    if (slice?.complete !== true && !(kinds.has("part_type") && kinds.has("service_catalog"))) {
      return { refused: "Include part_type and service_catalog reads before reviewing luminaire source evidence." };
    }
    return onWorkingWithTouched(ctx, "electrical.luminaireSourceEvidence", (model, touched) => {
      if (touched.length > 0) return { refused: "Review luminaire sources before editing, or apply and read the saved revision in another run." };
      if (spec.expectedModelId !== undefined && spec.expectedModelId !== model.modelId) return { refused: "This is not the selected model copy." };
      if (spec.expectedRevision !== undefined && spec.expectedRevision !== model.revision) return { refused: "The model revision changed. Read the selected fixtures again." };
      return ctx.read<T>("electrical.luminaire_source_evidence", spec);
    });
  },


  /**
   * Keeps a demand profile with the project (a `demand_profile` catalog record
   * named by the profile's id). A schedule stores the id as its rules, a panel
   * can name it as its own, and `ctx.read("electrical.loads", { profile: id })`
   * calculates under it. Saving the same id again changes every schedule that names it.
   */
  saveDemandProfile(ctx: ScriptContext, spec: DemandProfileSaveSpec): string {
    const id = typeof spec.profile?.id === "string" ? spec.profile.id.trim() : "";
    if (!id) throw new ScriptRunError("electrical.saveDemandProfile: the profile needs an id. Schedules and panels use it to pick the profile.");
    ctx.edit({ type: "save_catalog_entry", entry: { type: "demand_profile", name: id, description: spec.description ?? "", edition: spec.edition, profile: spec.profile, ...(spec.facts ? { facts: spec.facts } : {}) } });
    return id;
  },
  /**
   * Saves a copy of a firm library's demand profile (`DemandProfileItem`) in
   * this project, naming the library item and revision it came from. The
   * model keeps its copy when the library moves on; apply the newer item to
   * take the change.
   */
  applyLibraryDemandProfile(ctx: ScriptContext, item: DemandProfileItem, spec: { readonly edition?: string; readonly description?: string } = {}): string {
    if (item.trade.trim().toLowerCase() !== "electrical") throw new ScriptRunError(`electrical.applyLibraryDemandProfile: ${item.name} is a ${item.trade} demand profile, not an electrical one.`);
    const edition = spec.edition ?? item.edition;
    if (!edition) throw new ScriptRunError(`electrical.applyLibraryDemandProfile: ${item.name} names no code edition. Give { edition: "2023" }.`);
    ctx.edit({
      type: "save_catalog_entry",
      entry: {
        type: "demand_profile",
        name: item.key,
        description: (spec.description ?? item.description ?? item.name).slice(0, 200),
        edition,
        profile: item.profile,
        ...(item.facts ? { facts: item.facts } : {}),
        library: { id: item.id, revision: item.revision, ...(item.contentHash ? { contentHash: item.contentHash } : {}) },
      },
    });
    return item.key;
  },
  /** Declares a standby supply on one placed unit. Auto restores classification from the equipment type. */
  setStandbyRole(ctx: ScriptContext, equipment: string | PlacedPart, role: "auto" | "none" | "ups" | "inverter"): void {
    const id = typeof equipment === "string" ? equipment : equipment.id;
    if (!["auto", "none", "ups", "inverter"].includes(role)) throw new ScriptRunError("Choose auto, none, ups or inverter for the standby role.");
    onWorking(ctx, "electrical.setStandbyRole", model => {
      const part = model.elements[id];
      const type = part?.kind === "part" ? model.elements[part.typeId] : null;
      if (type?.kind !== "part_type" || type.definition.category !== "electrical_equipment") {
        throw new ScriptRunError("Read the placed electrical equipment and its part type, then give the equipment ID.");
      }
    });
    editElementValues(ctx, [id], { "electrical.standby_role": role === "auto" ? null : role });
  },
  /**
   * Makes a panel, switchboard or transformer name its own demand profile,
   * with the reason, and optionally the facts the profile reads about it.
   * Its schedule, tags and the electrical reads then use that profile for
   * that node; nodes upstream keep their own rules.
   */
  setDemandProfile(ctx: ScriptContext, node: string | PlacedPart, spec: NodeDemandProfileSpec): void {
    const id = typeof node === "string" ? node : node.id;
    if (spec.profile !== null && !(spec.reason ?? "").trim()) throw new ScriptRunError("electrical.setDemandProfile: give the reason. A node's profile is not used without one, and the reason prints under its schedule.");
    const values: Record<string, ParamValue | null> = { "electrical.demand_profile": spec.profile, "electrical.demand_profile_reason": spec.profile === null ? null : (spec.reason ?? "").trim() };
    if (spec.facts !== undefined) {
      const pairs = Object.entries(spec.facts ?? {});
      for (const [name, value] of pairs) if (!DEMAND_FACT_NAME.test(name) || !Number.isFinite(value)) throw new ScriptRunError(`electrical.setDemandProfile: fact ${name} must be a name of letters, digits and underscores starting with a letter (floor_area), with a number.`);
      values["electrical.demand_facts"] = pairs.length > 0 ? pairs.map(([name, value]) => `${name}=${value}`).join("; ") : null;
    }
    ctx.edit({ type: "set_element_values", elementIds: [id], values });
  },
  /**
   * Totals declared simultaneous-load scenarios on one panel's circuits
   * (#2323): for each, the connected VA of the circuits named, times the
   * declared coincidence, plus any declared starting load, and the equivalent
   * line current at the panel's voltage; then which is largest. A circuit that
   * is missing, listed twice, ambiguous by name or serving something with no
   * load to count leaves its scenario unresolved (null totals, with the
   * reasons). Read only. Needs every part, part_type, service_link,
   * service_catalog, organization and load_point record in the script's reads. Totals of declared
   * assumptions, not a code demand calculation: no rating is chosen and no
   * on-site source is subtracted.
   */
  loadScenarios(ctx: ScriptContext, panel: string | PlacedPart, scenarios: readonly LoadScenarioSpec[]): LoadScenariosResult {
    const key = typeof panel === "string" ? panel : panel?.id;
    if (typeof key !== "string" || key.trim().length === 0) throw new ScriptRunError("Name the panel: its mark (\"LP-1\") or id, or the placed part.");
    const answer = ctx.read<{ readonly scenarios?: LoadScenariosResult }>("electrical.loads", { panel: key, scenarios: scenarioInput(scenarios) });
    if (!answer.scenarios) throw new ScriptRunError("electrical.loads gave no scenario totals: the Electrical add-on on this model is older than this kit.");
    return answer.scenarios;
  },
  /**
   * Places the same scenarios on a sheet as a live calculation block
   * (`electrical.load_scenarios`): the panel is the block's subject and the
   * scenarios are stored on the block. Each time the sheet draws, the totals
   * are worked out on the model as it stands, so a circuit edit reprints them
   * and an undo prints them as before. Checks the scenarios first with
   * `electrical.loadScenarios`; returns the block's id.
   */
  placeLoadScenarios(
    ctx: ScriptContext,
    sheet: string,
    panel: string | PlacedPart,
    scenarios: readonly LoadScenarioSpec[],
    at: { readonly x: Measure; readonly y: Measure },
    opts: PlaceLoadScenariosOptions = {},
  ): string {
    assertKnownOptions(opts, PLACE_SCENARIO_KEYS, "electrical.placeLoadScenarios");
    const checked = electrical.loadScenarios(ctx, panel, scenarios);
    const options: Record<string, string | number> = {};
    for (const [i, s] of scenarioInput(scenarios).entries()) {
      const n = i + 1;
      const circuits = (s.circuits as readonly string[]).map((c) => c.trim());
      if (circuits.some((c) => c.includes(";"))) throw new ScriptRunError(`Scenario ${n}: a circuit with ";" in its id or name can't be stored on a sheet block. Use its id.`);
      const text = { name: String(s.name).trim(), circuits: circuits.join("; "), basis: String(s.basis).trim() };
      for (const [field, value] of Object.entries(text)) {
        if (value.length > BLOCK_TEXT_MAX) throw new ScriptRunError(`Scenario ${n}'s ${field} is ${value.length} characters; a sheet block stores at most ${BLOCK_TEXT_MAX}.${field === "circuits" ? " Use circuit ids, or fewer circuits." : " Shorten it."}`);
      }
      options[`s${n}_name`] = text.name;
      options[`s${n}_circuits`] = text.circuits;
      options[`s${n}_coincidence`] = s.coincidence as number;
      if (s.inrush_va !== undefined) options[`s${n}_inrush_va`] = s.inrush_va as number;
      options[`s${n}_basis`] = text.basis;
    }
    return documents.placeCalcBlock(ctx, sheet, "electrical.load_scenarios", at, {
      subjectId: checked.panelId,
      title: opts.title ?? `${checked.panel} DECLARED LOAD SCENARIOS (LIVE)`,
      caption: "Declared panel load scenarios",
      options,
      ...(opts.id !== undefined ? { id: opts.id } : {}),
      ...(opts.textSize !== undefined ? { textSize: opts.textSize } : {}),
    });
  },
  /**
   * Saves one resolved declared simultaneous-load scenario on a panel as a
   * `status: "draft"` decision record (`ctx.decisions.record`, key
   * `"electrical.load_scenario"`) anchored to the panel, with its circuits,
   * coincidence, optional starting load, per-phase circuit totals and basis
   * recorded as inputs so the assumption travels with the model. Refuses
   * unresolved scenarios and partial reads (checked through
   * `electrical.loadScenarios`). Returns the determination id.
   */
  recordLoadScenarioDraft(
    ctx: ScriptContext,
    panel: string | PlacedPart,
    scenario: LoadScenarioSpec,
    opts: RecordLoadScenarioDraftOptions,
  ): string {
    if (typeof opts !== "object" || opts === null) {
      throw new ScriptRunError("electrical.recordLoadScenarioDraft: pass { decidedBy } naming who drafted this scenario.");
    }
    assertKnownOptions(opts, RECORD_SCENARIO_DRAFT_KEYS, "electrical.recordLoadScenarioDraft");
    const decidedBy = typeof opts.decidedBy === "string" ? opts.decidedBy.trim() : "";
    if (!decidedBy) {
      throw new ScriptRunError("electrical.recordLoadScenarioDraft: give a non-empty decidedBy naming who drafted this scenario.");
    }
    if (opts.confidence !== undefined && opts.confidence !== "high" && opts.confidence !== "medium" && opts.confidence !== "low") {
      throw new ScriptRunError(`electrical.recordLoadScenarioDraft: confidence must be "high", "medium", or "low".`);
    }
    if (opts.determinationId !== undefined && (typeof opts.determinationId !== "string" || !opts.determinationId.trim())) {
      throw new ScriptRunError("electrical.recordLoadScenarioDraft: determinationId must be a non-empty string when given.");
    }
    const checked = electrical.loadScenarios(ctx, panel, [scenario]);
    const row = checked.rows[0];
    if (!row || row.simultaneousVa === null || row.connectedVa === null || row.simultaneousA === null || row.perPhase === null) {
      const reasons = row?.unresolved.join(" ") || "Scenario did not resolve.";
      throw new ScriptRunError(`Cannot record a draft decision for unresolved scenario "${row?.name ?? scenario.name}": ${reasons}`);
    }
    // A scenario allows 500 characters, a graph input only 400. Split at a
    // code point boundary. The reasoning always keeps the original text.
    const basis = row.basis.length <= 400 ? row.basis : Array.from(row.basis).slice(0, 200).join("");
    const inputs: InputRef[] = [
      { key: "scenario.name", value: row.name },
      { key: "scenario.basis", value: basis },
      ...(basis.length < row.basis.length ? [{ key: "scenario.basis_continued", value: row.basis.slice(basis.length) }] : []),
      { key: "scenario.coincidence", value: row.coincidence },
      ...(row.inrushVa !== null ? [{ key: "scenario.inrush_va", value: row.inrushVa, unit: "VA" }] : []),
      { key: "scenario.connected_va", value: row.connectedVa, unit: "VA" },
      { key: "scenario.equivalent_line_a", value: row.simultaneousA, unit: "A" },
      ...row.perPhase.flatMap((p): InputRef[] => [
        { key: `scenario.phase_${p.phase.toLowerCase()}_va`, value: p.simultaneousVa, unit: "VA" },
        { key: `scenario.phase_${p.phase.toLowerCase()}_a`, value: p.simultaneousA, unit: "A" },
      ]),
      ...row.circuits.map((c): InputRef => ({
        key: "service_link.connected_va",
        elementId: c.linkId,
        value: c.connectedVa,
        unit: "VA",
      })),
    ];
    // Keep one reference per circuit. The graph limits a single decision
    // to 50 inputs, independently of the scenario read limit.
    if (inputs.length > 50) {
      throw new ScriptRunError(`This draft needs ${inputs.length} inputs. A decision accepts at most 50. Read the scenario without recording it or choose fewer circuits.`);
    }
    const title = `${checked.panel} load scenario (draft): ${row.name}`;
    const names = row.circuits.map((c) => c.name).join(", ");
    const circuitText = names.length <= 500 ? names : `${row.circuits.length} listed in the inputs`;
    const phaseText = row.perPhase.map((p) => `${p.phase} ${p.simultaneousVa} VA (${p.simultaneousA} A)`).join(", ");
    const startingText = row.inrushVa !== null ? ` + ${row.inrushVa} VA unassigned starting load` : "";
    const reasoning =
      `Draft declared load scenario "${row.name}" on ${checked.panel} (${checked.system}): ` +
      `circuits ${circuitText} (${row.connectedVa} VA connected) x ${row.coincidence} coincidence${startingText} = ` +
      `${row.simultaneousVa} VA (${row.simultaneousA} A equivalent line current). ` +
      `Per-phase circuit totals (excluding unassigned starting load): ${phaseText}. ` +
      `Basis: ${row.basis}. ` +
      `Declared assumptions only, not a code demand calculation; no rating is chosen and no on-site source is subtracted.`;
    return ctx.decisions.record({
      ...(opts.determinationId !== undefined ? { determinationId: opts.determinationId.trim() } : {}),
      subject: { kind: "element", id: checked.panelId },
      key: "electrical.load_scenario",
      value: row.simultaneousVa,
      unit: "VA",
      title: title.length <= 160 ? title : row.name,
      inputs,
      reasoning,
      publicNote: opts.publicNote ?? `Draft declared load scenario "${row.name}" on ${checked.panel}: ${row.simultaneousVa} VA (${row.simultaneousA} A eq. line). Declared assumptions only, not a code demand calculation.`,
      ...(opts.privateNote !== undefined ? { privateNote: opts.privateNote } : {}),
      decidedBy,
      confidence: opts.confidence ?? "low",
      status: "draft",
    });
  },
  /** Apparent power on the first device connector, as shown in Properties and schedules. */
  deviceLoadVa(ctx: ScriptContext, partId: string): Measure | null {
    return ctx.read<Measure | null>("electrical.device_load", { partId });
  },

  /**
   * Attaches a built-in IES profile id or custom IES LM-63 text (optionally saved as a
   * deduplicated model `photometric_profile` catalog entry) and emergency/LLF metadata to
   * one or more placed luminaire parts or all instances of a luminaire `part_type`.
   */
  setLuminaireIes(
    ctx: ScriptContext,
    target: string | PlacedPart | readonly (string | PlacedPart)[],
    spec: LuminaireIesSpec,
  ): void {
    const elementIds = onWorking(ctx, "electrical.setLuminaireIes", (m) => resolveLuminaireIds(m, target));
    const values: Record<string, ParamValue> = {};

    if (spec.iesText && spec.saveAsProfile) {
      ctx.edit({
        type: "save_catalog_entry",
        entry: {
          type: "photometric_profile",
          name: spec.saveAsProfile,
          iesText: spec.iesText,
        },
      });
      values["electrical.photometric_profile"] = spec.saveAsProfile;
    } else {
      if (spec.profile !== undefined) values["electrical.photometric_profile"] = spec.profile;
      if (spec.iesText !== undefined) values["electrical.ies_file"] = spec.iesText;
    }

    if (spec.emergencyMode !== undefined) values["electrical.emergency_mode"] = spec.emergencyMode;
    if (spec.emergencyLumens !== undefined) values["electrical.emergency_lumens"] = spec.emergencyLumens;
    if (spec.emergencyBallastFactor !== undefined) values["electrical.emergency_ballast_factor"] = spec.emergencyBallastFactor;
    if (spec.emergencyRuntimeMin !== undefined) values["electrical.emergency_runtime_min"] = spec.emergencyRuntimeMin;
    if (spec.emergencyEndFactor !== undefined) values["electrical.emergency_end_factor"] = spec.emergencyEndFactor;
    if (spec.egressFixture !== undefined) values["electrical.egress_fixture"] = spec.egressFixture;
    if (spec.emergencyRole !== undefined) values["electrical.emergency_role"] = spec.emergencyRole;
    if (spec.lld !== undefined) values["electrical.lld"] = spec.lld;
    if (spec.ldd !== undefined) values["electrical.ldd"] = spec.ldd;
    if (spec.llf !== undefined) values["electrical.llf"] = spec.llf;
    if (spec.tiltDeg !== undefined) values["electrical.tilt_deg"] = spec.tiltDeg;

    if (Object.keys(values).length === 0) return;
    if (elementIds.length === 0) return;

    editElementValues(ctx, elementIds, values);

    // Keep control-wiring `emergency` / `emergency_mode` instance params in sync when declared on the part type
    if (spec.emergencyMode !== undefined) {
      const isEm = spec.emergencyMode !== "none";
      const updates = onWorking(ctx, "electrical.setLuminaireIes:syncControl", (m) => {
        const out: { id: string; values: Record<string, string | boolean> }[] = [];
        for (const id of elementIds) {
          const part = m.elements[id];
          if (part?.kind !== "part") continue;
          const pt = m.elements[part.typeId];
          if (pt?.kind !== "part_type") continue;
          const allowed = new Set(pt.definition.instanceParams.map((p) => p.name));
          const syncVals: Record<string, string | boolean> = {};
          if (allowed.has("emergency")) syncVals.emergency = isEm;
          if (allowed.has("emergency_mode")) {
            const cur = part.values.emergency_mode;
            syncVals.emergency_mode = isEm ? (cur === "switched" ? "switched" : "unswitched") : "none";
          }
          if (Object.keys(syncVals).length > 0) out.push({ id, values: syncVals });
        }
        return out;
      });
      for (const u of updates) {
        ctx.edit({ type: "set_parameters", id: u.id, scope: "instance", values: u.values });
      }
    }
  },

  /**
   * Runs `electrical.photometrics_normal` on the script's live working model and
   * returns the full calc result (including per-space `detail.spaces[]`, LPD,
   * uniformity ratios, grid points, and pass/fail status).
   */
  runPhotometrics<T = unknown>(ctx: ScriptContext, spec: PhotometricsRunSpec = {}): T {
    const gridSpacingFt = asFt(spec.gridSpacing);
    const workplaneHeightIn = asIn(spec.workplaneHeight);
    const result = ctx.calc({
      calc: "electrical.photometrics_normal",
      inputs: {
        ...(spec.level !== undefined ? { level: spec.level } : {}),
        ...(spec.spaceIds !== undefined ? { spaceIds: [...spec.spaceIds] } : {}),
        ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
        ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
        ...(spec.calculationMode !== undefined ? { calculationMode: spec.calculationMode } : {}),
        ...(spec.useMaterialReflectances !== undefined ? { useMaterialReflectances: spec.useMaterialReflectances } : {}),
        ...(spec.includeFurnitureOcclusion !== undefined ? { includeFurnitureOcclusion: spec.includeFurnitureOcclusion } : {}),
        ...(spec.includeTaskSurfaces !== undefined ? { includeTaskSurfaces: spec.includeTaskSurfaces } : {}),
        ...(spec.interReflectance !== undefined ? { interReflectance: spec.interReflectance } : {}),
        ...(spec.radiosityMethod !== undefined ? { radiosityMethod: spec.radiosityMethod } : {}),
        ...(spec.daylight !== undefined ? { daylight: { enabled: spec.daylight.enabled ?? true, ...spec.daylight } } : {}),
        ...(spec.reflectances !== undefined ? { reflectances: spec.reflectances } : {}),
      },
    });
    return result as T;
  },

  /**
   * Runs a CIE Sky Dome + Direct Solar daylighting & Daylight Factor (`DF%`) study across
   * active spaces/rooms on the script's live working model, including 4-bounce diffuse
   * patch radiosity and exact glazing `T_vis` transmission through windows & curtain walls.
   */
  runDaylightAnalysis<T = unknown>(ctx: ScriptContext, spec: DaylightAnalysisSpec = {}): T {
    const {
      skyModel = "cie_overcast",
      outdoorHorizontalFc = 1000,
      sunAzimuthDeg,
      sunElevationDeg,
      directSunNormalFc,
      includeElectric = false,
      ...base
    } = spec;
    return electrical.runPhotometrics<T>(ctx, {
      ...base,
      daylight: {
        enabled: true,
        skyModel,
        outdoorHorizontalFc,
        ...(sunAzimuthDeg !== undefined ? { sunAzimuthDeg } : {}),
        ...(sunElevationDeg !== undefined ? { sunElevationDeg } : {}),
        ...(directSunNormalFc !== undefined ? { directSunNormalFc } : {}),
        includeElectric,
      },
    });
  },

  /**
   * Exports the script's live working model into standard LBNL Radiance text files
   * (`materialsRad`, `geometryRad`, `luminairesRad`, `skyRad`, `sensorGridPts`, `iesFiles`,
   * and copy-paste `oconv`/`rtrace`/`rpict`/`evalglare` CLI commands).
   */
  exportRadiance<T = unknown>(ctx: ScriptContext, spec: RadianceExportSpec = {}): T {
    const gridSpacingFt = asFt(spec.gridSpacing);
    const workplaneHeightIn = asIn(spec.workplaneHeight);
    return ctx.read<T>("electrical.export_radiance", {
      ...(spec.skyModel !== undefined ? { skyModel: spec.skyModel } : {}),
      ...(spec.sunAzimuthDeg !== undefined ? { sunAzimuthDeg: spec.sunAzimuthDeg } : {}),
      ...(spec.sunElevationDeg !== undefined ? { sunElevationDeg: spec.sunElevationDeg } : {}),
      ...(spec.includeLuminaires !== undefined ? { includeLuminaires: spec.includeLuminaires } : {}),
      ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
      ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
    });
  },

  /**
   * Queues a downloadable LBNL Radiance scene `.zip` archive (`target: "radiance"`) through
   * `EXPORT_TARGET_POINT` containing `sky.rad`, `materials.rad`, `geometry.rad`,
   * `luminaires.rad`, `sensors.pts`, `commands.txt`, and `ies/*.ies` ready for `oconv` and `rtrace`.
   */
  exportRadianceFile(ctx: ScriptContext, spec: RadianceExportFileSpec = {}): ScriptExportRequest {
    assertKnownOptions(spec, RADIANCE_FILE_OPTIONS, "electrical.exportRadianceFile");
    const gridSpacingFt = asFt(spec.gridSpacing);
    const workplaneHeightIn = asIn(spec.workplaneHeight);
    const options: Record<string, unknown> = {
      ...(spec.skyModel !== undefined ? { skyModel: spec.skyModel } : {}),
      ...(spec.sunAzimuthDeg !== undefined ? { sunAzimuthDeg: spec.sunAzimuthDeg } : {}),
      ...(spec.sunElevationDeg !== undefined ? { sunElevationDeg: spec.sunElevationDeg } : {}),
      ...(spec.includeLuminaires !== undefined ? { includeLuminaires: spec.includeLuminaires } : {}),
      ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
      ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
    };
    return documents.exportModel(ctx, {
      format: "radiance",
      scope: "model",
      label: spec.label?.trim() || "LBNL Radiance scene (ZIP)",
      ...(spec.fileName !== undefined ? { fileName: spec.fileName } : {}),
      ...(Object.keys(options).length > 0 ? { options } : {}),
    });
  },

  /**
   * Runs `electrical.photometrics_egress` (NFPA 101 §7.9.2.1 / IBC §1008.3.5) on the
   * script's live working model and returns the full calc result (initial & 90-minute
   * floor-plane illuminance along corridors, stairs, exit discharge, and explicit paths).
   */
  runEgressLightingCheck<T = unknown>(ctx: ScriptContext, spec: EgressLightingCheckSpec = {}): T {
    const gridSpacingFt = asFt(spec.gridSpacing);
    const workplaneHeightIn = asIn(spec.workplaneHeight);
    const egressPaths = spec.egressPaths?.map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.levelId !== undefined ? { levelId: p.levelId } : {}),
      ...(p.levelName !== undefined ? { levelName: p.levelName } : {}),
      ...(p.outline ? { outline: p.outline.map((pt) => ({ x: asMm(pt.x), y: asMm(pt.y) })) } : {}),
      ...(p.polyline ? { polyline: p.polyline.map((pt) => ({ x: asMm(pt.x), y: asMm(pt.y) })) } : {}),
      ...(p.widthFt !== undefined ? { widthFt: p.widthFt } : {}),
    }));
    const exitDoorIds = spec.exitDoors === "designated" ? designatedExitDoors(ctx) : spec.exitDoors;
    const result = ctx.calc({
      calc: "electrical.photometrics_egress",
      inputs: {
        ...(spec.level !== undefined ? { level: spec.level } : {}),
        ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
        ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
        ...(spec.calculationMode !== undefined ? { calculationMode: spec.calculationMode } : {}),
        ...(spec.includeFurnitureOcclusion !== undefined ? { includeFurnitureOcclusion: spec.includeFurnitureOcclusion } : {}),
        ...(spec.interReflectance !== undefined ? { interReflectance: spec.interReflectance } : {}),
        ...(spec.battery90MinDerate !== undefined ? { battery90MinDerate: spec.battery90MinDerate } : {}),
        ...(egressPaths !== undefined ? { egressPaths } : {}),
        ...(spec.explicitOnly !== undefined ? { explicitOnly: spec.explicitOnly } : {}),
        ...(exitDoorIds !== undefined ? { exitDoorIds } : {}),
      },
    });
    return result as T;
  },

  /**
   * Runs exterior site lighting photometrics (`electrical.photometrics_site`):
   * parking/walkway footcandle grids on terrain elevation, building shadow occlusion,
   * property-line light trespass check and exterior fixture schedule.
   * Check the status value for NOT CHECKED when samples are missing.
   */
  runExteriorPhotometrics<T = RunResult>(ctx: ScriptContext, spec: ExteriorPhotometricsSpec = {}): T {
    const gridSpacingFt = asFt(spec.gridSpacing);
    const propertyLineSpacingFt = asFt(spec.propertyLineSpacing);
    return ctx.calc({
      calc: "electrical.photometrics_site",
      inputs: {
        ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
        ...(propertyLineSpacingFt !== undefined ? { propertyLineSpacingFt } : {}),
        ...(spec.maxPropertyLineFc !== undefined ? { maxPropertyLineFc: spec.maxPropertyLineFc } : {}),
        ...(spec.targetAvgFc !== undefined ? { targetAvgFc: spec.targetAvgFc } : {}),
        ...(spec.targetMinFc !== undefined ? { targetMinFc: spec.targetMinFc } : {}),
        ...(spec.maxToMinRatio !== undefined ? { maxToMinRatio: spec.maxToMinRatio } : {}),
        ...(spec.includeBuildingShadows !== undefined ? { includeBuildingShadows: spec.includeBuildingShadows } : {}),
      },
    }) as T;
  },

  /**
   * Configures the `electrical.photometric_grid` 2D plan overlay (footcandle grid values,
   * iso-contour lines, and sub-threshold fail highlights) on a floor or ceiling plan view.
   */
  enablePhotometricOverlay(ctx: ScriptContext, viewRef: string, spec: PhotometricOverlaySpec): void {
    const view = onWorking(ctx, "electrical.enablePhotometricOverlay", (m) => resolveView(m, viewRef));
    const gridSpacingFt = asFt(spec.gridSpacing);
    const workplaneHeightIn = asIn(spec.workplaneHeight);
    const photometrics: Record<string, unknown> = {
      photometricsMode: spec.mode,
      ...(spec.showHeatmap !== undefined ? { showHeatmap: spec.showHeatmap } : {}),
      ...(spec.spaceIds !== undefined ? { spaceIds: [...spec.spaceIds] } : {}),
      ...(spec.showContours !== undefined ? { showContours: spec.showContours } : {}),
      ...(spec.showGridValues !== undefined ? { showGridValues: spec.showGridValues } : {}),
      ...(spec.showFailingHighlights !== undefined ? { showFailingHighlights: spec.showFailingHighlights } : {}),
      ...(gridSpacingFt !== undefined ? { gridSpacingFt } : {}),
      ...(workplaneHeightIn !== undefined ? { workplaneHeightIn } : {}),
      ...(spec.contourLevels !== undefined ? { contourLevels: [...spec.contourLevels] } : {}),
    };
    ctx.edit({
      type: "set_view_properties",
      viewId: view.id,
      props: { photometrics } as ViewProps,
    });
  },

  /**
   * Places a local disconnect switch within sight of a piece of HVAC/motor equipment
   * (NEC 440.14 / 430.102) and routes power inline (`panel -> disconnect -> equipment`),
   * preserving the existing upstream circuit's breaker positions and ratings. A unit on a shared
   * circuit moves to its own circuit with the same breaker rating.
   */
  insertDisconnect(ctx: ScriptContext, equipmentRef: PlacedPart | string, spec: InsertDisconnectSpec = {}): InsertDisconnectResult {
    const { offset, height, ...options } = spec;
    const plan = ctx.read<{ command: unknown; result: InsertDisconnectResult }>("electrical.disconnect_plan", {
      ...options, action: "insert", equipment: typeof equipmentRef === "string" ? equipmentRef : equipmentRef.id,
      ...(offset?.x === undefined ? {} : { dxMm: asMm(offset.x) }),
      ...(offset?.y === undefined ? {} : { dyMm: asMm(offset.y) }),
      ...(height === undefined ? {} : { heightMm: asMm(height) }),
    });
    ctx.editSteps(plan.command);
    return plan.result;
  },

  /**
   * Says that parts mounted on another part (`equipment.place({ onPart })`: heads on a
   * powered track rail, a fixture on a busway plug) take their supply from it
   * (`electrical.supply_from_host`): they are then on the circuit that feeds the part they
   * hang on, have none of their own, and their load counts there. `on: false` clears it.
   */
  supplyFromHost(ctx: ScriptContext, parts: string | PlacedPart | readonly (string | PlacedPart)[], on = true): readonly string[] {
    const refs = isReadonlyArray(parts) ? parts : [parts];
    const elementIds = onWorking(ctx, "electrical.supplyFromHost", (m) => refs.map((r) => {
      const id = typeof r === "string" ? r : r.id;
      const el = m.elements[id];
      if (el?.kind !== "part") throw new Error(`No placed part "${id}" in the working model.`);
      if (on && el.host?.kind === "part") {
        const carrier = m.elements[el.host.elementId];
        if (carrier?.kind !== "part" || carrier.planned !== undefined) throw new Error(`${el.mark || el.id} needs a placed supply host. Restore or replace ${el.host.elementId} first.`);
        if (partMountState(m, el)?.status !== "seated") throw new Error(`Seat ${el.mark || el.id} on ${carrier.mark || carrier.id} before supplying it from that part.`);
      }
      if (on && el.host?.kind !== "part") throw new Error(`${el.mark || el.id} isn't mounted on another part, so it has no part to take its supply from. Place it with equipment.place({ onPart }) first.`);
      return el.id;
    }));
    if (elementIds.length === 0) return [];
    ctx.edit({ type: "set_element_values", elementIds, values: { "electrical.supply_from_host": on } });
    return elementIds;
  },

  /**
   * Removes an inline local disconnect switch feeding a piece of equipment and restores
   * direct feed from its upstream panel circuit (preserving breaker positions and ratings).
   */
  removeDisconnect(ctx: ScriptContext, equipmentRef: PlacedPart | string): { readonly removedDisconnectId: string; readonly restoredLinkId: string | null } {
    const plan = ctx.read<{ command: unknown; result: { removedDisconnectId: string; restoredLinkId: string | null } }>("electrical.disconnect_plan", {
      action: "remove", equipment: typeof equipmentRef === "string" ? equipmentRef : equipmentRef.id,
    });
    ctx.editSteps(plan.command);
    return plan.result;
  },

  /**
   * Marks whether a piece of equipment requires a local disconnect switch (e.g. set `required: false`
   * when the unit has a factory-installed integral disconnect or lockable breaker per NEC 430.102(B)).
   */
  setDisconnectRequirement(
    ctx: ScriptContext,
    equipmentRef: PlacedPart | string,
    required: boolean,
    reason?: string,
  ): { readonly equipmentId: string; readonly disconnectRequired: boolean } {
    const refId = typeof equipmentRef === "string" ? equipmentRef : equipmentRef.id;
    const partId = onWorking(ctx, "electrical.setDisconnectRequirement", (m) => {
      const parts = elementsOfKind(m.elements, "part");
      const part =
        parts.find((p) => p.id === refId) ??
        parts.find((p) => p.mark.trim().toLowerCase() === refId.trim().toLowerCase());
      if (!part) throw new Error(`Equipment "${refId}" was not found in the model.`);
      return part.id;
    });
    ctx.edit({
      type: "set_element_values",
      elementIds: [partId],
      values: {
        "electrical.disconnect_required": required,
        "electrical.local_disconnect": required ? "required" : "not_required",
        ...(reason ? { "electrical.disconnect_note": reason } : {}),
      },
    });
    return { equipmentId: partId, disconnectRequired: required };
  },

  /**
   * Returns the project's electrical supply voltage standard (`"north_american"` default,
   * or `"iec_400_230"` for 400Y/230 V three-phase four-wire networks).
   */
  supplyStandard(ctx: ScriptContext): ElectricalSupplyStandard {
    return onWorking(ctx, "electrical.supplyStandard", (m) => supplyStandardOf(m.elements));
  },

  /**
   * Sets the project's electrical supply voltage standard (`"north_american"` or `"iec_400_230"`).
   * Under `"iec_400_230"`, 400/230 V (including 380/220 and 415/240 V nameplates) are the standard
   * supply voltages: 230 V single-pole loads sit on one phase and neutral, 400 V three-pole loads
   * sit on three phases, and service layout / planned panels offer `400Y/230`.
   */
  setSupplyStandard(ctx: ScriptContext, standard: ElectricalSupplyStandard): ElectricalSupplyStandard {
    if (standard !== "north_american" && standard !== "iec_400_230") {
      throw new ScriptRunError(`electrical.setSupplyStandard: unknown supply standard "${String(standard)}". Pass "north_american" or "iec_400_230".`);
    }
    ctx.edit({
      type: "save_catalog_entry",
      entry: {
        type: "electrical_supply_standard",
        name: SUPPLY_STANDARD_NAME,
        standard,
      },
    });
    return standard;
  },

  ...batteryUpsIeee485Kit,
  /**
   * Runs `electrical.lightning_nfpa780` (NFPA 780-2023 Annex L lightning risk
   * assessment & Chapter 4 rolling-sphere, air terminal, and down-conductor
   * sizing). Edits nothing.
   */
  lightningNfpa780,

  /**
   * Builds a live calculation sheet block payload (`electrical.lightning_nfpa780`)
   * ready for `documents.placeCalcBlock`.
   */
  lightningNfpa780Block,
  /**
   * Runs the IEEE Std 399 (Brown Book) & NEC Table 430.7(B) / NEMA MG 1 motor
   * starting voltage dip, locked-rotor inrush, and reduced-voltage starter
   * sizing calculation (`electrical.motor_starting_vd`). Solves complex
   * utility + transformer + feeder + motor impedance voltage division for MCC
   * bus dip, terminal voltage, effective starting torque ratio, and compares
   * all eight starter types to recommend the lightest compliant starter.
   */
  motorStartingVd(ctx: ScriptContext, spec: MotorStartingVdSpec): MotorStartingVdResult {
    return motorStartingVd(ctx, spec);
  },

  /**
   * Validates and places a live IEEE Std 399 motor starting voltage dip
   * calculation block (`electrical.motor_starting_vd`) on a sheet: motor
   * locked-rotor data, complex impedance summary, eight-starter comparison
   * table, and compliance recommendation.
   */
  motorStartingVdBlock(ctx: ScriptContext, spec: MotorStartingVdBlockSpec): MotorStartingVdBlockResult {
    return motorStartingVdBlock(ctx, spec);
  },
  evseEmsNec625,
  evseEmsNec625Block,
  /**
   * NFPA 70 (NEC 2023) Article 392 cable tray fill, Table 392.22(A)/(B) multi-conductor
   * and single-conductor sizing, §392.20 voltage separation barrier check, §392.80
   * ampacity adjustment (including 0.95 solid-cover derating), future spare reserve,
   * and NEMA VE 1 structural working load class (`8A`–`20C`). Read-only.
   */
  cableTrayNec392(ctx: ScriptContext, spec: CableTrayNec392Spec): CableTrayNec392Result {
    return cableTrayNec392(ctx, spec);
  },

  /**
   * Validates and places a live NFPA 70 (NEC 2023) Article 392 cable tray fill &
   * NEMA VE 1 load class calculation block (`electrical.cable_tray_nec392`) on a sheet.
   */
  cableTrayNec392Block(ctx: ScriptContext, spec: CableTrayNec392BlockSpec): CableTrayNec392BlockResult {
    return cableTrayNec392Block(ctx, spec);
  },
  /**
   * NFPA 72-2022 fire alarm Notification Appliance Circuit (NAC) voltage drop,
   * end-of-line operating voltage, AHJ spare current reserve, and §10.6.7.2
   * secondary battery sizing (`electrical.nac_voltage_drop`).
   */
  nacVoltageDrop,

  /**
   * Evaluates `electrical.nac_voltage_drop` and places a live calculation block
   * on a sheet with segment-by-segment voltage drop and battery sizing tables.
   */
  nacVoltageDropBlock,
  /**
   * Evaluates OCPD selective coordination for an upstream/downstream fuse or
   * breaker pair at a given bolted fault current per NEC 2023 §§700.32, 701.32,
   * 708.54, 517.31(G), and IEEE Std 242 (Buff Book). Read-only.
   */
  selectiveCoordination,

  /**
   * Builds a live calculation sheet block payload (`{ template: "electrical.selective_coordination", options }`)
   * ready for `documents.placeCalcBlock`.
   */
  selectiveCoordinationBlock,
};
