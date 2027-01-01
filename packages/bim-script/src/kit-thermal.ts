// SPDX-License-Identifier: Apache-2.0

import type { ChartDataSpec } from "./kit-charts";
import { sequence } from "./kit-sequence";
export type { DesignDayImport } from "@permitzip/bim-pack-thermal";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import {
  SPACE_ROLE_KEY,
  spaceRoleOf,
  analysisResultOf,
  analysisResultStatus,
  analysisResultWords,
  asElementId,
  elementsOfKind,
  organizationOf,
  type AnalysisPart,
  type AnalysisResultStatus,
  type AnalysisValue,
  type ElementId,
  type ModelState,
  type OperatingSchedule,
  type PerformanceCurve,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import {
  BUILT_IN_WEATHER_STATIONS,
  ROOM_EXCHANGE_CELL_LIMIT, domainCounts, roomExchangeGrid, roomBoxesSeparated, roomPlaybackBudget, roomIntake,
  mapRoomBoundaries, type MapRoomBoundariesSpec, type MapRoomBoundariesResult,
  EPJSON_VERSION,
  motorHeatBalance, type MotorHeatBalanceSpec, type MotorHeatBalanceResult,
  rackHeatBalance, type RackHeatBalanceSpec, type RackHeatBalanceResult,
  designDayImport,
  designDayImportKeys,
  type VelocityPlaybackInput,
  velocityPlaybackKeys,
  velocityPlaybackCommand,
  type DesignDayImport,
  checkCfdMeshes, type CheckCfdMeshesSpec, type CheckCfdMeshesResult,
  GAIN_KIND_SCHEDULE_PARAM,
  GAIN_SCHEDULE_PARAM,
  GAINS_ALWAYS_ON,
  occupiedAirSpeed, type OccupiedAirSpeedSpec, type OccupiedAirSpeedResult,
  RETURN_AIR_PATH_PARAM,
  hoodTracerBalance, type HoodTracerBalanceSpec, type HoodTracerBalanceResult,
  SPACE_GAIN_PARAM,
  SPACE_THERMAL_PARAM,
  rankThermostats, type RankThermostatsSpec, type RankThermostatsResult,
  UNIT_AIR_ANALYSIS,
  unitOperatingModel,
  optimizePlacement, type OptimizePlacementSpec, type OptimizePlacementResult,
  rankSupplyLayouts, type RankSupplyLayoutsSpec, type RankSupplyLayoutsResult,
  STAGED_UNIT_CHART_ID,
  RunInputRefusal,
  UNIT_VENTILATION_CHART_ID,
  allocateSeatingGains, type AllocateSeatingGainsSpec, type AllocateSeatingGainsResult,
  buildApplyScenarioCommands,
  compareScenarios, energyPerformance, type EnergyPerformance,
  compileModelToEpJson,
  resolveAnnualStarterWeather,
  iecc2021EnvelopeLimits,
  ashrae901LimitSet,
  ashrae901LimitsForClimateZone,
  resolveRoomGainInputs,
  resolveSiteClimate,
  savedStagedRun,
  savedVentilation,
  synthesizeClimateZoneEpw,
  preflightEpJson,
  verifyEquipmentCutSheet,
  encodeTracerRuns,
  tracerPassagesCommand, tracerPassagesKeys, type TracerPassagesInput,
  tracerVolumeCommand,
  tracerVolumeInputKeys,
  type TracerVolumeInput,
  tracerSliceCommand,
  tracerSliceInputKeys,
  type TracerSliceInput,
  velocitySliceCommand,
  velocitySliceInputKeys,
  type VelocitySliceInput,
  type AnnualRunPeriodOptions,
  type BuildingTerrain,
  type CompareScenariosOptions,
  type CutSheetCheckPoint,
  type CutSheetCheckPointsInput,
  type CutSheetCurveReport,
  type CutSheetPointEvaluation,
  type CutSheetVerificationIssue,
  type CutSheetVerificationResult,
  type DesignOutdoorAirSource,
  type EpJsonCompileCounts,
  type EpJsonCompileOptions,
  type EpJsonCompileResult,
  type EpJsonOpeningFit,
  type EpJsonSplitRoom,
  type EnvelopeCodeBasis,
  type EnvelopeCodeLimitSet,
  rankReturnSites, type RankReturnSitesSpec, type RankReturnSitesResult,
  type EnvelopeOccupancy,
  type HvacTopologyOptions,
  type ResolvedSiteClimate,
  type HvacTopologySummary,
  type ScenarioComparisonReport,
  type ScenarioComparisonRow,
  type ScenarioEvaluationEntry,
  type ThermalLoadBasis,
  type ThermalMassMode,
  type CompiledRoomCapacitance,
  type CompiledStagedUnits,
  type CompiledVentilation,
  type RoomCapacitanceRunOptions,
  type SavedStagedRun,
  type SavedVentilation,
  type StagedUnitChartShows,
  type StagedUnitRunOptions,
  planSensorCoverage, type PlanSensorCoverageSpec, type PlanSensorCoverageResult,
  type UnitOperatingModel,
  type VentilationChartShows,
  type VentilationRunOptions,
  simulatePvBatteryHeatPump,
  compareEnergySystemScenarios,
  optimizePvBatterySystem,
  pvGenerationBenchmark,
  PV_BATTERY_HEAT_PUMP_SHEET_ID,
  type CompareEnergySystemScenariosOptions,
  type EnergySystemScenarioComparison,
  type OptimizePvBatteryOptions,
  type PvBatteryHeatPumpOptions,
  type PvBatteryHeatPumpResult,
  type PvBatteryOptimizationResult,
  type PvBenchmarkSpec,
} from "@permitzip/bim-pack-thermal";
import { measureIn, qty, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { units } from "./define";
import { building, type PlanPoint } from "./kit-building";
import { documents } from "./kit-documents";
import type { ScriptAnalysisRequest, ScriptExportRequest } from "./output";
import { onCompleteWorking, onWorking, onWorkingIfAny, sliceOf } from "./working";
import { compareMeasured, listMeasuredSeries, saveMeasuredSeries, type CompareMeasuredSpec, type SaveMeasuredSeriesSpec, type SavedMeasuredSeriesResult } from "./kit-measured-energy";
import type { MeasuredEnergyComparison, MeasuredEnergyRecord } from "@permitzip/bim-pack-thermal";

export type {
  VelocityPlaybackInput,
  TracerPassagesInput,
  TracerVolumeInput,
  TracerSliceInput,
  VelocitySliceInput,
  CompiledRoomCapacitance,
  CompiledStagedRoom,
  CompiledStagedUnit,
  CompiledStagedUnits,
  CompiledUnitVentilation,
  CompiledVentilation,
  ContaminantRunInput,
  RoomCapacitanceMultiples,
  RoomCapacitanceRunOptions,
  RoomCapacitanceValue,
  RoomContaminantInput,
  SavedStagedDay,
  SavedStagedRun,
  SavedVentilation,
  SavedVentilationDay,
  StagedControlUsed,
  StagedUnitChartShows,
  StagedUnitRunOptions,
  UnitControlId,
  UnitControlValue,
  UnitModeCapacity,
  UnitModeKind,
  UnitOperatingConflict,
  UnitOperatingGap,
  UnitOperatingMode,
  UnitOperatingModel,
  UnitValue,
  UnitValueSource,
  UnitVentilationControlInput,
  VentilationChartShows,
  VentilationControl,
  VentilationRunOptions,
  BatteryConfig,
  BatteryDispatchStrategy,
  BatterySummary,
  CompareEnergySystemScenariosOptions,
  EconomicsConfig,
  EnergyBalanceTotals,
  EnergyPlusHourlyInput,
  EnergySystemScenarioComparison,
  EnergySystemScenarioRow,
  EnergySystemScenarioSpec,
  ExternalCostAdjustment,
  HeatPumpBackupType,
  HeatPumpConfig,
  HeatPumpMode,
  HeatPumpSummary,
  Hourly24RateSchedule,
  HourlyTimelineSeries,
  HourlyWeatherPoint,
  HourlyWeatherSeries,
  LifetimeEconomicsSummary,
  MonthlyEnergyBalanceRow,
  OptimizationCandidateRow,
  OptimizePvBatteryOptions,
  PvArraySpec,
  PvBatteryHeatPumpOptions,
  PvBatteryHeatPumpResult,
  PvBatteryOptimizationResult,
  PvBenchmarkSpec,
  PvConfig,
  ResolvedPvArray,
  SystemOptimizationObjective,
  TariffConfig,
  TariffCostSummary,
  TariffRateSchedule,
  TouRateSchedule,
} from "@permitzip/bim-pack-thermal";

export { PV_BATTERY_HEAT_PUMP_SHEET_ID };

export type {
  DesignOutdoorAirSource,
  ThermalLoadBasis,
  EnvelopeCodeBasis,
  EnvelopeCodeLimitSet,
  EnvelopeOccupancy,
  ResolvedSiteClimate,
  CompareScenariosOptions,
  CutSheetCheckPoint,
  CutSheetCheckPointsInput,
  CutSheetCurveReport,
  CutSheetPointEvaluation,
  CutSheetVerificationIssue,
  CutSheetVerificationResult,
  HvacTopologyOptions,
  HvacTopologySummary,
  OperatingSchedule,
  PerformanceCurve,
  EnergyPerformance,
  ScenarioComparisonReport,
  ScenarioComparisonRow,
  ScenarioEvaluationEntry,
  ScenarioOverlay,
};

/**
 * `thermal`: script-first EnergyPlus 26.1 epJSON compilation (envelope, detailed
 * `AirLoopHVAC` / `PlantLoop` topology, annual 8,760-hr EPW RunPeriod), cut-sheet
 * performance-curve verification, offline ASHRAE climate-zone weather catalog,
 * pure-model `ScenarioOverlay` comparison & undoable apply, project-embedded
 * schedule/curve management, `.epjson` export, and host-executed native
 * simulation helpers.
 */

const DEFAULT_MAX_REPORTED_ASSEMBLIES = 50;
const MAX_REPORTED_ASSEMBLIES_CAP = 500;
const DEFAULT_MAX_REPORTED_WARNINGS = 50;
const MAX_REPORTED_WARNINGS_CAP = 200;
const MAX_REPORTED_OPENING_FITS = 50;
const MAX_REPORTED_SPLIT_ROOMS = 50;
const MAX_REPORTED_DESIGN_OUTDOOR_AIR = 100;

export type CompileEpJsonHvacMode = "ideal_loads" | "auto" | "detailed";

export interface InterzoneSpec {
  readonly rooms: readonly { readonly spaceId: string; readonly caseId: string }[];
  readonly maxCellM: number;
  readonly start: number;
  readonly intervals: number;
  readonly substeps: number;
}
export type InterzonePlan = { readonly refused: string } | {
  readonly status: "review";
  readonly plans: readonly Exclude<RoomExchangePlan, { readonly refused: string }>[];
};

const interzoneOptions = knownOptionKeys<InterzoneSpec>({
  rooms: true, maxCellM: true, start: true, intervals: true, substeps: true,
});
const interzoneRoom = knownOptionKeys<InterzoneSpec["rooms"][number]>({ spaceId: true, caseId: true });

export interface RoomStudySpec {
  readonly spaceId: string;
  /** Zero-based minute of the reviewed design day or weather period. */
  readonly start?: number;
  /** Consecutive one-minute exchanges. Includes all startup transients. */
  readonly intervals?: number;
  readonly withTurbulence?: boolean;
  readonly withHumidity?: boolean;
  readonly withSolar?: boolean;
}
const studyOptions = knownOptionKeys<RoomStudySpec>({
  spaceId: true, start: true, intervals: true, withTurbulence: true, withHumidity: true, withSolar: true,
});

export interface RoomExchangeSpec extends RoomStudySpec {
  readonly withTerminals?: boolean;
  readonly withModelTerminals?: boolean;
  /** Rebuild equipment, clear areas, temperatures and the energy case on the trusted host. */
  readonly withModelHVAC?: boolean;
  /** Resolve the modeled air loops instead of substituting ideal loads. */
  readonly withAirLoops?: boolean;
  /** Allow bounded air-step refinement. Defaults on for BIM HVAC. */
  readonly adaptiveTimeStep?: boolean;
  readonly withRadiation?: boolean;
  readonly withOutdoorAir?: boolean;
  readonly withOpenings?: boolean;
  readonly playbackFrames?: number;
  readonly withLiveJets?: boolean;
  readonly spaceId: string;
  readonly caseId: string;
  readonly maxCellM: number;
  readonly start: number;
  readonly intervals: number;
  readonly substeps: number;
}
export type RoomStudyProposal = { readonly refused: string } | {
  readonly modelId: string;
  readonly revision: number;
  readonly spaceId: string;
  readonly editorFragment: string;
  readonly plan: RoomExchangePlan;
};

export type RoomExchangePlan = { readonly refused: string } | {
  readonly status: "review";
  readonly spec: RoomExchangeSpec;
  readonly modelId?: string;
  readonly revision: number;
  readonly originM: readonly number[];
  readonly dimensionsM: readonly number[];
  readonly counts: readonly number[];
  readonly cells: number;
  readonly review: readonly string[];
};

const roomExchangeOptions = knownOptionKeys<RoomExchangeSpec>({
  withTurbulence: true, withHumidity: true, withSolar: true,
  withTerminals: true, withModelTerminals: true, withModelHVAC: true, withAirLoops: true, adaptiveTimeStep: true, withRadiation: true, withOutdoorAir: true, withOpenings: true, playbackFrames: true, withLiveJets: true,
  spaceId: true, caseId: true, maxCellM: true, start: true, intervals: true, substeps: true,
});

const roomMeshOptions = knownOptionKeys<RoomMeshSpec>({
  spaceId: true, maxCellM: true, maxCells: true,
});

export interface RoomMeshSpec {
  readonly spaceId: string;
  readonly maxCellM: number;
  readonly maxCells: number;
}
export interface RoomMeshResult {
  readonly openingCutsM?: readonly (readonly number[])[];
  readonly openingMotion?: readonly { elementId: string; operation: string | null }[];
  readonly refused?: string;
  readonly mesh?: {
    readonly spaceId: string;
    readonly originM: readonly number[];
    readonly dimensionsM: readonly number[];
    readonly counts: readonly number[];
    readonly cells: number;
    readonly blockMeshDict?: string;
    readonly domain?: {
      readonly footprintM: readonly (readonly [number, number])[];
      readonly cutsM: readonly (readonly number[])[];
      readonly obstructions: readonly {
        readonly elementId: string;
        readonly fromM: readonly number[];
        readonly toM: readonly number[];
      }[];
    };
  };
}

export interface CompileEpJsonAnnualSpec {
  /** Built-in weather station ref, WMO id, ASHRAE climate zone (e.g. `"4A"`), or city name (defaults to site's climate zone or `"4A"`). */
  readonly weatherRef?: string;
  readonly beginMonth?: number;
  readonly beginDay?: number;
  readonly endMonth?: number;
  readonly endDay?: number;
}

export type { MapRoomBoundariesSpec, MapRoomBoundariesResult };

export interface CompileEpJsonSpec {
  /** Trial envelope ACH (0–50). Zero excludes infiltration, leaving ventilation unchanged. */
  readonly infiltrationAch?: number;
  /** Override EnergyPlus `Version.version_identifier` (default `"26.1"`). */
  readonly version?: string;
  /** Building terrain roughness class (default `"Suburbs"`). */
  readonly terrain?: BuildingTerrain;
  /** Simulation timesteps per hour (default `4`). */
  readonly timestepsPerHour?: number;
  /** Set `run_simulation_for_weather_file_run_periods: "Yes"` when an EPW file will be attached. */
  readonly runWeatherFilePeriod?: boolean;
  /** Optional level id or name to scope the epJSON compilation. */
  readonly level?: string;
  /** Default cooling setpoint in °C (default `23.9`). */
  readonly coolingSetpointC?: number;
  /** Default heating setpoint in °C (default `21.1`). */
  readonly heatingSetpointC?: number;
  /** HVAC compilation mode: `"ideal_loads"` (default), `"auto"`, or `"detailed"`. */
  readonly hvacMode?: CompileEpJsonHvacMode;
  /** Optional detailed HVAC topology compiler options when `hvacMode` is `"auto"` or `"detailed"`. */
  readonly hvacOptions?: HvacTopologyOptions;
  /** Enable annual 8,760-hr EPW RunPeriod compilation (`true` resolves the site's climate zone or `"4A"` synchronously). */
  readonly annual?: boolean | CompileEpJsonAnnualSpec;
  /** Indoor design relative humidity, a fraction in `(0, 1)` (default `0.5`): what the ideal-loads systems dehumidify to in a design-day run. */
  readonly indoorRelativeHumidity?: number;
  /**
   * Simulate CO2, one other contaminant and each unit's outdoor airflow control. A unit's control comes from its data
   * (`PartBuilder.ventilationControl`) or its sequence of operation, unless `units` gives a trial for this run.
   */
  readonly ventilation?: VentilationRunOptions;
  /**
   * Units to run the way their controls do, by mark or id, with `hvacMode: "auto"`: whole compressor stages in one-minute
   * steps, at each stage's airflow, from `unitOperatingModel` and the published tables. A unit with a control setting
   * missing is refused, and the message names it. A stage airflow up to 3% outside its table is held at the table's edge and
   * said so; farther out is refused. Design-day runs only. The unit parameter `dehumidification_priority` selects
   * `economizer` (default) or `humidity` (keep outdoor air at its minimum during an eligible drying call).
   * Outside operating hours the damper closes. Drying requires an explicit `space.unoccupied_humidity_setpoint`
   * and uses the occupied RH differential. The optional `dehumidification.outdoor_low_limit` applies at all hours.
   */
  readonly stagedUnits?: StagedUnitRunOptions;
  /**
   * How much heat and moisture a room holds at once, as multiples of what its air alone holds, for every room and by room
   * in `rooms`. Furniture, books and finishes store both. An ordinary run uses bare air unless this is given. A run with
   * `stagedUnits` assumes 3 for heat and 10 for moisture, the least published for furnished rooms, and says so: state your
   * own with its `source`, and compare two values, because compressor starts depend on it.
   */
  readonly roomCapacitance?: RoomCapacitanceRunOptions;
  /** Include the full epJSON document object in the result (default `true`; pass `false` for compact `ctx.report` payloads). */
  readonly includeEpJson?: boolean;
  /** Maximum number of `surfaceThermalAssemblies` entries returned (default `50`, max `500`). */
  readonly maxAssemblies?: number;
  /** Maximum number of warnings returned (default `50`, max `200`). */
  readonly maxWarnings?: number;
}

export interface CompiledSurfaceThermalAssemblySummary {
  readonly constructionName: string;
  readonly thermalMassMode: ThermalMassMode;
  readonly layerCount: number;
  readonly materialRSiM2KPerW: number;
  readonly totalRSiM2KPerW: number;
  readonly uValueWPerM2K: number;
  readonly heatCapacityJPerM2K: number;
  readonly massThicknessMm: number;
  readonly primaryMaterialId?: string;
}

/** The design outdoor air written for one zone, and where the figure came from. */
export interface CompiledDesignOutdoorAir {
  readonly spaceId: string;
  readonly zoneName: string;
  readonly m3PerS: number;
  /** `"ventilation_calc"`: the governing ventilation result (Voz), the figure the ventilation schedule prints. */
  readonly source: DesignOutdoorAirSource;
  /** The governing standard ("IMC 2021", "ASHRAE 62.1-2019") when the ventilation calculation set the figure. */
  readonly standard?: string;
}

export interface CompileEpJsonSummary {
  readonly version: string;
  readonly digest: string;
  readonly jsonBytes: number;
  readonly valid: boolean;
  readonly validationErrors: readonly string[];
  readonly counts: EpJsonCompileCounts;
  readonly solarDistribution: "FullExterior" | "FullInteriorAndExterior";
  readonly buildingNorthAxisDeg: number;
  readonly zoneNames: readonly string[];
  readonly designDayIds: readonly string[];
  readonly totalSurfaceAssemblies: number;
  readonly truncatedAssemblies: boolean;
  /**
   * Doors and windows the export split across wall surfaces (an opening that
   * crosses from one room's face onto the next) or cut to fit inside their base
   * surface, one row per surface: none is dropped silently. First 50 rows.
   */
  readonly openingFits: readonly EpJsonOpeningFit[];
  /**
   * Rooms split into sub-rooms: each is written as its sub-rooms' zones
   * (`zoneNames`) and never as a zone of its own, so `counts.zones` leaves it
   * out and its volume, loads and windows count once. First 50 rows.
   */
  readonly splitRooms: readonly EpJsonSplitRoom[];
  readonly hvacTopology?: HvacTopologySummary;
  /** Each unit's outdoor airflow control as compiled, and where it was read, when `ventilation` asked for it. */
  readonly ventilation?: CompiledVentilation;
  /** Each unit run in whole stages: the settings used, the optional ones nobody states (`gaps`), and what the simulation leaves out (`limits`). */
  readonly stagedUnits?: CompiledStagedUnits;
  /** What each room holds against bare air, and where each number is from (`stated`, `assumed`, or `air_alone`). Absent: an ordinary run that states none, so bare air. */
  readonly roomCapacitance?: CompiledRoomCapacitance;
  readonly annualRunPeriod?: EpJsonCompileResult["annualRunPeriod"];
  /** The site's climate zone and where it came from; `warning` is set unless it was authored. */
  readonly climate: ResolvedSiteClimate;
  /** True when the site has no design conditions and the generic design days were emitted (loads are not for this site). */
  readonly defaultDesignDays: boolean;
  /** The built-in station whose synthesized weather the annual run uses, and why it was chosen. */
  readonly annualWeather?: { readonly ref: string; readonly climateZone: string; readonly chosenBy: "weatherRef" | "site" };
  /**
   * What a native EnergyPlus run of this document returns per space.
   * `"coil_with_ventilation"`: coil loads with outdoor air, sensible and
   * latent, read from the ideal-loads systems (a design-day run in
   * `"ideal_loads"` mode). `"zone"`: the room's own sensible load only, with
   * the latent load and total reported as unknown (`null`), never estimated.
   */
  readonly nativeLoadBasis: ThermalLoadBasis;
  /** Indoor design relative humidity (fraction) the ideal-loads systems dehumidify to. */
  readonly indoorRelativeHumidity: number;
  /** Design outdoor air written for each zone (`DesignSpecification:OutdoorAir`). First 100 rows. */
  readonly designOutdoorAir: readonly CompiledDesignOutdoorAir[];
  /** Sum of every zone's design outdoor air, m³/s (all zones, not only the rows listed). */
  readonly designOutdoorAirM3PerS: number;
}

const roomTerminalOptions = knownOptionKeys<RoomTerminalsSpec>({ spaceId: true });
const diffuserJetsOptions = knownOptionKeys<DiffuserJetsSpec>({
  elementId: true, connectorId: true, typeId: true,
  manufacturer: true, product: true, source: true,
  minM3s: true, maxM3s: true, jets: true,
});
const jetOptions = knownOptionKeys<DiffuserJetsSpec["jets"][number]>({
  fraction: true, effectiveAreaM2: true, localDirection: true,
});

export interface RoomTerminalsSpec { readonly spaceId: string }
export interface RoomTerminalFace {
  readonly id: string;
  readonly connectorId: string;
  readonly typeId: string;
  readonly surfaceId: string;
  readonly kind: "supply" | "return" | "exhaust";
  readonly patch: "xMin" | "xMax" | "yMin" | "yMax" | "zMin" | "zMax";
  readonly flowM3s: number;
  readonly flowSource: string;
  /** Nominal contact in metres from the minimum corner of the room, in ascending tangential axis order. */
  readonly fromM: readonly [number, number];
  readonly toM: readonly [number, number];
}
export interface RoomTerminalsResult {
  readonly hvac?: {
    readonly modelId: string;
    readonly issues: readonly string[];
    readonly modelTerminals?: readonly {
      readonly id: string; readonly clearSizeM: readonly [number, number]; readonly temperatureK?: number;
    }[];
    readonly sources: readonly {
      readonly id: string; readonly handlerId?: string; readonly vavId?: string; readonly temperatureSource?: string; readonly openingSource?: string;
      readonly outdoorM3s?: number; readonly supplyM3s?: number;
    }[];
  };
  readonly refused?: string;
  readonly mapping?: {
    readonly spaceId: string;
    readonly revision: number;
    readonly faces: readonly RoomTerminalFace[];
    readonly issues: readonly string[];
    readonly supplyM3s: number;
    readonly outletM3s: number;
  };
}

// Preview the fittedCore cut budget used by the host. Try successively finer
// cell counts without moving a single terminal or exceeding the requested width.
// The host independently checks placement, both wall grids and any opening bands.
function terminalSpacing(dimensions: readonly number[], requested: number,
  faces: readonly RoomTerminalFace[], ports: readonly { id: string; clearSizeM: readonly [number, number] }[], cutsM?: readonly (readonly number[])[],
  openingCutsM?: RoomMeshResult["openingCutsM"]) {
  const edges: [number[], number[], number[]] = [[], [], []];
  for (const d of [0,1,2] as const) edges[d].push(...(openingCutsM?.[d] ?? []));
  for (const face of faces) {
    const port = ports.find(p => p.id === face.id);
    if (!port) return;
    const axes = ([0,1,2] as const).filter(d => "xyz"[d] !== face.patch[0]);
    for (const axis of [0,1] as const) {
      const tangent = axes[axis];
      if (tangent === undefined) return;
      const twice = face.fromM[axis] + face.toM[axis];
      edges[tangent].push((twice - port.clearSizeM[axis]) / 2, (twice + port.clearSizeM[axis]) / 2);
    }
  }
  if (cutsM) return { spacing: requested, counts: domainCounts(cutsM, requested, edges) };
  let spacing = requested;
  for (;;) {
    const counts = dimensions.map(length => Math.max(2, Math.ceil(length / spacing)));
    if ("refused" in roomExchangeGrid(dimensions, counts, 6)) return;
    let next = spacing;
    for (const axis of [0,1,2] as const) {
      if (!edges[axis].length) continue;
      const length = dimensions[axis], cells = counts[axis];
      if (!length || !cells) return;
      const wall = Math.min(length / 6, length / cells, 0.12);
      const cuts = [wall, length - wall];
      for (const x of edges[axis]) {
        if (x > wall + 1e-8 && x < length - wall - 1e-8 && cuts.every(c => Math.abs(x - c) >= 1e-8)) cuts.push(x);
      }
      cuts.sort((a,b) => a-b);
      const needed = cuts.slice(1).reduce((n, x, i) => n + Math.max(1, Math.ceil((x - (cuts[i] ?? 0) - 1e-9) / spacing)), 0);
      if (needed > cells) next = Math.min(next, length / (cells + 1e-6));
    }
    if (next === spacing) return { spacing, counts };
    spacing = next;
  }
}

export interface DiffuserJetsSpec {
  readonly elementId: string; readonly connectorId: string; readonly typeId: string;
  readonly manufacturer: string; readonly product: string; readonly source: string;
  readonly minM3s: number; readonly maxM3s: number;
  readonly jets: readonly {
    readonly fraction: number; readonly effectiveAreaM2: number; readonly localDirection: readonly [number,number,number];
  }[];
}
export interface DiffuserJetsResult {
  readonly refused?: string;
  readonly profile?: {
    readonly elementId: string; readonly connectorId: string; readonly manufacturer: string; readonly product: string;
    readonly source: string; readonly flowM3s: number;
    readonly jets: readonly { readonly flowM3s: number; readonly localVelocityMps: readonly number[] }[];
  };
}

export interface CompileEpJsonResult {
  readonly epJson?: Record<string, unknown>;
  readonly summary: CompileEpJsonSummary;
  readonly warnings: readonly string[];
  readonly surfaceThermalAssemblies: Readonly<Record<string, CompiledSurfaceThermalAssemblySummary>>;
  readonly buildingNorthAxisDeg: number;
}

export type { CheckCfdMeshesSpec, CheckCfdMeshesResult };

/** The hours of rooms' people, lights and equipment (`thermal.roomGainSchedule`). */
export interface RoomGainScheduleSpec {
  readonly rooms: readonly string[];
  /** An operating schedule's key, `"always_on"` for rooms that run all night, or null to follow the unit that serves them. */
  readonly schedule: string | null;
  /** Only the people, the lights or the equipment. With null they follow the room's shared hours again. Left out: the shared hours of all three. */
  readonly only?: "people" | "lighting" | "equipment";
}

export type { OccupiedAirSpeedSpec, OccupiedAirSpeedResult };

/** A ceiling return plenum over rooms on one level (`thermal.returnPlenum`). */
export interface ReturnPlenumSpec {
  /** The rooms under it, all on one level. Each takes `ceilingHeight` as its ceiling. */
  readonly rooms: readonly string[];
  /** The plenum's plan outline: the outside of the rooms it covers. */
  readonly outline: readonly PlanPoint[];
  /** Height of the ceiling above the rooms' floor. The plenum starts here. */
  readonly ceilingHeight: Measure;
  /** From the ceiling to the underside of the roof or floor above. */
  readonly depth: Measure;
  /** Room number for the plenum space, such as "PL-1". */
  readonly number: string;
  /** Default "Return plenum". */
  readonly name?: string;
  /** Rooms under it that return their air in duct instead. */
  readonly ductedRooms?: readonly string[];
  /** Percent of lighting heat carried off by return air. Omit to keep each room's setting. With its radiant and visible shares, the total must be at most 100%. */
  readonly lightingToReturnPct?: number;
}

export interface ReturnPlenumPlaced {
  readonly spaceId: string;
  /** The ceiling level it stands on: made here unless one was already at that height. */
  readonly levelId: string;
}

export interface ExportEpJsonSpec {
  /** Indoor dehumidification setpoint as a fraction (default 0.5). */
  readonly indoorRelativeHumidity?: number;
  /** Optional level id or name to export a single storey (default: whole model). */
  readonly level?: string;
  /** Optional human-readable label for the export manifest and download card. */
  readonly label?: string;
  /** Optional output file name (`.epjson` suffix appended when omitted). */
  readonly fileName?: string;
}

export interface EnergyPlusRunPeriodSpec {
  readonly beginMonth: number;
  readonly beginDay: number;
  readonly endMonth: number;
  readonly endDay: number;
}

export type { RankThermostatsSpec, RankThermostatsResult };

export interface RunEnergyPlusSpec {
  /** Optional human-readable label for the simulation run. */
  readonly label?: string;
  /** Optional weather station or EPW identifier resolved by the host/worker. */
  readonly weatherId?: string;
  /** Optional inline EPW weather file content. */
  readonly epwText?: string;
  /** When `true` (default), run design-day sizing only; set `false` for weather-file run periods. */
  readonly designDayOnly?: boolean;
  /** Optional calendar run period when running weather-file simulations. */
  readonly runPeriod?: EnergyPlusRunPeriodSpec;
  /** Optional HVAC compilation mode forwarded to the EnergyPlus host runner (`"ideal_loads" | "auto" | "detailed"`). */
  readonly hvacMode?: CompileEpJsonHvacMode;
  /** Use the same equipment-specific DOAS controls as compileEpJson. */
  readonly hvacOptions?: Pick<HvacTopologyOptions, "doasControls">;
  /** When `true`, request an annual 8,760-hr EnergyPlus RunPeriod simulation with monthly meters and summary reports. */
  readonly annual?: boolean;
  /** Optional level id or name to scope the EnergyPlus compilation. */
  readonly level?: string;
  /** Cooling indoor design setpoint in °C. */
  readonly indoorCoolingTempC?: number;
  /** Heating indoor design setpoint in °C. */
  readonly indoorHeatingTempC?: number;
  /** Indoor design relative humidity fraction in `(0, 1)`. */
  readonly indoorRelativeHumidity?: number;
  /** Room air less supply air in cooling, K. EnergyPlus sizes each room's cooling airflow with it. Omit for 12.8 °C (55 °F) supply air. */
  readonly supplyAirDeltaTC?: number;
  /** Supply air less room air in heating, K. EnergyPlus sizes each room's heating airflow with it. Omit for 40 °C (104 °F) supply air. */
  readonly supplyAirHeatingDeltaTC?: number;
  /** Envelope infiltration rate in air changes per hour (ACH). */
  readonly infiltrationAch?: number;
  /**
   * Simulate CO2, one other contaminant and each unit's outdoor airflow control, and report them by room and unit
   * (`summary.ventilation`). With `writeback`, `ventilationResult` reads them from the model. Design-day runs only.
   */
  readonly ventilation?: VentilationRunOptions;
  /**
   * Units to run the way their controls do, by mark or id, with `hvacMode: "auto"`: whole compressor stages, minimum run and
   * off times, free cooling first by default (`dehumidification_priority: "humidity"` for drying first), and subcooling or hot gas reheat called by the room's humidity. `summary.stagedUnits` has
   * the hours in each mode, starts per hour, room temperatures and humidity, unmet hours, outdoor air against the need, and
   * the hours a table was held at its edge. A room's values are over the whole day; its `occupied` has the same over the
   * hours the unit's own operating schedule runs it. With `writeback`, `stagedRunResult` reads them from the model. Design-day runs only.
   */
  readonly stagedUnits?: StagedUnitRunOptions;
  /**
   * How much heat and moisture a room holds at once, as multiples of what its air alone holds, for every room and by room
   * in `rooms`. Furniture, books and finishes store both. An ordinary run uses bare air unless this is given. A run with
   * `stagedUnits` assumes 3 for heat and 10 for moisture, the least published for furnished rooms, and says so: state your
   * own with its `source`, and compare two values, because compressor starts depend on it.
   */
  readonly roomCapacitance?: RoomCapacitanceRunOptions;
  /** Worker request timeout in milliseconds. */
  readonly timeoutMs?: number;
  /**
   * When `true`, write EnergyPlus per-space loads back to the model (`calculationMethod: "energyplus_native"`). Default `false`.
   * Only coil loads with outdoor air and a solved latent part are written; a room-only
   * or partly solved space is left as it is and listed in the summary's `writebackSkipped`.
   */
  readonly writeback?: boolean;
}

export type { OptimizePlacementSpec, OptimizePlacementResult };
const placementKeys = knownOptionKeys<OptimizePlacementSpec>({
  diffuserCount: true, minSpacingMm: true, minSensorDistanceMm: true, maxSpeedMps: true, toleranceK: true,
  maxBiasK: true, supplies: true, thermostats: true, seatIds: true, cases: true, runs: true,
});
export type { RankSupplyLayoutsSpec, RankSupplyLayoutsResult };

/** What `placeVentilationChart` draws. */
export interface VentilationChartSpec {
  readonly unit: string | { readonly id: string };
  /** `co2`: the unit's sensor against its most crowded room. `outdoor_air`: the airflow against what the rooms need. */
  readonly show: VentilationChartShows;
  /** A design day from `ventilationResult`. Absent: the one with the most CO2. */
  readonly designDay?: string;
  readonly id?: string;
  readonly title?: string;
}

export type { MotorHeatBalanceSpec, MotorHeatBalanceResult };
const motorHeatBalanceKeys = knownOptionKeys<MotorHeatBalanceSpec>({
  equipmentId: true, source: true, interval: true, shaftW: true, efficiency: true, casingTo: true, shaftTo: true, roomId: true,
});
export type { RackHeatBalanceSpec, RackHeatBalanceResult };
const rackHeatBalanceKeys = {
  input: knownOptionKeys<RackHeatBalanceSpec>({ rackId: true, source: true, interval: true, cases: true, compressorW: true, casing: true, condenserTo: true, roomId: true }),
  cases: knownOptionKeys<RackHeatBalanceSpec["cases"][number]>({ id: true, roomId: true, loadW: true }),
  casing: knownOptionKeys<NonNullable<RackHeatBalanceSpec["casing"]>>({ watts: true, roomId: true }),
};
const TRACER_PASSAGE_OPTIONS = new Set(tracerPassagesKeys);
const rankThermostatsKeys = {
  input: knownOptionKeys<RankThermostatsSpec>({ maxBiasK: true, cases: true, sites: true }),
  cases: knownOptionKeys<RankThermostatsSpec["cases"][number]>({ id: true, runId: true, occupiedC: true, weight: true }),
  sites: knownOptionKeys<RankThermostatsSpec["sites"][number]>({ id: true, xyzMm: true, blockers: true, readingsC: true }),
};
const TRACER_VOLUME_OPTIONS = new Set(tracerVolumeInputKeys);
const TRACER_SLICE_OPTIONS = new Set(tracerSliceInputKeys);
export type { HoodTracerBalanceSpec, HoodTracerBalanceResult };
const hoodTracerBalanceKeys = knownOptionKeys<HoodTracerBalanceSpec>({
  hoodId: true, applianceId: true, source: true, basis: true, interval: true, durationS: true, emittedG: true, capturedG: true, escapedG: true, initialG: true, finalG: true, toleranceG: true,
});
const VELOCITY_SLICE_OPTIONS = new Set(velocitySliceInputKeys);
const rankSupplyLayoutsKeys = {
  input: knownOptionKeys<RankSupplyLayoutsSpec>({ maxSpeedMps: true, toleranceK: true, probes: true, layouts: true }),
  probes: knownOptionKeys<RankSupplyLayoutsSpec["probes"][number]>({ id: true, caseId: true, targetC: true }),
  layouts: knownOptionKeys<RankSupplyLayoutsSpec["layouts"][number]>({
    id: true, blockers: true, diffusers: true, observations: true,
  }),
  diffusers: knownOptionKeys<RankSupplyLayoutsSpec["layouts"][number]["diffusers"][number]>({ id: true, xyzMm: true }),
  observations: knownOptionKeys<RankSupplyLayoutsSpec["layouts"][number]["observations"][string]>({
    runId: true, speedMps: true, operativeC: true,
  }),
};
const DESIGN_DAY_IMPORT_OPTIONS = new Set(designDayImportKeys);
const CFD_MESH_CHECK_OPTIONS = knownOptionKeys<CheckCfdMeshesSpec>({ limits: true, runs: true });
const OCCUPIED_AIR_SPEED_OPTIONS = knownOptionKeys<OccupiedAirSpeedSpec>({ viewId: true, runId: true, cells: true, limitMps: true });
export type { AllocateSeatingGainsSpec, AllocateSeatingGainsResult };
const allocateSeatingGainsKeys = knownOptionKeys<AllocateSeatingGainsSpec>({
  spaceId: true, interval: true, source: true, people: true, totalWPerPerson: true, sensibleWPerPerson: true, lightingW: true, areas: true,
});
const seatingAreaKeys = knownOptionKeys<AllocateSeatingGainsSpec["areas"][number]>({ id: true, people: true, lightingW: true });
const planSensorCoverageKeys = {
  input: knownOptionKeys<PlanSensorCoverageSpec>({
    maxPpmError: true, maxRhPointError: true, runIds: true, targets: true, sites: true,
  }),
  targets: knownOptionKeys<PlanSensorCoverageSpec["targets"][number]>({ id: true, samples: true }),
  sites: knownOptionKeys<PlanSensorCoverageSpec["sites"][number]>({ id: true, xyzMm: true, blockers: true, samples: true }),
};
const rankReturnSitesKeys = {
  input: knownOptionKeys<RankReturnSitesSpec>({ caseIds: true, maxImbalanceFraction: true, minimumEffectiveness: true, sites: true }),
  sites: knownOptionKeys<RankReturnSitesSpec["sites"][number]>({ id: true, xyzMm: true, blockers: true, cases: true }),
  cases: knownOptionKeys<RankReturnSitesSpec["sites"][number]["cases"][string]>({
    runId: true, supplyM3s: true, supplyPpm: true, occupiedPpm: true, outlets: true,
  }),
  outlets: knownOptionKeys<RankReturnSitesSpec["sites"][number]["cases"][string]["outlets"][number]>({ flowM3s: true, ppm: true }),
};
const STAGED_CHART_OPTIONS = knownOptionKeys<StagedRunChartSpec>({ unit: true, show: true, designDay: true, id: true, title: true });

/** What `placeStagedRunChart` draws. */
export interface StagedRunChartSpec {
  readonly unit: string | { readonly id: string };
  /** `modes`: the minutes of each hour in each mode. `temperature` or `humidity`: its control room's. */
  readonly show: StagedUnitChartShows;
  /** A design day from `stagedRunResult`. Absent: the one with the most compressor hours. */
  readonly designDay?: string;
  readonly id?: string;
  readonly title?: string;
}

/** The model compiled, with missing or unusable run inputs refused in the kit's own words. */
function compileOrRefuse(where: string, model: ModelState, options: EpJsonCompileOptions): EpJsonCompileResult {
  try {
    return compileModelToEpJson(model, options);
  } catch (error) {
    if (error instanceof RunInputRefusal) throw new ScriptRunError(`${where}: ${error.message}`);
    throw error;
  }
}

/** The saved EnergyPlus result of one packaged unit. */
export interface UnitAirStatesSummary {
  /** `out_of_date`: the unit, a room or another input changed after the run. `not_simulated`: no result is saved. */
  readonly status: AnalysisResultStatus | "not_simulated";
  /** Engine, version, date and who ran it. */
  readonly run: string | null;
  /** The air leaving each section, and the coil and fan duty, by mode, in SI units. A `null` value gives its `reason`. */
  readonly values: readonly AnalysisValue[];
  /** The EnergyPlus object behind each section. A null `sectionId` is about the whole unit. */
  readonly parts: readonly AnalysisPart[];
  /** The timestep read for each mode, where the part and the simulation differ, and what is not simulated. */
  readonly notes: readonly string[];
}

export interface WeatherStationDescriptor {
  readonly ref: string;
  readonly climateZone: string;
  readonly city: string;
  readonly region: string;
  readonly wmoStation: string;
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
}

export type { RankReturnSitesSpec, RankReturnSitesResult };

export interface ApplyScenarioResult {
  readonly scenarioId: string;
  readonly label: string;
  readonly appliedSteps: number;
}

export type { PlanSensorCoverageSpec, PlanSensorCoverageResult };

export interface UpsertScheduleResult {
  readonly key: string;
  readonly name: string;
}

export interface UpsertCurveResult {
  readonly key: string;
  readonly name?: string;
  readonly kind: PerformanceCurve["kind"];
}

export interface PerformanceScheduleSummary {
  readonly key: string;
  readonly name: string;
  readonly valueType: OperatingSchedule["valueType"];
  readonly unit?: string;
  readonly ruleCount: number;
  readonly schedule: OperatingSchedule;
}

export interface PerformanceCurveSummary {
  readonly key: string;
  readonly name?: string;
  readonly kind: PerformanceCurve["kind"];
  readonly dependentVar: string;
  readonly curve: PerformanceCurve;
}

export interface PerformanceDataSummary {
  readonly schedules: readonly PerformanceScheduleSummary[];
  readonly curves: readonly PerformanceCurveSummary[];
}

function resolveLevelIdInModel(model: ModelState, ref: string, helper: string): ElementId {
  const wanted = ref.trim();
  if (!wanted) throw new ScriptRunError(`${helper}: level must be a non-empty level id or name.`);
  const direct = model.elements[wanted];
  if (direct?.kind === "level") return direct.id;
  const lower = wanted.toLowerCase();
  for (const el of Object.values(model.elements)) {
    if (el.kind === "level" && el.name.trim().toLowerCase() === lower) {
      return el.id;
    }
  }
  throw new ScriptRunError(`${helper}: level "${ref}" was not found in the working model.`);
}

function assertFiniteOptional(value: number | undefined, field: string, opts?: { readonly min?: number; readonly max?: number; readonly exclusiveMin?: number; readonly exclusiveMax?: number }): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ScriptRunError(`thermal.runEnergyPlus: ${field} must be a finite number.`);
  }
  if (opts?.min !== undefined && value < opts.min) {
    throw new ScriptRunError(`thermal.runEnergyPlus: ${field} must be >= ${opts.min} (got ${value}).`);
  }
  if (opts?.max !== undefined && value > opts.max) {
    throw new ScriptRunError(`thermal.runEnergyPlus: ${field} must be <= ${opts.max} (got ${value}).`);
  }
  if (opts?.exclusiveMin !== undefined && !(value > opts.exclusiveMin)) {
    throw new ScriptRunError(`thermal.runEnergyPlus: ${field} must be > ${opts.exclusiveMin} (got ${value}).`);
  }
  if (opts?.exclusiveMax !== undefined && !(value < opts.exclusiveMax)) {
    throw new ScriptRunError(`thermal.runEnergyPlus: ${field} must be < ${opts.exclusiveMax} (got ${value}).`);
  }
}

function validateRunPeriod(period: EnergyPlusRunPeriodSpec | undefined): EnergyPlusRunPeriodSpec | undefined {
  if (!period) return undefined;
  const checkInt = (v: number, name: string, min: number, max: number): number => {
    if (!Number.isInteger(v) || v < min || v > max) {
      throw new ScriptRunError(`thermal.runEnergyPlus: runPeriod.${name} must be an integer between ${min} and ${max} (got ${v}).`);
    }
    return v;
  };
  return {
    beginMonth: checkInt(period.beginMonth, "beginMonth", 1, 12),
    beginDay: checkInt(period.beginDay, "beginDay", 1, 31),
    endMonth: checkInt(period.endMonth, "endMonth", 1, 12),
    endDay: checkInt(period.endDay, "endDay", 1, 31),
  };
}

function validateOptionalMonthDay(value: number | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ScriptRunError(`thermal.compileEpJson: annual.${name} must be an integer between ${min} and ${max} (got ${value}).`);
  }
  return value;
}

interface ResolvedAnnualCompile {
  readonly options: AnnualRunPeriodOptions;
  readonly weather: { readonly ref: string; readonly climateZone: string; readonly chosenBy: "weatherRef" | "site" };
  readonly warning: string;
}

function resolveAnnualCompileOptions(model: ModelState, annual: CompileEpJsonSpec["annual"]): ResolvedAnnualCompile | undefined {
  if (!annual) return undefined;
  const spec: CompileEpJsonAnnualSpec = annual === true ? {} : annual;
  const explicit = spec.weatherRef !== undefined;
  const selection = resolveAnnualStarterWeather(model, spec.weatherRef !== undefined ? { key: "annual.weatherRef", ref: spec.weatherRef } : undefined);
  if (!selection) {
    throw new ScriptRunError(explicit
      ? `thermal.compileEpJson: unknown built-in weather station or climate zone "${spec.weatherRef}". Call thermal.listWeatherStations() for available starter stations.`
      : "thermal.compileEpJson: failed to resolve a built-in starter weather station.");
  }
  const { station, warning } = selection;
  const chosenBy = explicit ? "weatherRef" : "site";
  const weather = synthesizeClimateZoneEpw(station);
  const beginMonth = validateOptionalMonthDay(spec.beginMonth, "beginMonth", 1, 12);
  const beginDay = validateOptionalMonthDay(spec.beginDay, "beginDay", 1, 31);
  const endMonth = validateOptionalMonthDay(spec.endMonth, "endMonth", 1, 12);
  const endDay = validateOptionalMonthDay(spec.endDay, "endDay", 1, 31);

  return {
    options: {
      weather,
      ...(beginMonth !== undefined ? { beginMonth } : {}),
      ...(beginDay !== undefined ? { beginDay } : {}),
      ...(endMonth !== undefined ? { endMonth } : {}),
      ...(endDay !== undefined ? { endDay } : {}),
    },
    weather: { ref: station.ref, climateZone: station.climateZone, chosenBy },
    warning,
  };
}

function ensureEpJsonFileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "model.epjson";
  return trimmed.toLowerCase().endsWith(".epjson") ? trimmed : `${trimmed}.epjson`;
}

export interface EnergyPerformanceOptions {
  readonly scenario?: ScenarioOverlay;
  readonly meterCsv?: string;
}
const performanceKeys = knownOptionKeys<EnergyPerformanceOptions>({ scenario: true, meterCsv: true });

const pvBatteryHeatPumpKeys = knownOptionKeys<PvBatteryHeatPumpOptions>({
  weatherRef: true,
  epwText: true,
  weather: true,
  latitudeDeg: true,
  longitudeDeg: true,
  timeZoneOffsetHours: true,
  trueNorthDeg: true,
  energyPlus: true,
  pv: true,
  heatPump: true,
  battery: true,
  tariff: true,
  economics: true,
  includeHourlySeries: true,
});

const compareEnergySystemsKeys = knownOptionKeys<CompareEnergySystemScenariosOptions>({
  weatherRef: true,
  epwText: true,
  weather: true,
  latitudeDeg: true,
  longitudeDeg: true,
  timeZoneOffsetHours: true,
  trueNorthDeg: true,
  energyPlus: true,
  pv: true,
  heatPump: true,
  battery: true,
  tariff: true,
  economics: true,
  includeHourlySeries: true,
  scenarios: true,
});

const optimizePvBatteryKeys = knownOptionKeys<OptimizePvBatteryOptions>({
  weatherRef: true,
  epwText: true,
  weather: true,
  latitudeDeg: true,
  longitudeDeg: true,
  timeZoneOffsetHours: true,
  trueNorthDeg: true,
  energyPlus: true,
  pv: true,
  heatPump: true,
  battery: true,
  tariff: true,
  economics: true,
  pvSizesKw: true,
  batterySizesKwh: true,
  strategies: true,
  heatPumpOptions: true,
  objective: true,
  maxNetCapex: true,
  maxSimplePaybackYears: true,
});

const pvBenchmarkKeys = knownOptionKeys<PvBenchmarkSpec>({
  latitudeDeg: true,
  longitudeDeg: true,
  timeZoneOffsetHours: true,
  trueNorthDeg: true,
  weather: true,
  arrays: true,
  electricLoadKw: true,
  heatingThermalKw: true,
  coolingThermalKw: true,
  dhwThermalKw: true,
  heatPump: true,
  battery: true,
  tariff: true,
  economics: true,
  windCooling: true,
  includeHourlySeries: true,
});

function planExchange(ctx: ScriptContext, spec: RoomExchangeSpec, interzone: boolean, fitPlayback = false): RoomExchangePlan {
  assertKnownOptions(spec, roomExchangeOptions, "thermal.planRoomExchange");
  let maxCellM = spec.maxCellM;
  const { spaceId, caseId, start, intervals, substeps, withModelHVAC, withRadiation, withOpenings, withLiveJets } = spec;
  if (withModelHVAC !== undefined && typeof withModelHVAC !== "boolean") {
    return { refused: "Choose whether to read HVAC from the model." };
  }
  if (spec.adaptiveTimeStep !== undefined && typeof spec.adaptiveTimeStep !== "boolean") {
    return { refused: "Choose fixed or adaptive air steps." };
  }
  const { withTurbulence, withHumidity, withSolar } = spec;
  const advanced = withTurbulence || withHumidity || withSolar;
  if ([withTurbulence, withHumidity, withSolar].some(flag => flag !== undefined && typeof flag !== "boolean") ||
      (spec.withAirLoops !== undefined && typeof spec.withAirLoops !== "boolean") ||
      (advanced && (!withModelHVAC || spec.withAirLoops === false || withLiveJets || withRadiation || spec.adaptiveTimeStep === false))) {
    return { refused: "Use detailed BIM air loops and adaptive time steps for turbulence, humidity or solar effects. Review measured jets and radiant probes separately." };
  }
  if (withModelHVAC && start + intervals > 1440) return { refused: "Keep the study within one day of the reviewed weather or design conditions." };
  let withAirLoops = advanced ? true : spec.withAirLoops;
  if (withAirLoops !== undefined && (typeof withAirLoops !== "boolean" || (withAirLoops && !withModelHVAC))) {
    return { refused: "Use modeled HVAC inputs for live air loops." };
  }
  const adaptiveTimeStep = spec.adaptiveTimeStep ?? withModelHVAC;
  const withTerminals = spec.withTerminals ?? withModelHVAC;
  const withModelTerminals = spec.withModelTerminals ?? withModelHVAC;
  if (withModelHVAC && (!withTerminals || !withModelTerminals)) {
    return { refused: "Keep model terminals enabled when deriving HVAC." };
  }
  let modelId: string | undefined;
  let withOutdoorAir = spec.withOutdoorAir;
  if (withModelTerminals !== undefined && (typeof withModelTerminals !== "boolean" || (withModelTerminals && withTerminals !== true))) {
    return { refused: "Enable terminals to request automatic model mapping." };
  }
  if (withOutdoorAir !== undefined && (typeof withOutdoorAir !== "boolean" || (withOutdoorAir && withTerminals !== true))) {
    return { refused: "Request mixed outdoor air only with a live terminal case." };
  }
  if (withOpenings !== undefined && (typeof withOpenings !== "boolean" ||
      (withOpenings && (withLiveJets || withRadiation)))) {
    return { refused: "Use scheduled openings alone or with balanced terminals, including mixed outdoor air. Separate jets and radiant cases." };
  }
  if (withLiveJets !== undefined && (typeof withLiveJets !== "boolean" || (withLiveJets && withTerminals !== true))) {
    return { refused: "Request live diffuser jets only with a terminal case." };
  }
  if (withRadiation !== undefined && typeof withRadiation !== "boolean") {
    return { refused: "Choose whether to request radiant and operative temperatures." };
  }
  if (withTerminals !== undefined && typeof withTerminals !== "boolean") {
    return { refused: "Choose a sealed room or a host case with balanced terminals." };
  }
  if (![spaceId, caseId].every(id => typeof id === "string" && id.length > 0 && id.length <= 256 && id === id.trim()) ||
      !Number.isFinite(maxCellM) || maxCellM <= 0 || !Number.isInteger(start) || start < 0 || start >= 1440 ||
      !Number.isInteger(intervals) || intervals < 1 || intervals > 48 ||
      !Number.isInteger(substeps) || substeps < 1 || substeps > 1000) {
    return { refused: "Specify a room, thermal case, positive cell size, start index 0–1439, 1–48 intervals and 1–1000 substeps." };
  }
  if (ctx.model.find(spaceId)?.kind !== "space") {
    return { refused: "Select a space in this model and supply its space ID." };
  }
  const { mesh, refused, openingMotion, openingCutsM } = ctx.read<RoomMeshResult>("mechanical.room-mesh", { spaceId, maxCellM, maxCells: ROOM_EXCHANGE_CELL_LIMIT });
  if (!mesh) return { refused: refused ?? "Check the analytical room shell." };
  if (interzone && mesh.domain) return { refused: "Study irregular or obstructed rooms separately before planning an interzone loop." };
  if (mesh.domain && (withRadiation || withLiveJets)) {
    return { refused: "Review radiation and measured jets separately from fitted rooms." };
  }
  if (mesh.domain && (withOpenings || openingMotion?.length)) {
    if (!withOpenings || !withModelHVAC || withAirLoops === false) {
      return { refused: "Use the modeled air loops and schedule all doors and windows in this fitted room." };
    }
    // Even a single supply pair needs the compiled air loop for a fitted
    // opening study. Never fall back to prescribed or ideal-loads ports.
    withAirLoops = true;
  }
  let coreCounts = mesh.domain ? domainCounts(mesh.domain.cutsM, maxCellM) : mesh.counts;
  if (withModelTerminals) {
    const terminals = thermal.roomTerminals(ctx, { spaceId });
    if (!terminals.mapping || terminals.mapping.issues.length) {
      return { refused: terminals.refused ?? terminals.mapping?.issues.join(" ") ?? "Check the terminal mapping." };
    }
    if (withModelHVAC) {
      const { hvac, mapping } = terminals;
      if (!hvac || hvac.issues.length || !hvac.modelTerminals?.length || mapping.revision !== ctx.model.revision || mapping.spaceId !== spaceId || !hvac.modelId) {
        return { refused: hvac?.issues.join(" ") || "Refresh the saved model and review the HVAC input sources." };
      }
      const hasBox = hvac.sources.some(s => s.vavId);
      const multiple = mapping.faces.length > 2 && hvac.sources.some(s => s.handlerId);
      if ((hasBox || multiple) && withAirLoops === false) {
        return { refused: "Keep the modeled VAV and multi-terminal paths in the live study." };
      }
      withAirLoops ??= hasBox || multiple;
      if (withAirLoops) {
        if (withLiveJets || withOutdoorAir === false || withRadiation) {
          return { refused: "Use the modeled outdoor air controls and review jet and radiation cases separately." };
        }
        if (withOpenings && (!openingMotion?.length || openingMotion.length > 12 || !openingCutsM)) {
          return { refused: "Use one to twelve distinct rectangular doors or windows on vertical walls with known reservoirs. Review their pressure schedules." };
        }
        const flows = new Map<string,number>();
        for (const f of mapping.faces) {
          const source = hvac.sources.find(s => s.id === f.id);
          if (!source?.handlerId || f.kind === "exhaust") {
            return { refused: "Connect each supply and return to one air handler. Separate exhaust from this study." };
          }
          flows.set(source.handlerId, (flows.get(source.handlerId) ?? 0) + (f.kind === "return" ? -1 : 1) * f.flowM3s);
        }
        if (!flows.size || flows.size > 4 || [...flows.values()].some(q => Math.abs(q) > 1e-10)) {
          return { refused: "Balance the room supply and return on each of up to four serving air handlers." };
        }
        withOutdoorAir = true;
      }
      const fit = terminalSpacing(mesh.dimensionsM, maxCellM, mapping.faces, hvac.modelTerminals, mesh.domain?.cutsM,
        withOpenings && withAirLoops ? openingCutsM : undefined);
      if (!fit) return { refused: "Review terminal edges, opening heights and the refined room cell budget." };
      maxCellM = fit.spacing;
      coreCounts = fit.counts;
      modelId = hvac.modelId;
      const [width, depth] = mesh.dimensionsM;
      if (width === undefined || depth === undefined) return { refused: "Check the room floor dimensions." };
      const outline = mesh.domain?.footprintM;
      const area = outline ? Math.abs(outline.reduce((sum, [x, y], i) => {
        const next = outline[(i + 1) % outline.length];
        return next ? sum + x * next[1] - y * next[0] : sum;
      }, 0)) / 2 : width * depth;
      const rate = onWorkingIfAny(ctx, model => roomIntake(model, spaceId, area));
      const intake = (rate?.m3PerS ?? 0) > 0 || hvac.sources.some(source => (source.outdoorM3s ?? 0) > 0);
      if (intake && withOutdoorAir === false) return { refused: "Keep the connected outdoor air intake in this study." };
      withOutdoorAir ??= intake;
    }
  }
  const { originM, dimensionsM } = mesh;
  // Report the largest grid in the host's 4-layer / 6-layer comparison.
  const grid = roomExchangeGrid(dimensionsM, coreCounts, 6);
  if ("refused" in grid) return grid;
  const { counts, cells } = grid;
  const playbackFrames = fitPlayback
    ? [4, 2, 1].find(n => !("refused" in roomPlaybackBudget(cells, intervals, substeps, n)))
    : spec.playbackFrames;
  if (fitPlayback && !playbackFrames) return { refused: "Shorten the window to keep one frame per minute within the playback budget." };
  if (playbackFrames !== undefined) {
    const budget = roomPlaybackBudget(cells, intervals, substeps, playbackFrames);
    if ("refused" in budget) return budget;
  }
  return { status: "review", spec: { spaceId, caseId, maxCellM, start, intervals, substeps,
      ...(withTurbulence && { withTurbulence }), ...(withHumidity && { withHumidity }), ...(withSolar && { withSolar }), ...(adaptiveTimeStep && { adaptiveTimeStep }), ...(withTerminals && { withTerminals }), ...(withModelTerminals && { withModelTerminals }), ...(withModelHVAC && { withModelHVAC }), ...(withAirLoops && { withAirLoops }), ...(withRadiation && { withRadiation }), ...(withOutdoorAir && { withOutdoorAir }), ...(withOpenings && { withOpenings }), ...(playbackFrames && { playbackFrames }), ...(withLiveJets && { withLiveJets }) },
    revision: ctx.model.revision, ...(modelId && { modelId }), originM, dimensionsM, counts, cells,
    review: [mesh.domain
      ? "Review the room footprint and " + mesh.domain.obstructions.length + " fixed insulated obstructions. Counts bound the grid before removing solids and exterior cells. Compare four and six outer wall layers and twice the air steps."
      : "Counts include six layers per wall. Compare four layers, six layers and twice the air steps.",
      ...(adaptiveTimeStep ? ["Review adaptive air steps and retries. Keep the EnergyPlus clock and playback times. Reject any run exceeding the Courant limit or approved budget."] : []),
      withOpenings
        ? mesh.domain
          ? "Match every wall to its thermal surface. Check jamb positions, opening heights and obstructions. Exclude duplicate infiltration loads."
          : "Use six opaque thermal faces. Verify the opening airflow approximation and exclude other infiltration or ventilation loads."
        : mesh.domain ? "Match each floor, roof and wall to its EnergyPlus surface. Confirm the net air volume and occupied points."
        : "Match all six opaque faces and the zone clock to the selected thermal case.",
      withTerminals
        ? "Verify terminal IDs, locations, supply temperatures, balanced return and exhaust flows in the trusted case."
        : withOpenings ? "Verify reservoir air temperatures and wind or stack pressure. No mechanical terminals."
        : "Confirm a closed, passive room and uniform sensible gains. Exclude openings, HVAC and moisture.",
      withRadiation
        ? "Review grid or seat locations, six opaque face temperatures and clothing surface temperature. Exclude direct sun and obstructions."
        : "Check the occupied-zone grid or seat locations with the operator. Samples report air temperature and velocity only.",
      ...(withAirLoops ? ["Check each serving air handler, VAV box and return path. Confirm terminal design shares, outdoor air controls and reheat before the host runs the detailed system."] : []),
      ...(withModelHVAC ? ["Review the model-derived terminal openings, airflow, supply temperatures, equipment sources and thermal case." +
        (maxCellM < spec.maxCellM ? " The plan refines the grid to fit terminal edges." : "")] : withModelTerminals ? ["Compare mapped plates and neck flows with the effective openings in the protected case."] : []),
      ...(withOutdoorAir ? [withAirLoops && withOpenings
        ? "Run scheduled doors and windows on the same clock as the air loops. Check opening heat separately from the intake. Count outdoor air only once."
        : "Review the outdoor node, outdoor air schedule, mixed supply and relief path. Count outdoor air only once."] : []),
      ...(withOpenings ? ["Review all door and window IDs, free-area fractions, discharge coefficients, weather and adjacent pressures at each interval."] : []),
      ...(withOpenings && playbackFrames && openingMotion?.length ? [
        (withAirLoops ? "Check travel for each active opening. Keep fixed panes closed. " :
          "Review mechanical travel separately from free area. Openings without travel stay still. ") +
        openingMotion.map(p => p.elementId + " (" + (p.operation ?? "fixed or missing motion") + ")").join(", ").slice(0,420),
      ] : []),
      ...(playbackFrames ? ["For 3D playback in Thermal and Loads review publication with the operator. Confirm the field export, sample interval and review scope. The offline report contains project geometry and cannot be revoked after export."] : []),
      ...(withLiveJets ? ["Review the HVAC node pair, diffuser connector, measured operating points and allowed flow range."] : []),
      (advanced ? "Check the one-minute clock, turbulence assumptions, zone moisture sources and glazing for the requested physics. " : "") +
      "Review the host limits and case fingerprint before starting. Keep failed trials out of design results."],
  };
}

export const thermal = {
  /**
   * Simulate integrated rooftop PV generation, building electricity demand,
   * outdoor-temperature-dependent heat pump electric coupling, and battery storage
   * dispatch on a shared hourly timeline. Reuses model roof geometry, 3D shading,
   * site weather/EPW, and analytical or EnergyPlus hourly outputs. Read-only.
   */
  pvBatteryHeatPump(ctx: ScriptContext, options: PvBatteryHeatPumpOptions = {}): PvBatteryHeatPumpResult {
    const helper = "thermal.pvBatteryHeatPump";
    assertKnownOptions(options, pvBatteryHeatPumpKeys, helper);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return simulatePvBatteryHeatPump(model, options);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : "Check PV, battery, heat pump, and weather inputs."}`);
      }
    });
  },

  /**
   * Compare energy system configurations (default: Baseline, PV Only, PV + Heat Pump,
   * PV + Heat Pump + Battery) on one shared hourly timeline for self-consumption,
   * self-sufficiency, grid import/export, Year 1 tariff bill, and lifetime NPV cost.
   */
  compareEnergySystems(ctx: ScriptContext, options: CompareEnergySystemScenariosOptions = {}): EnergySystemScenarioComparison {
    const helper = "thermal.compareEnergySystems";
    assertKnownOptions(options, compareEnergySystemsKeys, helper);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return compareEnergySystemScenarios(model, options);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : "Check scenario, tariff, and weather inputs."}`);
      }
    });
  },

  /**
   * Sweep PV capacity, battery storage size, dispatch strategy (`self_consumption`,
   * `tou_arbitrage`, `peak_shaving`), and heat pump options to recommend the optimal
   * system under configurable tariffs, lifetime economics, and optional budget/payback bounds.
   */
  optimizePvBattery(ctx: ScriptContext, options: OptimizePvBatteryOptions = {}): PvBatteryOptimizationResult {
    const helper = "thermal.optimizePvBattery";
    assertKnownOptions(options, optimizePvBatteryKeys, helper);
    return onCompleteWorking(ctx, helper, (model) => {
      try {
        return optimizePvBatterySystem(model, options);
      } catch (error) {
        throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : "Check optimization sweep inputs."}`);
      }
    });
  },

  /**
   * Pure deterministic PV generation, heat pump COP coupling, battery dispatch,
   * and exact hourly energy-balance benchmark requiring no model context.
   */
  pvGenerationBenchmark(spec: PvBenchmarkSpec): PvBatteryHeatPumpResult {
    const helper = "thermal.pvGenerationBenchmark";
    assertKnownOptions(spec, pvBenchmarkKeys, helper);
    try {
      return pvGenerationBenchmark(spec);
    } catch (error) {
      throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : "Check benchmark inputs."}`);
    }
  },

  /** Annual client report from the whole model, a design option or a verified EnergyPlus meter file. */
  energyPerformance(ctx: ScriptContext, options: EnergyPerformanceOptions = {}): EnergyPerformance {
    const helper = "thermal.energyPerformance";
    assertKnownOptions(options, performanceKeys, helper);
    return onCompleteWorking(ctx, helper, model => {
      const report = compareScenarios(model, options.scenario ? [options.scenario] : []);
      return energyPerformance(report, report.scenarios[0], options.meterCsv);
    });
  },

  /** Plan multi-zone CFD for two to four separated rooms. Each return feeds the next supply in a closed loop. The host checks weather, flow and export identity before one human review of the full route. */
  planInterzoneExchange(ctx: ScriptContext, spec: InterzoneSpec): InterzonePlan {
    assertKnownOptions(spec, interzoneOptions, "thermal.planInterzoneExchange");
    const { rooms, start, intervals, substeps, maxCellM } = spec;
    if (!Array.isArray(rooms) || rooms.length < 2 || rooms.length > 4) {
      return { refused: "Select two to four distinct rooms in return-to-supply order." };
    }
    const plans: Exclude<RoomExchangePlan, { readonly refused: string }>[] = [];
    for (const room of spec.rooms) {
      if (!room || plans.some(p => p.spec.spaceId === room.spaceId)) return { refused: "Select distinct rooms." };
      assertKnownOptions(room, interzoneRoom, "thermal.planInterzoneExchange.rooms");
      const next = planExchange(ctx, { spaceId: room.spaceId, caseId: room.caseId,
        start, intervals, substeps, maxCellM, withTerminals: true }, true);
      if ("refused" in next) return next;
      for (const previous of plans) {
        if (!roomBoxesSeparated(previous, next)) {
          return { refused: "Separate the rooms without shared partitions." };
        }
      }
      plans.push({ ...next, review: [...next.review, "Confirm the directed loop. Each return feeds the next supply and the last feeds the first."] });
    }
    return { status: "review", plans };
  },

  /** Propose an in-app CFD run for one saved BIM room. Choose start and intervals for 1–48 consecutive minutes. Request withTurbulence, withHumidity or withSolar for detailed HVAC. Review zone humidity, glazing assumptions and estimated turbulence separately from spatial temperature and velocity. Share editorFragment on the current model link. Opening the link selects the room in Thermal and Loads. The operator checks the selected zone and air step limits before execution. Review measured Courant numbers, mesh and time sensitivity and mean air differences before deciding whether to publish. Numerical qualification alone does not establish design accuracy. */
  proposeRoomStudy(ctx: ScriptContext, spec: RoomStudySpec): RoomStudyProposal {
    const helper = "thermal.proposeRoomStudy";
    assertKnownOptions(spec, studyOptions, helper);
    return onCompleteWorking(ctx, helper, (model, touched) => {
      const { spaceId } = spec;
      if (touched.length || model.revision !== ctx.model.revision) return { refused: "Save the current edits before planning a study." };
      if (typeof spaceId !== "string" || !spaceId.trim() || spaceId !== spaceId.trim() ||
          spaceId.length > 256 || ctx.model.find(spaceId)?.kind !== "space") {
        return { refused: "Choose a space in the saved model." };
      }
      const { modelId, revision } = model;
      const { start = 0, intervals = 2, withTurbulence = false, withHumidity = false, withSolar = false } = spec;
      if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(intervals) || intervals < 1 ||
          intervals > 48 || start + intervals > 1440 ||
          [withTurbulence, withHumidity, withSolar].some(flag => typeof flag !== "boolean")) {
        return { refused: "Request 1–48 consecutive minutes within a day and select the physics with boolean flags." };
      }
      const study = { start, intervals, withTurbulence, withHumidity, withSolar };
      const intent = { modelId, revision, spaceId,
        ...((start !== 0 || intervals !== 2 || withTurbulence || withHumidity || withSolar) && { study }) };
      const mesh = thermal.roomMesh(ctx, { spaceId, maxCellM: 0.5, maxCells: ROOM_EXCHANGE_CELL_LIMIT });
      // Fit playback to the dense mesh budget without dropping simulation minutes.
      const request = { ...study, spaceId, caseId: spaceId, maxCellM: 0.5, substeps: 600,
        withModelHVAC: true, withOpenings: Boolean(mesh.openingMotion?.length) };
      const plan = planExchange(ctx, request, false, true);
      // Navigation carries no script, solver input, credentials or approval.
      return { ...intent, editorFragment: "#room-study=" + encodeURIComponent(JSON.stringify(intent)), plan };
    });
  },

  /** Prepare a read-only EnergyPlus and OpenFOAM two-way coupling request. Combine withOpenings and withAirLoops under model HVAC for simultaneous doors, windows and native VAV operation. The operator reviews travel, pressure and free area on the shared clock. For angled or obstructed rooms, check both jambs, the clear width along each wall and the connected air volume. Set adaptiveTimeStep to allow bounded Courant-based air step refinement while preserving the zone clock. It defaults on for BIM HVAC. Set withAirLoops with model HVAC for live air handlers and VAV reheat. Multi-terminal systems with equipment links and VAV paths select this automatically. Set withModelHVAC to derive the case from the active model and review mapped HVAC values. Use withTerminals for a separately prepared host case. Add withModelTerminals to derive the ports from placed terminals. Review occupied-zone air temperature and velocity sample locations with the operator before approving the mesh and solver run. Set withRadiation for reviewed mean radiant and operative temperatures. Use withLiveJets with terminals for variable-flow diffuser studies. Request playbackFrames per interval for a reviewed, project-specific temperature and velocity section. Set withOpenings to study pressure-driven windows and doors with passive, prescribed or live mixed-air ventilation. With playbackFrames, review modeled opening motion and gaps. The temperature cloud animates doors and windows from operator-approved travel. Set withOutdoorAir with terminals for a live outdoor-air system. */
  planRoomExchange(ctx: ScriptContext, spec: RoomExchangeSpec): RoomExchangePlan {
    return planExchange(ctx, spec, false);
  },

  /** Inspect a room CFD mesh with angled walls, L-shaped footprints, furniture and internal obstructions. Review local metre coordinates and element IDs. Only unobstructed boxes provide a benchmark blockMeshDict. */
  roomMesh(ctx: ScriptContext, spec: RoomMeshSpec): RoomMeshResult {
    assertKnownOptions(spec, roomMeshOptions, "thermal.roomMesh");
    return ctx.read<RoomMeshResult>("mechanical.room-mesh", spec);
  },

  /**
   * Draws a ceiling return plenum over rooms: a space on a ceiling level, with
   * the role `"plenum"`. Check the compiled return path separately from
   * outdoor air. EnergyPlus reports the sensible change to the outlet as
   * `heatPickupW`. For a separate selection at the same hour, pass only
   * verified recirculated gain as `plenumHeat: units.of("thermal_power", watts, "W")`.
   * Do not count lighting twice or add a pickup to an existing coil result.
   * Read all elements (`reads: { all: true }`).
   */
  returnPlenum(ctx: ScriptContext, spec: ReturnPlenumSpec): ReturnPlenumPlaced {
    const what = "thermal.returnPlenum";
    const pct = spec.lightingToReturnPct;
    if (pct !== undefined && !(Number.isFinite(pct) && pct >= 0 && pct <= 100)) throw new ScriptRunError(`${what}: lightingToReturnPct is a percent from 0 to 100, such as 30.`);
    if (spec.ceilingHeight.kind !== "length" || spec.depth.kind !== "length") throw new ScriptRunError(`${what}: ceilingHeight and depth are lengths, such as units.ft(9).`);
    const ceilingMm = measureIn(spec.ceilingHeight, "mm");
    if (!(ceilingMm > 0) || !(measureIn(spec.depth, "mm") > 0)) throw new ScriptRunError(`${what}: ceilingHeight and depth must both be more than zero.`);
    if (new Set(spec.rooms).size !== spec.rooms.length) throw new ScriptRunError(`${what}: list each room only once.`);
    const stray = (spec.ductedRooms ?? []).filter((id) => !spec.rooms.includes(id));
    if (stray.length > 0) throw new ScriptRunError(`${what}: ${stray.join(", ")} is in ductedRooms but not in rooms.`);
    const { floor, ceiling } = onWorking(ctx, what, (model) => {
      const levels = spec.rooms.map((id) => {
        const room = model.elements[asElementId(id)];
        if (room?.kind !== "space") throw new ScriptRunError(`${what}: "${id}" isn't a room this script read or made.`);
        if (spaceRoleOf(room) === "plenum") throw new ScriptRunError(`${what}: "${id}" is already a plenum. Name a room below it.`);
        if (pct !== undefined) {
          // Check the complete lighting split before changing any of the rooms or drawing the plenum.
          const { lightingToReturnPct, lightingRadiantPct, lightingVisiblePct } = SPACE_GAIN_PARAM;
          const [problem] = resolveRoomGainInputs({
            [lightingToReturnPct]: pct,
            [lightingRadiantPct]: room.values?.[lightingRadiantPct],
            [lightingVisiblePct]: room.values?.[lightingVisiblePct],
          }, undefined).problems;
          if (problem) throw new ScriptRunError(`${what}: check room "${id}". Its return, radiant and visible lighting shares must each be from 0 to 100% and total at most 100%.`);
        }
        const on = room.levelId ? model.elements[room.levelId] : undefined;
        if (on?.kind !== "level") throw new ScriptRunError(`${what}: room "${id}" is on no level.`);
        return on;
      });
      const [first] = levels;
      if (!first) throw new ScriptRunError(`${what}: name at least one room.`);
      if (levels.some((l) => l.id !== first.id)) throw new ScriptRunError(`${what}: the rooms are on more than one level. Draw one plenum for each level.`);
      const top = first.elevationMm + ceilingMm;
      return { floor: first, ceiling: elementsOfKind(model.elements, "level").find((l) => Math.abs(l.elevationMm - top) < 1)?.id };
    });
    const levelId = ceiling ?? building.level(ctx, { name: `${floor.name} ceiling`, elevation: units.mm(floor.elevationMm + ceilingMm), buildingStory: false });
    for (const id of spec.rooms) building.editSpace(ctx, id, { ceilingHeight: spec.ceilingHeight });
    const spaceId = building.space(ctx, { level: levelId, number: spec.number, name: spec.name ?? "Return plenum", outline: spec.outline, ceilingHeight: spec.depth });
    ctx.edit({ type: "set_element_values", elementIds: [asElementId(spaceId)], values: { [SPACE_ROLE_KEY]: "plenum" } });
    if (spec.ductedRooms?.length) ctx.edit({ type: "set_element_values", elementIds: spec.ductedRooms.map(asElementId), values: { [RETURN_AIR_PATH_PARAM]: "ducted" } });
    if (pct !== undefined) ctx.edit({ type: "set_element_values", elementIds: spec.rooms.map(asElementId), values: { [SPACE_THERMAL_PARAM.lightingToReturnPct]: pct } });
    return { spaceId, levelId };
  },
  /** Read a single EnergyPlus ESO timestep for named supply nodes and inside faces. Produce room patch temperatures in K and airflow in m³/s using the supplied density. Review the mapping before solving. */
  mapRoomBoundaries(spec: MapRoomBoundariesSpec): MapRoomBoundariesResult {
    return mapRoomBoundaries(spec);
  },

  /**
   * Sets when rooms' people, lights and equipment run on a cooling design day
   * and in a weather-file run. Rooms without a setting follow the operating schedule of the unit their
   * zone names. Use `"always_on"` for a server room, and `only` for the hours of
   * one of the three. Make a schedule with `thermal.upsertSchedule`.
   */
  roomGainSchedule(ctx: ScriptContext, spec: RoomGainScheduleSpec): void {
    const what = "thermal.roomGainSchedule";
    if (spec.rooms.length === 0) throw new ScriptRunError(`${what}: name at least one room.`);
    const key = spec.schedule?.trim();
    if (key === "") throw new ScriptRunError(`${what}: name an operating schedule, "${GAINS_ALWAYS_ON}", or null.`);
    onWorking(ctx, what, (model) => {
      for (const id of spec.rooms) if (model.elements[asElementId(id)]?.kind !== "space") throw new ScriptRunError(`${what}: "${id}" isn't a room this script read or made.`);
      if (!key || key === GAINS_ALWAYS_ON) return;
      const type = organizationOf(model).operatingScheduleByKey.get(key)?.entry.schedule.valueType;
      if (type !== "fraction" && type !== "on_off") throw new ScriptRunError(`${what}: "${key}" isn't an operating schedule of shares from 0 to 1 in this model. Make one with thermal.upsertSchedule, and read it.`);
    });
    ctx.edit({ type: "set_element_values", elementIds: spec.rooms.map(asElementId), values: { [spec.only ? GAIN_KIND_SCHEDULE_PARAM[spec.only] : GAIN_SCHEDULE_PARAM]: key ?? null } });
  },
  /**
   * Pure synchronous in-script EnergyPlus 26.1 epJSON compilation on the script's
   * working model. Supports `hvacMode` (`"ideal_loads" | "auto" | "detailed"`),
   * `hvacOptions`, and offline annual 8,760-hr EPW RunPeriod synthesis via
   * `annual: true | { weatherRef?, beginMonth?, beginDay?, endMonth?, endDay? }`.
   *
   * Each zone's design outdoor air is the governing ventilation result (Voz)
   * when the ventilation calculation has one (`summary.designOutdoorAir`, with
   * its `source`). `summary.nativeLoadBasis` says what a native run of the
   * document returns: coil loads with outdoor air, or the room's own load.
   */
  compileEpJson(ctx: ScriptContext, opts: CompileEpJsonSpec = {}): CompileEpJsonResult {
    assertFiniteOptional(opts.indoorRelativeHumidity, "indoorRelativeHumidity", { exclusiveMin: 0, exclusiveMax: 1 });
    return onWorking(ctx, "thermal.compileEpJson", (model): CompileEpJsonResult => {
      const levelId = opts.level !== undefined ? resolveLevelIdInModel(model, opts.level, "thermal.compileEpJson") : undefined;
      const annualResolved = resolveAnnualCompileOptions(model, opts.annual);
      const annualOpts = annualResolved?.options;
      const compileOpts: EpJsonCompileOptions = {
        ...(opts.infiltrationAch !== undefined ? { infiltrationAch: opts.infiltrationAch } : {}),
        ...(opts.version !== undefined ? { version: opts.version } : {}),
        ...(opts.terrain !== undefined ? { terrain: opts.terrain } : {}),
        ...(opts.timestepsPerHour !== undefined ? { timestepsPerHour: opts.timestepsPerHour } : {}),
        ...(opts.runWeatherFilePeriod !== undefined ? { runWeatherFilePeriod: opts.runWeatherFilePeriod } : {}),
        ...(levelId !== undefined ? { levelId } : {}),
        ...(opts.coolingSetpointC !== undefined ? { coolingSetpointC: opts.coolingSetpointC } : {}),
        ...(opts.heatingSetpointC !== undefined ? { heatingSetpointC: opts.heatingSetpointC } : {}),
        ...(opts.hvacMode !== undefined ? { hvacMode: opts.hvacMode } : {}),
        ...(opts.hvacOptions !== undefined ? { hvacOptions: opts.hvacOptions } : {}),
        ...(annualOpts !== undefined ? { annual: annualOpts } : {}),
        ...(opts.indoorRelativeHumidity !== undefined ? { indoorRelativeHumidity: opts.indoorRelativeHumidity } : {}),
        ...(opts.ventilation !== undefined ? { ventilation: opts.ventilation } : {}),
        ...(opts.stagedUnits !== undefined ? { stagedUnits: opts.stagedUnits } : {}),
        ...(opts.roomCapacitance !== undefined ? { roomCapacitance: opts.roomCapacitance } : {}),
      };
      const compiled = compileOrRefuse("thermal.compileEpJson", model, compileOpts);
      const validation = preflightEpJson(compiled);

      const maxAssemblies = Math.max(
        1,
        Math.min(
          opts.maxAssemblies !== undefined && Number.isFinite(opts.maxAssemblies) ? Math.floor(opts.maxAssemblies) : DEFAULT_MAX_REPORTED_ASSEMBLIES,
          MAX_REPORTED_ASSEMBLIES_CAP,
        ),
      );
      const maxWarnings = Math.max(
        1,
        Math.min(
          opts.maxWarnings !== undefined && Number.isFinite(opts.maxWarnings) ? Math.floor(opts.maxWarnings) : DEFAULT_MAX_REPORTED_WARNINGS,
          MAX_REPORTED_WARNINGS_CAP,
        ),
      );

      const surfaceThermalAssemblies: Record<string, CompiledSurfaceThermalAssemblySummary> = {};
      let assemblyCount = 0;
      for (const [surfaceId, assembly] of compiled.surfaceThermalAssemblies.entries()) {
        if (assemblyCount >= maxAssemblies) break;
        surfaceThermalAssemblies[surfaceId] = {
          constructionName: assembly.constructionName,
          thermalMassMode: assembly.thermalMassMode,
          layerCount: assembly.layers.length,
          materialRSiM2KPerW: assembly.materialRSiM2KPerW,
          totalRSiM2KPerW: assembly.totalRSiM2KPerW,
          uValueWPerM2K: assembly.uValueWPerM2K,
          heatCapacityJPerM2K: assembly.heatCapacityJPerM2K,
          massThicknessMm: assembly.massThicknessMm,
          ...(assembly.primaryMaterialId !== undefined ? { primaryMaterialId: assembly.primaryMaterialId } : {}),
        };
        assemblyCount += 1;
      }

      // Validation only sees the exported objects. A missing window can leave a valid opaque wall.
      const slice = sliceOf(ctx);
      const coverage = slice?.areaOnly
        ? "This epJSON covers a partial model limited to one level or zone. Open the whole model to check building totals."
        : slice && !slice.complete
          ? "This epJSON may cover only a partial model. Check for missing openings or equipment. Set reads: { all: true } to check the whole model."
          : undefined;
      // Neither a limited model nor synthesized weather can be hidden by
      // truncation. Share the last slot when the caller requests a short list.
      const priority = [
        ...(coverage ? [coverage] : []),
        ...(annualResolved ? [annualResolved.warning] : []),
      ];
      const warnings = [...priority, ...validation.warnings];
      if (warnings.length > maxWarnings) {
        const last = priority.slice(maxWarnings - 1);
        const omitted = warnings.length - (maxWarnings - 1) - last.length;
        if (omitted > 0) last.push(`${omitted} additional warning(s) omitted.`);
        warnings.splice(maxWarnings - 1, warnings.length, last.join(" "));
      }

      const summary: CompileEpJsonSummary = {
        version: opts.version?.trim() || EPJSON_VERSION,
        digest: compiled.digest,
        jsonBytes: new TextEncoder().encode(compiled.jsonText).byteLength,
        valid: validation.ok,
        validationErrors: validation.errors.slice(0, 20).map((e) => `${e.path}: ${e.message}`),
        counts: compiled.counts,
        solarDistribution: compiled.solarDistribution,
        buildingNorthAxisDeg: compiled.buildingNorthAxisDeg,
        zoneNames: [...compiled.zoneNameToSpaceId.keys()].slice(0, 100),
        designDayIds: compiled.designConditions.map((d) => d.id),
        totalSurfaceAssemblies: compiled.surfaceThermalAssemblies.size,
        truncatedAssemblies: compiled.surfaceThermalAssemblies.size > assemblyCount,
        openingFits: compiled.openingFits.slice(0, MAX_REPORTED_OPENING_FITS),
        splitRooms: compiled.splitRooms.slice(0, MAX_REPORTED_SPLIT_ROOMS),
        ...(compiled.hvacTopology !== undefined ? { hvacTopology: compiled.hvacTopology } : {}),
        ...(compiled.ventilation !== undefined ? { ventilation: compiled.ventilation } : {}),
        ...(compiled.stagedUnits !== undefined ? { stagedUnits: compiled.stagedUnits } : {}),
        ...(compiled.roomCapacitance !== undefined ? { roomCapacitance: compiled.roomCapacitance } : {}),
        ...(compiled.annualRunPeriod !== undefined ? { annualRunPeriod: compiled.annualRunPeriod } : {}),
        climate: compiled.climate,
        defaultDesignDays: compiled.defaultDesignDays,
        ...(annualResolved ? { annualWeather: annualResolved.weather } : {}),
        nativeLoadBasis: compiled.coilLoadReport ? "coil_with_ventilation" : "zone",
        indoorRelativeHumidity: compiled.indoorRelativeHumidity,
        designOutdoorAir: [...compiled.zoneNameToSpaceId].slice(0, MAX_REPORTED_DESIGN_OUTDOOR_AIR).flatMap(([zoneName, spaceId]) => {
          const oa = compiled.designOutdoorAir.get(spaceId);
          return oa
            ? [{ spaceId, zoneName, m3PerS: oa.m3PerS, source: oa.source, ...(oa.standardLabel !== undefined ? { standard: oa.standardLabel } : {}) }]
            : [];
        }),
        designOutdoorAirM3PerS: Math.round([...compiled.designOutdoorAir.values()].reduce((sum, oa) => sum + oa.m3PerS, 0) * 1e6) / 1e6,
      };

      return {
        ...(opts.includeEpJson === false ? {} : { epJson: compiled.epJson }),
        summary,
        warnings,
        surfaceThermalAssemblies,
        buildingNorthAxisDeg: compiled.buildingNorthAxisDeg,
      };
    });
  },

  /** Route shaft work and casing losses to named destinations at a stated operating point. Report electrical demand and watts entering the selected room, with the source and operating interval for review. Shaft output must be mechanical watts at that load. */
  motorHeatBalance(spec: MotorHeatBalanceSpec): MotorHeatBalanceResult {
    assertKnownOptions(spec, motorHeatBalanceKeys, "thermal.motorHeatBalance");
    return motorHeatBalance(spec);
  },

  /** Balance the heat of a refrigeration rack at a stated operating point. The condenser gives off the case loads plus the compressor input, less any casing loss. Reports the watts into the selected room, below zero where the cases take out more than comes back. The room gain stays unknown until you say where the condenser gives its heat off. */
  rackHeatBalance(spec: RackHeatBalanceSpec): RackHeatBalanceResult {
    assertKnownOptions(spec, rackHeatBalanceKeys.input, "thermal.rackHeatBalance");
    for (const row of spec.cases) assertKnownOptions(row, rackHeatBalanceKeys.cases, "thermal.rackHeatBalance cases");
    if (spec.casing) assertKnownOptions(spec.casing, rackHeatBalanceKeys.casing, "thermal.rackHeatBalance casing");
    return rackHeatBalance(spec);
  },

  /**
   * Queues an EnergyPlus 26.1 epJSON file export (`target: "epjson"`) through
   * `EXPORT_TARGET_POINT` so the host writes and returns a downloadable `.epjson`
   * file.
   */
  exportEpJson(ctx: ScriptContext, opts: ExportEpJsonSpec = {}): ScriptExportRequest {
    const rh = opts.indoorRelativeHumidity;
    if (rh !== undefined && !(Number.isFinite(rh) && rh > 0 && rh < 1)) {
      throw new ScriptRunError("thermal.exportEpJson requires indoorRelativeHumidity as a fraction between 0 and 1, such as 0.45 for 45 %.");
    }
    let scope: ScriptExportRequest["scope"] = { kind: "model" };
    let defaultLabel = "EnergyPlus 26.1 epJSON export";
    let modelStem = "model";

    const { level } = opts;
    if (level !== undefined) {
      const resolved = onWorking(ctx, "thermal.exportEpJson", (model) => {
        const levelId = resolveLevelIdInModel(model, level, "thermal.exportEpJson");
        const lv = model.elements[levelId];
        const levelName = lv?.kind === "level" ? lv.name : String(levelId);
        return { levelId, levelName, modelId: model.modelId };
      });
      scope = { kind: "level", levelId: resolved.levelId };
      defaultLabel = `${resolved.levelName} (EPJSON)`;
      modelStem = resolved.modelId || "model";
    } else {
      const modelId = onWorkingIfAny(ctx, (model) => model.modelId);
      if (modelId) modelStem = modelId;
    }

    const safeStem = modelStem.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "model";
    const fileName = opts.fileName !== undefined ? ensureEpJsonFileName(opts.fileName) : `${safeStem}-energyplus-${EPJSON_VERSION}.epjson`;
    const label = opts.label?.trim().slice(0, 160) || defaultLabel;

    const req: ScriptExportRequest = {
      target: "epjson",
      ...(rh !== undefined ? { indoorRelativeHumidity: rh } : {}),
      scope,
      label,
      fileName,
    };
    ctx.export(req);
    return req;
  },

  /** Map placed diffusers, grilles and supported imported terminals to ceiling, wall and floor CFD boundaries. Trace AHU and VAV links to each outlet and return. Check nominal plate bounds in local metres and neck airflow in m³/s. Resolve all issues before requesting withTerminals and withModelTerminals in planRoomExchange. Read hvac for the equipment, flow and temperature sources. Resolve missing inputs before requesting withModelHVAC. A person reviews the derived case before dispatch. */
  roomTerminals(ctx: ScriptContext, spec: RoomTerminalsSpec): RoomTerminalsResult {
    assertKnownOptions(spec, roomTerminalOptions, "thermal.roomTerminals");
    return ctx.read<RoomTerminalsResult>("mechanical.room-terminals", spec);
  },

  /** Resolve a live supply connector and split its flow into local jet vectors from a documented manufacturer profile. Refuse conflicting schedules, mismatched types and extrapolation. Review local axes before use. */
  diffuserJets(ctx: ScriptContext, spec: DiffuserJetsSpec): DiffuserJetsResult {
    assertKnownOptions(spec, diffuserJetsOptions, "thermal.diffuserJets");
    const invalid = { refused: "Supply 1–32 discharge fractions summing to one." };
    if (!spec.jets?.length || spec.jets.length > 32) return invalid;
    for (let i = 0; i < spec.jets.length; i++) {
      const jet = spec.jets[i];
      if (!Object.hasOwn(spec.jets, i) || !jet) return invalid;
      assertKnownOptions(jet, jetOptions, `thermal.diffuserJets jets[${i}]`);
    }
    return ctx.read<DiffuserJetsResult>("mechanical.diffuser-jets", spec);
  },

  /**
   * Queues a host-executed native EnergyPlus 26.1 simulation (`engine: "energyplus_native"`)
   * via `ctx.analyze`. Supports optional `hvacMode` (`"ideal_loads" | "auto" | "detailed"`),
   * `annual: true`, and approval-gated per-space load writeback (`writeback: true`).
   *
   * A design-day run in `"ideal_loads"` mode returns coil loads with outdoor
   * air (`loadBasis: "coil_with_ventilation"`): sensible, latent and the
   * outdoor-air flow read from EnergyPlus at the cooling peak. Other runs
   * return the room's own sensible load (`loadBasis: "zone"`) with
   * `coolingLatentW` and `coolingTotalW` `null` and the reason in
   * `unavailable`; those spaces are never written back (`writebackSkipped`).
   */
  runEnergyPlus(ctx: ScriptContext, opts: RunEnergyPlusSpec = {}): ScriptAnalysisRequest {
    assertFiniteOptional(opts.indoorCoolingTempC, "indoorCoolingTempC", { min: 10, max: 40 });
    assertFiniteOptional(opts.indoorHeatingTempC, "indoorHeatingTempC", { min: 5, max: 35 });
    assertFiniteOptional(opts.indoorRelativeHumidity, "indoorRelativeHumidity", { exclusiveMin: 0, exclusiveMax: 1 });
    assertFiniteOptional(opts.supplyAirDeltaTC, "supplyAirDeltaTC", { exclusiveMin: 0, max: 40 });
    assertFiniteOptional(opts.supplyAirHeatingDeltaTC, "supplyAirHeatingDeltaTC", { exclusiveMin: 0, max: 60 });
    assertFiniteOptional(opts.infiltrationAch, "infiltrationAch", { min: 0, max: 50 });
    assertFiniteOptional(opts.timeoutMs, "timeoutMs", { min: 1_000, max: 600_000 });
    const runPeriod = validateRunPeriod(opts.runPeriod);

    let levelId: ElementId | undefined;
    const { level } = opts;
    if (level !== undefined) {
      levelId = onWorking(ctx, "thermal.runEnergyPlus", (model) => resolveLevelIdInModel(model, level, "thermal.runEnergyPlus"));
    }

    const writeback = opts.writeback === true;
    const designDayOnly =
      opts.designDayOnly ??
      (opts.annual === true ? false : runPeriod === undefined && opts.weatherId === undefined && opts.epwText === undefined);
    const weatherId = opts.weatherId?.trim() || undefined;
    const options: Record<string, unknown> = {
      designDayOnly,
      writeback,
      ...(weatherId ? { weatherId } : {}),
      ...(opts.epwText !== undefined ? { epwText: opts.epwText } : {}),
      ...(runPeriod ? { runPeriod } : {}),
      ...(opts.hvacMode !== undefined ? { hvacMode: opts.hvacMode } : {}),
      ...(opts.hvacOptions?.doasControls !== undefined ? { hvacOptions: { doasControls: opts.hvacOptions.doasControls } } : {}),
      ...(opts.annual !== undefined ? { annual: opts.annual } : {}),
      ...(levelId !== undefined ? { levelId: asElementId(levelId) } : {}),
      ...(opts.indoorCoolingTempC !== undefined ? { indoorCoolingTempC: opts.indoorCoolingTempC } : {}),
      ...(opts.indoorHeatingTempC !== undefined ? { indoorHeatingTempC: opts.indoorHeatingTempC } : {}),
      ...(opts.indoorRelativeHumidity !== undefined ? { indoorRelativeHumidity: opts.indoorRelativeHumidity } : {}),
      ...(opts.supplyAirDeltaTC !== undefined ? { supplyAirDeltaTC: opts.supplyAirDeltaTC } : {}),
      ...(opts.supplyAirHeatingDeltaTC !== undefined ? { supplyAirHeatingDeltaTC: opts.supplyAirHeatingDeltaTC } : {}),
      ...(opts.infiltrationAch !== undefined ? { infiltrationAch: opts.infiltrationAch } : {}),
      ...(opts.ventilation !== undefined ? { ventilation: opts.ventilation } : {}),
      ...(opts.stagedUnits !== undefined ? { stagedUnits: opts.stagedUnits } : {}),
      ...(opts.roomCapacitance !== undefined ? { roomCapacitance: opts.roomCapacitance } : {}),
      ...(opts.timeoutMs !== undefined ? { timeoutMs: Math.round(opts.timeoutMs) } : {}),
    };

    const label =
      opts.label?.trim().slice(0, 160) ||
      (writeback ? `EnergyPlus ${EPJSON_VERSION} simulation (writeback)` : `EnergyPlus ${EPJSON_VERSION} simulation`);

    const req: ScriptAnalysisRequest = {
      engine: "energyplus_native",
      label,
      options,
      writeback,
    };
    ctx.analyze(req);
    return req;
  },

  /**
   * How a packaged unit runs: each mode with its supply airflow, outdoor
   * airflow and capacity, and the settings that move it between them, each
   * with where it came from (`unit`, `sequence`, `run` or `assumed`). A value
   * nobody states is null and listed in `gaps` with how to set it. `conflicts`
   * lists settings the unit's data and its sequence of operation disagree on;
   * the unit's data is used. `compileEpJson` and `runEnergyPlus` read the same
   * model, and add the heating a unit gets only through its connections, such
   * as an outdoor unit or hot water piping. Read all elements (`reads: { all: true }`).
   */
  unitOperatingModel(ctx: ScriptContext, unit: string | { readonly id: string }, run: { readonly indoorRelativeHumidity?: number } = {}): UnitOperatingModel {
    const what = "thermal.unitOperatingModel";
    const { indoorRelativeHumidity: rh } = run;
    if (rh !== undefined && !(Number.isFinite(rh) && rh > 0 && rh < 1)) throw new ScriptRunError(`${what}: indoorRelativeHumidity is a fraction between 0 and 1, such as 0.55.`);
    return onCompleteWorking(ctx, what, (model): UnitOperatingModel => {
      const id = (typeof unit === "string" ? unit : unit.id).trim();
      const found = unitOperatingModel(model.elements, id, rh === undefined ? {} : { indoorRelativeHumidity: qty("ratio", rh, "1") });
      if (!found) throw new ScriptRunError(`${what}: there is no placed unit ${id} in the model.`);
      return found;
    });
  },

  /** Compare two or three successively finer runs of one case. Check mass closure, residuals and like-for-like probes against explicit tolerances. A pass is a numerical screen only. */
  checkCfdMeshes(spec: CheckCfdMeshesSpec): CheckCfdMeshesResult {
    assertKnownOptions(spec, CFD_MESH_CHECK_OPTIONS, "thermal.checkCfdMeshes");
    return checkCfdMeshes(spec);
  },

  /** Store supplied XYZ samples on a dedicated plan. Scrubbing in Thermal Loads leaves the print selection unchanged. */
  importVelocityFrames(ctx: ScriptContext, viewId: string, spec: VelocityPlaybackInput): void {
    const what = "thermal.importVelocityFrames";
    assertKnownOptions(spec, new Set(velocityPlaybackKeys), what);
    const command = onCompleteWorking(ctx, what, model => {
      try {
        return velocityPlaybackCommand(model, viewId, spec);
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check the samples."}`);
      }
    });
    ctx.edit(command);
  },

  /** Balance measured gross tracer release, hood capture, spill and storage in one control volume. A kitchen heat table reports room gains in watts and cannot establish gross tracer emissions. Review the measurement interval and outlets before using the result. */
  hoodTracerBalance(spec: HoodTracerBalanceSpec): HoodTracerBalanceResult {
    assertKnownOptions(spec, hoodTracerBalanceKeys, "thermal.hoodTracerBalance");
    return hoodTracerBalance(spec);
  },

  /**
   * Import one external EnergyPlus design day. Give an unquoted two-column
   * extract of eplusout.csv, Date/Time and one KEY:Variable [unit](TimeStep)
   * column for 00:15 through 24:00. Use reads: { all: true }. Reimport with
   * the same equipment, controller, step and seriesId to refresh every view.
   * Input changes are tracked from import. The external model is not verified.
   */
  importDesignDay(ctx: ScriptContext, spec: DesignDayImport): ChartDataSpec {
    const what = "thermal.importDesignDay";
    assertKnownOptions(spec, DESIGN_DAY_IMPORT_OPTIONS, what);
    const plan = onCompleteWorking(ctx, what, model => {
      const step = sequence.review(ctx, spec.controllerId ?? spec.equipmentId).steps.find(s => s.id === spec.sequenceId);
      if (!step) throw new ScriptRunError(`${what}: choose a sequence step on the specified controller or equipment.`);
      try {
        return designDayImport(model, spec, Object.values(step.refs));
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check the import and its equipment."}`);
      }
    });
    ctx.edit(plan.command);
    return plan.data;
  },

  /** Read a current velocity playback and screen all frames at selected occupied cells against a project air speed limit. Counts missing samples separately. This screen cannot establish ASHRAE 55 compliance. */
  occupiedAirSpeed(ctx: ScriptContext, spec: OccupiedAirSpeedSpec): OccupiedAirSpeedResult {
    assertKnownOptions(spec, OCCUPIED_AIR_SPEED_OPTIONS, "thermal.occupiedAirSpeed");
    return onCompleteWorking(ctx, "thermal.occupiedAirSpeed", model => occupiedAirSpeed(model, spec));
  },

  /**
   * The saved EnergyPlus result of one packaged unit: the air leaving each of
   * its sections in each mode, and the EnergyPlus object behind each section.
   * `runEnergyPlus({ hvacMode: "auto", writeback: true })` saves it.
   */
  unitAirStates(ctx: ScriptContext, unit: string | { readonly id: string }): UnitAirStatesSummary {
    return onCompleteWorking(ctx, "thermal.unitAirStates", (model): UnitAirStatesSummary => {
      const id = asElementId((typeof unit === "string" ? unit : unit.id).trim());
      if (model.elements[id]?.kind !== "part") throw new ScriptRunError(`thermal.unitAirStates: there is no placed unit ${id} in the model.`);
      const saved = analysisResultOf(model.elements, id, UNIT_AIR_ANALYSIS);
      if (!saved) return { status: "not_simulated", run: null, values: [], parts: [], notes: [] };
      return { status: analysisResultStatus(model, saved), run: analysisResultWords(saved), values: saved.values, parts: saved.parts, notes: saved.notes };
    });
  },

  /**
   * The saved CO2 and outdoor airflow of a unit, or the CO2 of a room, by
   * design day and hour. `runEnergyPlus({ ventilation, writeback: true })` saves them.
   */
  ventilationResult(ctx: ScriptContext, unitOrRoom: string | { readonly id: string }): SavedVentilation {
    return onCompleteWorking(ctx, "thermal.ventilationResult", (model): SavedVentilation => {
      const id = asElementId((typeof unitOrRoom === "string" ? unitOrRoom : unitOrRoom.id).trim());
      const kind = model.elements[id]?.kind;
      if (kind !== "part" && kind !== "space") throw new ScriptRunError(`thermal.ventilationResult: ${id} isn't a placed unit or a room in the model.`);
      return savedVentilation(model, id);
    });
  },

  /** Places a live chart of a unit's saved CO2 or outdoor airflow over a design day. It says so when the model changed after the run. */
  placeVentilationChart(ctx: ScriptContext, sheet: string, box: { readonly x: Measure; readonly y: Measure; readonly width: Measure; readonly height: Measure }, spec: VentilationChartSpec): string {
    return documents.placeChart(ctx, sheet, UNIT_VENTILATION_CHART_ID, box, {
      ...(spec.id !== undefined ? { id: spec.id } : {}),
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      params: { unit: typeof spec.unit === "string" ? spec.unit : spec.unit.id, show: spec.show, ...(spec.designDay !== undefined ? { designDay: spec.designDay } : {}) },
    });
  },

  /**
   * The saved result of a staged EnergyPlus run of a unit, by design day and
   * hour. `runEnergyPlus({ stagedUnits, writeback: true })` saves it. A room's
   * values are over the whole day, and those that start with `occupied_` over
   * the hours the unit's own operating schedule runs it.
   */
  stagedRunResult(ctx: ScriptContext, unit: string | { readonly id: string }): SavedStagedRun {
    return onCompleteWorking(ctx, "thermal.stagedRunResult", (model): SavedStagedRun => {
      const id = asElementId((typeof unit === "string" ? unit : unit.id).trim());
      if (model.elements[id]?.kind !== "part") throw new ScriptRunError(`thermal.stagedRunResult: ${id} isn't a placed unit in the model.`);
      return savedStagedRun(model, id);
    });
  },

  /** Places a live chart of a unit's saved staged run over a design day. It says so when the model changed after the run. */
  placeStagedRunChart(ctx: ScriptContext, sheet: string, box: { readonly x: Measure; readonly y: Measure; readonly width: Measure; readonly height: Measure }, spec: StagedRunChartSpec): string {
    if (spec) assertKnownOptions(spec, STAGED_CHART_OPTIONS, "thermal.placeStagedRunChart");
    return documents.placeChart(ctx, sheet, STAGED_UNIT_CHART_ID, box, {
      ...(spec.id !== undefined ? { id: spec.id } : {}),
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      params: { unit: typeof spec.unit === "string" ? spec.unit : spec.unit.id, show: spec.show, ...(spec.designDay !== undefined ? { designDay: spec.designDay } : {}) },
    });
  },

  /** Optimize diffuser and thermostat placement together across surveyed sites. Start with empty runs to request missing cases. Review the lowest worst fraction of air speed, operative temperature and sensor bias limits. No model edits. */
  optimizePlacement(spec: OptimizePlacementSpec): OptimizePlacementResult {
    assertKnownOptions(spec, placementKeys, "thermal.optimizePlacement");
    return optimizePlacement(spec);
  },

  /** Choose among surveyed mounting points using worst-case absolute bias against occupied temperatures, then weighted RMS bias. Keep rejected sites and per-case evidence. No sensor moves. */
  rankThermostats(spec: RankThermostatsSpec): RankThermostatsResult {
    const label = "thermal.rankThermostats";
    assertKnownOptions(spec, rankThermostatsKeys.input, label);
    if (spec.cases?.length <= 32) for (const row of spec.cases) {
      if (!row) continue;
      assertKnownOptions(row, rankThermostatsKeys.cases, label + ".cases");
    }
    if (spec.sites?.length <= 128) for (const row of spec.sites) {
      if (!row) continue;
      assertKnownOptions(row, rankThermostatsKeys.sites, label + ".sites");
    }
    return rankThermostats(spec);
  },

  /**
   * Draw external cell-centre speed magnitudes on a floor plan. First centre
   * (x0Mm, y0Mm) is lower left. Columns increase in model +X, rows in +Y.
   * Choose scale "room" to distinguish speeds above 0.1 m/s. Refresh retains the chosen scale.
   * Reuse the plan and supply replacesRunId to refresh existing sheets.
   */
  setVelocitySlice(ctx: ScriptContext, viewId: string, spec: VelocitySliceInput): void {
    const what = "thermal.setVelocitySlice";
    assertKnownOptions(spec, VELOCITY_SLICE_OPTIONS, what);
    const cmd = onCompleteWorking(ctx, what, model => {
      try {
        return velocitySliceCommand(model, viewId, spec);
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check the grid and space."}`);
      }
    });
    ctx.edit(cmd);
  },

  /** Compress one binary air mask or one frame of air-cell concentration bands. */
  encodeTracerRuns(values: readonly number[]): string {
    return encodeTracerRuns(values);
  },

  /** Play sampled concentrations inside round passages with an existing tracer volume. */
  setTracerPassages(ctx: ScriptContext, viewId: string, spec: TracerPassagesInput): void {
    const what = "thermal.setTracerPassages";
    assertKnownOptions(spec, TRACER_PASSAGE_OPTIONS, what);
    ctx.edit(onCompleteWorking(ctx, what, model => {
      try {
        return tracerPassagesCommand(model, viewId, spec);
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check passage samples."}`);
      }
    }));
  },

  /** Attach external three-dimensional samples to the matching timed tracer plan. */
  setTracerVolume(ctx: ScriptContext, viewId: string, spec: TracerVolumeInput): void {
    const what = "thermal.setTracerVolume";
    assertKnownOptions(spec, TRACER_VOLUME_OPTIONS, what);
    const cmd = onCompleteWorking(ctx, what, model => {
      try {
        return tracerVolumeCommand(model, viewId, spec);
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check the tracer volume and plan."}`);
      }
    });
    ctx.edit(cmd);
  },

  /** Plot a local concentration snapshot and optionally play measured grids from the same run. */
  setTracerSlice(ctx: ScriptContext, viewId: string, spec: TracerSliceInput): void {
    const what = "thermal.setTracerSlice";
    assertKnownOptions(spec, TRACER_SLICE_OPTIONS, what);
    const cmd = onCompleteWorking(ctx, what, model => {
      try {
        return tracerSliceCommand(model, viewId, spec);
      } catch (error) {
        throw new ScriptRunError(`${what}: ${error instanceof Error ? error.message : "Check the grid and space."}`);
      }
    });
    ctx.edit(cmd);
  },

  /** Rank simulated supply layouts by worst occupied-point deviation and total squared deviation across identical load cases. Reject blocked layouts and missing or excessive values. No terminal moves. */
  rankSupplyLayouts(spec: RankSupplyLayoutsSpec): RankSupplyLayoutsResult {
    const label = "thermal.rankSupplyLayouts";
    assertKnownOptions(spec, rankSupplyLayoutsKeys.input, label);
    if (spec.probes?.length <= 512) for (const row of spec.probes) {
      if (!row) continue;
      assertKnownOptions(row, rankSupplyLayoutsKeys.probes, label + ".probes");
    }
    if (spec.layouts?.length <= 64) for (const row of spec.layouts) {
      if (!row) continue;
      assertKnownOptions(row, rankSupplyLayoutsKeys.layouts, label + ".layouts");
      if (row.diffusers?.length <= 128) for (const diffuser of row.diffusers) {
        if (diffuser) assertKnownOptions(diffuser, rankSupplyLayoutsKeys.diffusers, label + ".diffusers");
      }
      if (spec.probes?.length <= 512) for (const probe of spec.probes) {
        if (!probe || !row.observations || !Object.hasOwn(row.observations, probe.id)) continue;
        const observation = row.observations[probe.id];
        if (observation) assertKnownOptions(observation, rankSupplyLayoutsKeys.observations, label + ".observations");
      }
    }
    return rankSupplyLayouts(spec);
  },

  /**
   * Synchronously verifies every `PerformanceCurve` authored on a `part_type` and
   * its composable `sections` (structural validity, physical bounds, monotonicity,
   * and optional manufacturer cut-sheet operating points).
   */
  verifyEquipmentCutSheet(
    ctx: ScriptContext,
    partTypeId: string,
    checkPoints?: CutSheetCheckPointsInput,
  ): CutSheetVerificationResult {
    const trimmed = partTypeId.trim();
    if (!trimmed) {
      throw new ScriptRunError("thermal.verifyEquipmentCutSheet: partTypeId must be a non-empty string.");
    }
    return onWorking(ctx, "thermal.verifyEquipmentCutSheet", (model) =>
      verifyEquipmentCutSheet(model, trimmed, checkPoints),
    );
  },

  /**
   * Returns the 8 built-in offline ASHRAE climate-zone EPW starter weather station
   * descriptors (`ref`, `climateZone`, `city`, `region`, `wmoStation`, `latitudeDeg`,
   * `longitudeDeg`).
   */
  /** Distribute scheduled people, sensible and latent heat, and lighting among named seating areas. Show the remaining room allowance for review and refuse over-allocation. Use at one common operating interval, in place of the original room totals. */
  allocateSeatingGains(spec: AllocateSeatingGainsSpec): AllocateSeatingGainsResult {
    assertKnownOptions(spec, allocateSeatingGainsKeys, "thermal.allocateSeatingGains");
    if (Array.isArray(spec.areas) && spec.areas.length <= 256) {
      for (const area of spec.areas) if (area) assertKnownOptions(area, seatingAreaKeys, "thermal.allocateSeatingGains.areas");
    }
    return allocateSeatingGains(spec);
  },

  /**
   * The site's climate zone and where it came from: authored, the pinned
   * built-in weather station, the nearest built-in reference station to the
   * site's latitude/longitude (within 150 km, an estimate), or the assumed 4A
   * default. `warning` is set unless the zone was authored.
   */
  siteClimate(ctx: ScriptContext): ResolvedSiteClimate {
    return onWorking(ctx, "thermal.siteClimate", (model) => resolveSiteClimate(model));
  },

  /** Compare steady-state tracer removal effectiveness across return grille options. Require matching cases and balanced flow. Keep exclusions for review without editing grilles. */
  rankReturnSites(spec: RankReturnSitesSpec): RankReturnSitesResult {
    const label = "thermal.rankReturnSites";
    assertKnownOptions(spec, rankReturnSitesKeys.input, label);
    if (spec.sites?.length <= 128) for (const row of spec.sites) {
      if (!row) continue;
      assertKnownOptions(row, rankReturnSitesKeys.sites, label + ".sites");
      if (spec.caseIds?.length <= 32) for (const id of spec.caseIds) {
        if (!row.cases || !Object.hasOwn(row.cases, id)) continue;
        const input = row.cases[id];
        if (!input) continue;
        assertKnownOptions(input, rankReturnSitesKeys.cases, label + ".cases");
        if (input.outlets?.length <= 64) for (const outlet of input.outlets) {
          if (outlet) assertKnownOptions(outlet, rankReturnSitesKeys.outlets, label + ".outlets");
        }
      }
    }
    return rankReturnSites(spec);
  },

  /**
   * Prescriptive envelope limits for a code basis, climate zone and occupancy
   * column: IECC 2021 Tables C402.1.4 (U-factor method, with the Table C402.1.3
   * R-value words) and C402.4 (fenestration), or ASHRAE 90.1-2019
   * nonresidential. U-factors in Btu/(h·ft²·°F).
   */
  envelopeCodeLimits(spec: { readonly codeBasis: EnvelopeCodeBasis; readonly climateZone: string; readonly occupancy?: EnvelopeOccupancy }): EnvelopeCodeLimitSet {
    const zone = spec.climateZone.trim().toUpperCase();
    if (!zone) throw new ScriptRunError("thermal.envelopeCodeLimits: climateZone is required (e.g. \"1A\").");
    if (spec.codeBasis === "iecc_2021") {
      const limits = iecc2021EnvelopeLimits(zone, spec.occupancy ?? "all_other");
      if (!limits) throw new ScriptRunError(`thermal.envelopeCodeLimits: IECC 2021 has no column for climate zone "${spec.climateZone}". Use 0A to 8.`);
      return limits;
    }
    if (spec.codeBasis !== "ashrae_90_1_2019") {
      throw new ScriptRunError(`thermal.envelopeCodeLimits: unknown codeBasis "${String(spec.codeBasis)}". Use "iecc_2021" or "ashrae_90_1_2019".`);
    }
    const ashrae = ashrae901LimitsForClimateZone(zone);
    if (ashrae.climateZone !== zone && ashrae.climateZone !== zone.charAt(0)) {
      throw new ScriptRunError(`thermal.envelopeCodeLimits: ASHRAE 90.1-2019 has no row for climate zone "${spec.climateZone}". Use 0A to 8.`);
    }
    return ashrae901LimitSet(ashrae);
  },

  listWeatherStations(): readonly WeatherStationDescriptor[] {
    return BUILT_IN_WEATHER_STATIONS.map((s) => ({
      ref: s.ref,
      climateZone: s.climateZone,
      city: s.city,
      region: s.region,
      wmoStation: s.wmoStation,
      latitudeDeg: s.latitudeDeg,
      longitudeDeg: s.longitudeDeg,
    }));
  },

  /**
   * Pure synchronous comparison of the working baseline model against N
   * `ScenarioOverlay` design alternatives (envelope UA/WWR, peak cooling/heating
   * loads, annual EUI, energy cost savings, quantity deltas, and optional payback)
   * without mutating the model.
   */
  compareScenarios(
    ctx: ScriptContext,
    scenarios: readonly ScenarioOverlay[],
    opts?: CompareScenariosOptions,
  ): ScenarioComparisonReport {
    return onWorking(ctx, "thermal.compareScenarios", (model) =>
      compareScenarios(model, scenarios, opts),
    );
  },

  /**
   * Measured energy against predicted, month by month and per fuel (#2297). Accepts inline `measured` series and/or
   * stored versioned `mechanical.measured_energy` model records (`recordIds` or `includeStored: true`), optional
   * opt-in degree-day weather normalization (`weatherNormalization` with caller-supplied HDD/CDD), and reports
   * per-meter and per-`mep_system` breakdowns (`byMeter`, `bySystem`, `sharedMeters`, `unlinkedMeters`).
   * Missing months are skipped and named, never counted as zero. Nothing is written.
   */
  compareMeasured(ctx: ScriptContext, spec: CompareMeasuredSpec): MeasuredEnergyComparison {
    return compareMeasured(ctx, spec);
  },

  /**
   * Saves or updates a versioned `mechanical.measured_energy` record in the model (#2297).
   * Increments `recordVersion`, appends a digest entry to `revisionHistory`, preserves every reading's source pointer
   * and explicit `null` missing months (never converting missing months to zero), and supports `expectedVersion`
   * optimistic concurrency checks.
   */
  saveMeasuredSeries(ctx: ScriptContext, spec: SaveMeasuredSeriesSpec): SavedMeasuredSeriesResult {
    return saveMeasuredSeries(ctx, spec);
  },

  /**
   * Lists all live versioned `mechanical.measured_energy` records stored in the model, in deterministic ID order.
   */
  listMeasuredSeries(ctx: ScriptContext): readonly MeasuredEnergyRecord[] {
    return listMeasuredSeries(ctx);
  },

  /**
   * Translates a chosen `ScenarioOverlay` into undoable kernel edits via
   * `buildApplyScenarioCommands` and queues every step through `ctx.edit(...)`
   * (never mutates outside `ctx.edit`).
   */
  applyScenario(ctx: ScriptContext, overlay: ScenarioOverlay): ApplyScenarioResult {
    const commands = onWorking(ctx, "thermal.applyScenario", (model) =>
      buildApplyScenarioCommands(model, overlay),
    );
    let appliedSteps = 0;
    for (const cmd of commands) {
      if (cmd.type === "batch_edits") {
        for (const step of cmd.commands) {
          ctx.edit(step);
          appliedSteps += 1;
        }
      } else {
        ctx.edit(cmd);
        appliedSteps += 1;
      }
    }
    return {
      scenarioId: overlay.scenario.id,
      label: overlay.scenario.label,
      appliedSteps,
    };
  },

  /** Find the smallest set of surveyed dual-sensor sites representing every occupied point in every case within explicit CO₂ and RH tolerances. Report coverage gaps without placing devices. */
  planSensorCoverage(spec: PlanSensorCoverageSpec): PlanSensorCoverageResult {
    const label = "thermal.planSensorCoverage";
    assertKnownOptions(spec, planSensorCoverageKeys.input, label);
    if (spec.targets?.length <= 128) for (const row of spec.targets) {
      if (!row) continue;
      assertKnownOptions(row, planSensorCoverageKeys.targets, label + ".targets");
    }
    if (spec.sites?.length <= 12) for (const row of spec.sites) {
      if (!row) continue;
      assertKnownOptions(row, planSensorCoverageKeys.sites, label + ".sites");
    }
    return planSensorCoverage(spec);
  },

  /**
   * Saves or updates a project-embedded `OperatingSchedule` via
   * `upsert_operating_schedule` through `ctx.edit(...)`.
   */
  upsertSchedule(ctx: ScriptContext, schedule: OperatingSchedule): UpsertScheduleResult {
    if (!schedule || typeof schedule.id !== "string" || !schedule.id.trim()) {
      throw new ScriptRunError("thermal.upsertSchedule: schedule.id must be a non-empty string.");
    }
    ctx.edit({
      type: "upsert_operating_schedule",
      schedule,
    });
    return {
      key: schedule.id.trim(),
      name: schedule.name.trim(),
    };
  },

  /**
   * Saves or updates a project-embedded shared `PerformanceCurve` via
   * `upsert_performance_curve` through `ctx.edit(...)`.
   */
  upsertCurve(
    ctx: ScriptContext,
    key: string,
    curve: PerformanceCurve,
    name?: string,
  ): UpsertCurveResult {
    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new ScriptRunError("thermal.upsertCurve: key must be a non-empty string.");
    }
    const trimmedName = name?.trim();
    ctx.edit({
      type: "upsert_performance_curve",
      key: trimmedKey,
      ...(trimmedName ? { name: trimmedName } : {}),
      curve,
    });
    return {
      key: trimmedKey,
      ...(trimmedName ? { name: trimmedName } : {}),
      kind: curve.kind,
    };
  },

  /**
   * Lists all project-embedded `OperatingSchedule` and `PerformanceCurve` records
   * stored on `organizationOf(model)` in deterministic key order.
   */
  listPerformanceData(ctx: ScriptContext): PerformanceDataSummary {
    return onWorking(ctx, "thermal.listPerformanceData", (model): PerformanceDataSummary => {
      const org = organizationOf(model);
      const schedules: PerformanceScheduleSummary[] = [...org.operatingSchedules]
        .sort((a, b) => (a.entry.schedule.id < b.entry.schedule.id ? -1 : a.entry.schedule.id > b.entry.schedule.id ? 1 : 0))
        .map((item) => ({
          key: item.entry.schedule.id,
          name: item.entry.schedule.name,
          valueType: item.entry.schedule.valueType,
          ...(item.entry.schedule.unit !== undefined ? { unit: item.entry.schedule.unit } : {}),
          ruleCount: item.entry.schedule.rules.length,
          schedule: item.entry.schedule,
        }));
      const curves: PerformanceCurveSummary[] = [...org.performanceCurves]
        .sort((a, b) => (a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0))
        .map((item) => ({
          key: item.entry.key,
          ...(item.entry.name !== undefined ? { name: item.entry.name } : {}),
          kind: item.entry.curve.kind,
          dependentVar: item.entry.curve.dependentVar,
          curve: item.entry.curve,
        }));
      return { schedules, curves };
    });
  },
};
