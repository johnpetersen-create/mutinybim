// SPDX-License-Identifier: Apache-2.0
import { CREATE_MAX_BASE_OFFSET_MM, ELEMENT_LABEL_MAX_LENGTH, PLACEMENT_MAX_OFFSET_MM, areaRingsProblem, lengthText, explicitGroupMemberIds, isReadonlyArray, insetPlanOutline, planOutlineProblem, polygonAreaAndCentroid, unitSystemOf, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { schematicProForma, type ProFormaInput, type ProFormaSource } from "@permitzip/bim-pack-development";
import { measure, measureIn, type Measure, type MoneyAmount } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";

type CreateElement = Extract<Command, { type: "create_element" }>;
import type { PlanPoint } from "./kit-building";
import type { CivilEdgeRole, CivilSetbackControl } from "./civil-zoning-envelope";
import type { CivilYieldEnvelopeSpec, CivilYieldStudySpec } from "./kit-civil";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorkingIfAny, withWorkingEdits } from "./working";

/**
 * Massing options as reviewable scripts (#2290). `building.stackFloors` turns one plan outline (with optional
 * courtyard/lightwell `holes`) or multiple `buildings` and bands of storeys into ordinary slabs, tagged with their use
 * (`struct.occupancy`) and optional building name (`development.building`), in a group of their own, so every read that
 * measures slabs (planArea, cost.proForma, civil.massingFit, schedules) works on the option. It never trims: an option
 * that breaks the zoning envelope is written as drawn and reported with by how much and where (`civil.massing_fit`, the
 * same envelope the site yield study reads).
 */

/** One band of storeys: how many, their use, their floor-to-floor height, an optional inset from the outline, and optional courtyard/lightwell holes. */
export interface MassingBandSpec {
  /** Whole storeys, 1 or more. */
  readonly storeys: number;
  /** The floors' use, written as `struct.occupancy` ("retail", "residential", "office"): what cost.proForma reads. */
  readonly use: string;
  readonly floorToFloor: Measure;
  /** How far each edge moves in from the outline for this band (a tower on a podium). Measured from the outline, not from the band below. Default 0. */
  readonly inset?: Measure;
  /** Courtyard or lightwell cutouts for this band, overriding any holes on the outline (pass [] for solid floors over or under a courtyard). Each hole must be a simple polygon strictly inside this band's outline and disjoint from other holes. */
  readonly holes?: readonly (readonly PlanPoint[])[];
}

/** One building or wing in a multi-building massing option staged into the same option group. */
export interface MassingBuildingSpec {
  /** Building name, written as `development.building` so cost.proForma and schedules break down area by building. Must be unique within the option. */
  readonly name: string;
  /** The building's ground outline, in plan. A simple polygon: one that crosses itself is refused. */
  readonly outline: readonly PlanPoint[];
  /** Courtyard or lightwell cutouts in the ground outline, inherited by bands unless a band sets its own `holes`. */
  readonly holes?: readonly (readonly PlanPoint[])[];
  /** Bottom to top. */
  readonly bands: readonly MassingBandSpec[];
  /** Slab thickness for this building. Default: the option's thickness (or 300 mm). */
  readonly thickness?: Measure;
  /** Draw a roof slab on top of this building (use `struct.roof_ordinary`, not floor area). Default: the option's roof (or true). */
  readonly roof?: boolean;
  /** Height of this building's first floor top above the level. Default: the option's baseOffset (or 0). */
  readonly baseOffset?: Measure;
}

/** The zoning envelope to check the option against: a parcel and the controls, as `civil.yieldStudy` states them. */
export interface MassingEnvelopeSpec {
  readonly parcel: string;
  readonly controls?: CivilYieldStudySpec["controls"];
  /** The setback zone to use when the parcel holds more than one. */
  readonly buildableZone?: string;
  /** Words in the breach messages. Default: the model's unit system. */
  readonly display?: "imperial" | "metric";
}

export interface StackFloorsSpec {
  /** The ground outline, in plan, for a single-building option. Omit when `buildings` is given. A simple polygon: one that crosses itself is refused. */
  readonly outline?: readonly PlanPoint[];
  /** Courtyard or lightwell cutouts in the ground outline, inherited by bands unless a band sets its own `holes`. Omit when `buildings` is given. */
  readonly holes?: readonly (readonly PlanPoint[])[];
  /** The level the stack starts on (id, or the name of one level). */
  readonly level: string;
  /** Bottom to top, for a single-building option. Omit when `buildings` is given. */
  readonly bands?: readonly MassingBandSpec[];
  /** Optional building name for a single-building option, written as `development.building`. Omit when `buildings` is given. */
  readonly building?: string;
  /** Multiple buildings or wings staged into the same option group. Mutually exclusive with top-level `outline`, `holes`, `bands`, and `building`. */
  readonly buildings?: readonly MassingBuildingSpec[];
  /** The group the option's slabs go in, by id. Made if it isn't there; refused if it already holds anything. */
  readonly group: string;
  /** The group's name when it is made. Default: the id. */
  readonly groupName?: string;
  /** The group's default visibility when it is made ("hide" keeps an option out of other views). Default "show". */
  readonly visibility?: "show" | "halftone" | "hide";
  /** Slab thickness. Default 300 mm. */
  readonly thickness?: Measure;
  /** Draw a roof slab on top (use `struct.roof_ordinary`, not floor area). Default true. */
  readonly roof?: boolean;
  /** Height of the first floor's top above the level. Default 0. */
  readonly baseOffset?: Measure;
  /** The gross floor area the option aims for. */
  readonly target?: Measure;
  readonly envelope?: MassingEnvelopeSpec;
}

export interface MassingFitBreachRead {
  readonly control: "setbacks" | "height" | "coverage" | "far";
  readonly message: string;
  /** How far over: a length for height, an area for the others. */
  readonly over: Measure | null;
  readonly elementIds: readonly string[];
  /** Setbacks: the pieces of floor outside the buildable footprint. */
  readonly regions: readonly { readonly elementId: string; readonly storey: number; readonly outline: readonly { readonly x: Measure; readonly y: Measure }[]; readonly area: Measure }[];
}

/** What `civil.massingFit` reads: one option against a parcel's zoning envelope. */
export interface MassingFit {
  readonly schema: "civil-massing-fit/1";
  readonly groupId: string; readonly groupName: string | null;
  readonly parcelId: string; readonly parcelName: string | null; readonly buildableZoneId: string | null;
  readonly envelope: "inside" | "outside" | "unknown";
  readonly state: "checked" | "not_checked" | "blocked";
  readonly reasons: readonly string[]; readonly missing: readonly string[]; readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly floorIds: readonly string[]; readonly roofIds: readonly string[];
  readonly unreadable: readonly { readonly id: string; readonly reason: string }[];
  readonly otherMembers: number;
  readonly storeys: number | null;
  readonly height: Measure | null;
  readonly grossArea: Measure | null;
  readonly footprint: Measure | null;
  readonly parcelArea: Measure | null;
  readonly byUse: readonly { readonly use: string; readonly area: Measure; readonly floors: number }[];
  readonly target: { readonly area: Measure; readonly difference: Measure | null; readonly met: boolean | null } | null;
  readonly checks: readonly { readonly control: MassingFitBreachRead["control"]; readonly label: string; readonly value: string; readonly limit: string; readonly result: "inside" | "outside" | "unknown" | "none"; readonly source: string; readonly verified: boolean }[];
  readonly breaches: readonly MassingFitBreachRead[];
}

export interface StackedBandResult {
  readonly use: string;
  readonly storeys: number;
  readonly floorToFloor: Measure;
  readonly inset: Measure;
  /** Net floor area per storey (outer outline minus any courtyard/lightwell holes). */
  readonly floorArea: Measure;
  /** Number of courtyard/lightwell holes cut out of each floor in this band. */
  readonly holeCount: number;
  readonly slabIds: readonly string[];
}

export interface StackedBuildingResult {
  readonly name: string;
  readonly slabIds: readonly string[];
  readonly roofId: string | null;
  readonly storeys: number;
  readonly height: Measure;
  readonly grossArea: Measure;
  readonly bands: readonly StackedBandResult[];
}

export interface StackedOption {
  readonly group: string;
  /** The floor slabs, building by building, bottom to top. */
  readonly slabIds: readonly string[];
  /** The roof slab id (or first building's roof slab id in multi-building mode; null when no roofs are drawn). See `roofIds` for all roofs. */
  readonly roofId: string | null;
  /** All roof slab ids across the option. */
  readonly roofIds: readonly string[];
  /** Storey count (in multi-building mode, the tallest building's storey count, as `civil.massing_fit` measures it). */
  readonly storeys: number;
  /** Top of the lowest floor to the top of the highest slab across the option, as `civil.massing_fit` measures it. */
  readonly height: Measure;
  /** Net gross floor area across all floor slabs (holes subtracted). */
  readonly grossArea: Measure;
  readonly bands: readonly StackedBandResult[];
  /** Per-building summary (length 1 for single-building calls, N for multi-building calls). */
  readonly buildings: readonly StackedBuildingResult[];
  readonly target: { readonly area: Measure; readonly difference: Measure; readonly met: boolean } | null;
  /** "unknown" when no envelope was given or a check is open; see `fit`. */
  readonly envelope: "inside" | "outside" | "unknown";
  readonly breaches: readonly MassingFitBreachRead[];
  readonly fit: MassingFit | null;
}

/** What `civil.massingFit` takes besides the parcel: the option's group and the envelope controls. */
export interface MassingFitSpec {
  readonly group: string;
  readonly controls?: CivilYieldStudySpec["controls"];
  readonly buildableZone?: string;
  /** Derive the buildable footprint from parcel setbacks (via `civil.zoningEnvelope`) instead of a drawn setback zone. Mutually exclusive with `buildableZone`. */
  readonly envelope?: CivilYieldEnvelopeSpec;
  /** Default: the model's unit system. */
  readonly display?: "imperial" | "metric";
  readonly target?: Measure;
}

const STACK_OPTIONS = knownOptionKeys<StackFloorsSpec>({ outline: true, holes: true, level: true, bands: true, building: true, buildings: true, group: true, groupName: true, visibility: true, thickness: true, roof: true, baseOffset: true, target: true, envelope: true });
const BUILDING_OPTIONS = knownOptionKeys<MassingBuildingSpec>({ name: true, outline: true, holes: true, bands: true, thickness: true, roof: true, baseOffset: true });
const BAND_OPTIONS = knownOptionKeys<MassingBandSpec>({ storeys: true, use: true, floorToFloor: true, inset: true, holes: true });
const ENVELOPE_OPTIONS = knownOptionKeys<MassingEnvelopeSpec>({ parcel: true, controls: true, buildableZone: true, display: true });
const CONTROL_OPTIONS = knownOptionKeys<NonNullable<CivilYieldStudySpec["controls"]>>({ maxHeight: true, maxFar: true, maxCoveragePct: true });
const DERIVED_ENVELOPE_OPTIONS = knownOptionKeys<CivilYieldEnvelopeSpec>({ edges: true, setbacks: true });
const DERIVED_SETBACK_ROLES = knownOptionKeys<NonNullable<CivilYieldEnvelopeSpec["setbacks"]>>({ front: true, side: true, rear: true });
const FIT_OPTIONS = knownOptionKeys<MassingFitSpec>({ group: true, controls: true, buildableZone: true, envelope: true, display: true, target: true });

const MAX_STOREYS = 200;
const MAX_BUILDINGS = 24;
const MAX_HOLES = 200;
// Keep the kit independent of optional packs. Civil's massing_fit reserves
// this roof prefix, and Development's proForma groups slabs by building key.
const ROOF_USE_PREFIX = "struct.roof";
const ROOF_USE = `${ROOF_USE_PREFIX}_ordinary`;
const BUILDING_KEY = "development.building";
const FN = "building.stackFloors";

function lengthMm(value: Measure | undefined, what: string, fn: string): number {
  if (value?.kind !== "length") throw new ScriptRunError(`${fn}: ${what} must be a length measure such as units.ft(11).`);
  const mm = measureIn(value, "mm");
  if (!Number.isFinite(mm)) throw new ScriptRunError(`${fn}: ${what} must be a finite length.`);
  return mm;
}

function areaMm2(value: Measure | undefined, what: string, fn: string): number {
  if (value?.kind !== "area") throw new ScriptRunError(`${fn}: ${what} must be an area measure such as units.of("area", 40000, "ft2").`);
  const mm2 = measureIn(value, "mm2");
  if (!Number.isFinite(mm2) || mm2 <= 0) throw new ScriptRunError(`${fn}: ${what} must be more than zero.`);
  return mm2;
}

const len = (mm: number): Measure => measure("length", mm, "mm");
const area = (mm2: number): Measure => measure("area", mm2, "mm2");
const areaOrNull = (mm2: number | null): Measure | null => (mm2 === null ? null : area(mm2));

/** The `civil.massing_fit` read's controls in mm, from the kit's measures (the same shapes `civil.yieldStudy` takes). */
function controlsIn(controls: CivilYieldStudySpec["controls"] | undefined, fn: string) {
  if (controls === undefined) return undefined;
  assertKnownOptions(controls, CONTROL_OPTIONS, `${fn} controls`);
  const height = controls.maxHeight;
  return {
    ...(height !== undefined ? { maxHeightMm: { ...height, value: lengthMm(height.value, "controls.maxHeight.value", fn) } } : {}),
    ...(controls.maxFar !== undefined ? { maxFar: controls.maxFar } : {}),
    ...(controls.maxCoveragePct !== undefined ? { maxCoveragePct: controls.maxCoveragePct } : {}),
  };
}

interface MassingFitRaw extends Omit<MassingFit, "height" | "grossArea" | "footprint" | "parcelArea" | "byUse" | "target" | "breaches"> {
  readonly baseMm: number | null; readonly topMm: number | null;
  readonly heightMm: number | null; readonly grossAreaMm2: number | null; readonly footprintMm2: number | null; readonly parcelAreaMm2: number | null;
  readonly byUse: readonly { readonly use: string; readonly areaMm2: number; readonly floors: number }[];
  readonly target: { readonly areaMm2: number; readonly differenceMm2: number | null; readonly met: boolean | null } | null;
  readonly breaches: readonly { readonly control: MassingFitBreachRead["control"]; readonly message: string; readonly overMm: number | null; readonly overMm2: number | null; readonly elementIds: readonly string[]; readonly regions: readonly { readonly elementId: string; readonly storey: number; readonly outline: readonly Vec2[]; readonly areaMm2: number }[] }[];
}

function fitOut(raw: MassingFitRaw): MassingFit {
  const { baseMm: _base, topMm: _top, heightMm, grossAreaMm2, footprintMm2, parcelAreaMm2, byUse, target, breaches, ...rest } = raw;
  return {
    ...rest,
    height: heightMm === null ? null : len(heightMm),
    grossArea: areaOrNull(grossAreaMm2), footprint: areaOrNull(footprintMm2), parcelArea: areaOrNull(parcelAreaMm2),
    byUse: byUse.map((u) => ({ use: u.use, area: area(u.areaMm2), floors: u.floors })),
    target: target === null ? null : { area: area(target.areaMm2), difference: areaOrNull(target.differenceMm2), met: target.met },
    breaches: breaches.map((b) => ({
      control: b.control, message: b.message,
      over: b.overMm !== null ? len(b.overMm) : b.overMm2 !== null ? area(b.overMm2) : null,
      elementIds: b.elementIds,
      regions: b.regions.map((r) => ({ elementId: r.elementId, storey: r.storey, outline: r.outline.map((p) => ({ x: len(p.x), y: len(p.y) })), area: area(r.areaMm2) })),
    })),
  };
}

/** Derived parcel setbacks in mm, matching `civil.yieldStudy`'s `envelope` input. */
function derivedEnvelopeIn(envelope: CivilYieldEnvelopeSpec | undefined, fn: string) {
  if (envelope === undefined) return undefined;
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new ScriptRunError(`${fn}: envelope must be { edges, setbacks }.`);
  }
  assertKnownOptions(envelope, DERIVED_ENVELOPE_OPTIONS, `${fn} envelope`);
  if (envelope.setbacks) assertKnownOptions(envelope.setbacks, DERIVED_SETBACK_ROLES, `${fn} envelope.setbacks`);
  const setbacks: Record<string, unknown> = {};
  for (const [role, s] of Object.entries(envelope.setbacks ?? {}) as [CivilEdgeRole, CivilSetbackControl | undefined][]) {
    if (s === undefined) continue;
    if ("fromParcel" in s) {
      setbacks[role] = s;
      continue;
    }
    const { value, ...rest } = s;
    setbacks[role] = { ...rest, valueMm: lengthMm(value, `envelope.setbacks.${role}.value`, fn) };
  }
  return {
    ...(envelope.edges !== undefined ? { edges: envelope.edges } : {}),
    ...(envelope.setbacks !== undefined ? { setbacks } : {}),
  };
}

/** The `civil.massing_fit` read's input, as `civil.massingFit` sends it and a massing fit block stores it (mm, mm²). */
export function massingFitReadInput(ctx: ScriptContext, parcelId: string, spec: MassingFitSpec, fn: string) {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${fn} takes the parcel id, then { group, controls, … }.`);
  assertKnownOptions(spec, FIT_OPTIONS, fn);
  if (typeof parcelId !== "string" || parcelId.trim() === "") throw new ScriptRunError(`${fn}: name the parcel (a civil.parcel zone) by its id.`);
  if (typeof spec.group !== "string" || spec.group.trim() === "") throw new ScriptRunError(`${fn}: name the group that holds the option.`);
  const controls = controlsIn(spec.controls, fn);
  const envelope = derivedEnvelopeIn(spec.envelope, fn);
  return {
    parcelId,
    groupId: spec.group,
    display: spec.display ?? onWorkingIfAny(ctx, unitSystemOf) ?? "imperial",
    ...(spec.buildableZone !== undefined ? { buildableZoneId: spec.buildableZone } : {}),
    ...(envelope !== undefined ? { envelope } : {}),
    ...(controls !== undefined ? { controls } : {}),
    ...(spec.target !== undefined ? { targetGrossMm2: areaMm2(spec.target, "target", fn) } : {}),
  };
}

/** Reads one option's fit (`civil.massing_fit`). */
export function readMassingFit(ctx: ScriptContext, parcelId: string, spec: MassingFitSpec, fn = "civil.massingFit"): MassingFit {
  return fitOut(ctx.read<MassingFitRaw>("civil.massing_fit", massingFitReadInput(ctx, parcelId, spec, fn)));
}

/** What `civil.compareMassing` compares: one to six options on one parcel, each the slabs in a group of its own. */
export interface CompareMassingSpec {
  /** The options' group ids, in table order (what `building.stackFloors` wrote). */
  readonly options: readonly string[];
  readonly controls?: CivilYieldStudySpec["controls"];
  readonly buildableZone?: string;
  /** Derive the buildable footprint from parcel setbacks (via `civil.zoningEnvelope`) instead of a drawn setback zone. Mutually exclusive with `buildableZone`. */
  readonly envelope?: CivilYieldEnvelopeSpec;
  /** Default: the model's unit system. */
  readonly display?: "imperial" | "metric";
  readonly target?: Measure;
  /**
   * Your own `cost.proForma` assumptions, without `groups`: run once per option on that option's group only, for its
   * units and cost. Read in memory, never stored. The roof use (`struct.roof_ordinary`) is ignored for you. Without it,
   * units and cost read "not available".
   */
  readonly proForma?: Omit<ProFormaInput, "groups">;
}

export interface MassingComparisonRow {
  /** The option's group id. */
  readonly option: string;
  readonly label: string;
  /** inside is a pass, outside a fail, unknown a check left open (see `reasons`). */
  readonly envelope: MassingFit["envelope"];
  readonly state: MassingFit["state"];
  readonly storeys: number | null;
  readonly height: Measure | null;
  readonly grossArea: Measure | null;
  readonly footprint: Measure | null;
  /** The footprint over the parcel's area, in percent. */
  readonly coveragePct: number | null;
  readonly target: MassingFit["target"];
  readonly breachCount: number;
  /** The breach furthest over its own limit (`overShare` 0.25 is 25% over; for setbacks, the share of the floor area outside). */
  readonly worstBreach: { readonly control: MassingFitBreachRead["control"]; readonly message: string; readonly over: Measure | null; readonly overShare: number | null } | null;
  /** Dwelling units the model holds in the option, from `cost.proForma`. Null when not available (see `notAvailable`). */
  readonly units: number | null;
  /** From `cost.proForma` on the option's group. Null when not available. */
  readonly cost: { readonly currency: string; readonly hardCost: MoneyAmount; readonly totalDevelopmentCost: MoneyAmount } | null;
  /** Columns with no figure, each with the reason. Never a silent zero. */
  readonly notAvailable: readonly { readonly column: "units" | "cost"; readonly reason: string }[];
  readonly reasons: readonly string[];
  readonly fit: MassingFit;
}

/** Massing options side by side: one row per option, every row read from the same model revision. No ranking. */
export interface MassingComparison {
  readonly schema: "civil-massing-compare/1";
  readonly basis: { readonly modelId: string; readonly revision: number };
  readonly parcelId: string; readonly parcelName: string | null; readonly parcelArea: Measure | null;
  readonly display: "imperial" | "metric";
  readonly rows: readonly MassingComparisonRow[];
}

const COMPARISON_INPUT = { options: true, controls: true, buildableZone: true, envelope: true, display: true, target: true } as const;
const COMPARISON_INPUT_KEYS = knownOptionKeys<Omit<CompareMassingSpec, "proForma">>(COMPARISON_INPUT);
const COMPARE_OPTIONS = knownOptionKeys<CompareMassingSpec>({ ...COMPARISON_INPUT, proForma: true });
const MAX_MASSING_OPTIONS = 6;
const UNITS_NOT_GIVEN = "No units are read: a massing option is floor slabs, not dwellings. Pass proForma, and model units (development.unit_type) in the option, to count them.";
const UNITS_NOT_MODELLED = "The option holds no modelled dwelling units (development.unit_type), so the model gives no unit count.";
const COST_NOT_GIVEN = "No cost is read: pass proForma with your own assumptions to price each option with cost.proForma.";
const COST_ALL_EXISTING = "Every floor in this option was there before the job (the Existing phase or an earlier one), so there is no construction to price. If the option is new work, move its floors to a later phase.";
const COST_NO_AREA = "The pro forma found no floor area with a use it prices (proForma.uses) in this option.";
const UNITS_PARTIAL = "Not every modelled dwelling unit in the option is counted, so the count would be short:";
const costUnpriced = (uses: readonly string[]) =>
  `The option has floor area with ${uses.length === 1 ? "a use" : "uses"} the pro forma gives no hardCost (${uses.join(", ")}), so its cost would leave that area out. Give ${uses.length === 1 ? "it" : "each"} a hardCost in proForma.uses (a zero rate is taken as given).`;

interface MassingCompareRaw {
  readonly basis: MassingComparison["basis"];
  readonly parcelId: string; readonly parcelName: string | null; readonly parcelAreaMm2: number | null; readonly display: "imperial" | "metric";
  readonly rows: readonly { readonly groupId: string; readonly coveragePct: number | null; readonly breachCount: number; readonly worstBreach: { readonly control: MassingFitBreachRead["control"]; readonly message: string; readonly overMm: number | null; readonly overMm2: number | null; readonly overShare: number | null } | null; readonly fit: MassingFitRaw }[];
}

/** The `civil.massing_compare` read's input, as `civil.compareMassing` sends it and a comparison block stores it. */
export function massingCompareReadInput(ctx: ScriptContext, parcelId: string, spec: Omit<CompareMassingSpec, "proForma">, fn: string) {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${fn} takes the parcel id, then { options: [group ids], controls, … }.`);
  assertKnownOptions(spec, COMPARISON_INPUT_KEYS, fn);
  if (!isReadonlyArray(spec.options) || spec.options.length === 0 || spec.options.length > MAX_MASSING_OPTIONS) {
    throw new ScriptRunError(`${fn}: options is a list of one to ${MAX_MASSING_OPTIONS} group ids, one per massing option.`);
  }
  const groups = spec.options.map((g, i) => {
    if (typeof g !== "string" || g.trim() === "") throw new ScriptRunError(`${fn}: options[${i}] must be a group id.`);
    return g;
  });
  if (new Set(groups).size !== groups.length) throw new ScriptRunError(`${fn}: options names the same group twice.`);
  // The first option's fit input checks the parcel, controls, display and target once for every row.
  const { groupId: _first, ...rest } = massingFitReadInput(ctx, parcelId, {
    group: groups[0] ?? "",
    ...(spec.controls !== undefined ? { controls: spec.controls } : {}),
    ...(spec.buildableZone !== undefined ? { buildableZone: spec.buildableZone } : {}),
    ...(spec.envelope !== undefined ? { envelope: spec.envelope } : {}),
    ...(spec.display !== undefined ? { display: spec.display } : {}),
    ...(spec.target !== undefined ? { target: spec.target } : {}),
  }, fn);
  return { ...rest, groupIds: groups };
}

/** Massing options side by side (`civil.massing_compare`), with units and cost from `cost.proForma` when assumptions are given. */
export function compareMassing(ctx: ScriptContext, parcelId: string, spec: CompareMassingSpec, fn = "civil.compareMassing"): MassingComparison {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${fn} takes the parcel id, then { options: [group ids], controls, … }.`);
  assertKnownOptions(spec, COMPARE_OPTIONS, fn);
  const { proForma, ...fitSpec } = spec;
  if (proForma !== undefined) {
    if (!proForma || typeof proForma !== "object" || Array.isArray(proForma)) throw new ScriptRunError(`${fn}: proForma is your cost.proForma assumptions, { currency, uses, capRate, … }.`);
    if ("groups" in proForma) throw new ScriptRunError(`${fn}: leave groups out of proForma; each option's pro forma reads that option's group only.`);
  }
  const raw = ctx.read<MassingCompareRaw>("civil.massing_compare", massingCompareReadInput(ctx, parcelId, fitSpec, fn));
  const priced = proForma === undefined ? null : onCompleteWorking(ctx, fn, (model) => raw.rows.map((r) => {
    try {
      return schematicProForma(model, { ...proForma, groups: [r.groupId], ignore: [...new Set([...(proForma.ignore ?? []), ROOF_USE])] });
    } catch (err) {
      throw new ScriptRunError(`${fn}: proForma: ${err instanceof Error ? err.message : String(err)}`);
    }
  }), `${fn} with proForma counts every floor and unit in each option: set reads: { all: true } and run the script again.`);
  return {
    schema: "civil-massing-compare/1",
    basis: raw.basis, parcelId: raw.parcelId, parcelName: raw.parcelName, parcelArea: areaOrNull(raw.parcelAreaMm2), display: raw.display,
    rows: raw.rows.map((r, i) => {
      const fit = fitOut(r.fit);
      const report = priced?.[i];
      const notAvailable: { column: "units" | "cost"; reason: string }[] = [];
      let units: number | null = null;
      let cost: MassingComparisonRow["cost"] = null;
      if (!report) {
        notAvailable.push({ column: "units", reason: UNITS_NOT_GIVEN }, { column: "cost", reason: COST_NOT_GIVEN });
      } else {
        const modelled = report.sources.filter((s) => s.quantity === "units" && s.source === "model");
        // The pro forma leaves out a dwelling it can't give a use, with a warning: a partial count is no count.
        const unassigned = report.warnings.find((w) => w.code === "unassigned_count" && w.quantity === "units");
        if (unassigned) notAvailable.push({ column: "units", reason: `${UNITS_PARTIAL} ${unassigned.message}` });
        else if (modelled.length === 0) notAvailable.push({ column: "units", reason: UNITS_NOT_MODELLED });
        else units = modelled.reduce((sum, s) => sum + (s.count ?? 0), 0);
        // Area measured is not area priced: a use with floor area here and no hardCost would cost nothing.
        const unpriced = report.total.byUse.filter((l) => measureIn(l.gsf, "mm2") > 0 && proForma?.uses[l.use]?.hardCost === undefined).map((l) => l.use);
        // Floors without a matching use never reach byUse. A missing unit or stall count only
        // affects this cost column if the hard cost itself is priced by that count.
        const needsCount = (use: string, quantity: ProFormaSource["quantity"] | undefined) => {
          const rate = proForma?.uses[use]?.hardCost;
          return rate !== undefined && rate.amount.minor !== 0 && ((quantity === "units" && rate.per === "unit") || (quantity === "stalls" && rate.per === "stall"));
        };
        const omitted = report.warnings.find((w) => {
          if (w.code === "unassigned_count" || w.code === "negative_count") return report.total.byUse.some(({ use }) => needsCount(use, w.quantity));
          return w.code === "unmapped_occupancy" || w.code === "missing_occupancy" || w.code === "zero_area";
        });
        const missing = report.sources.find((s) => s.source === "none" && s.use && needsCount(s.use, s.quantity));
        if (omitted) notAvailable.push({ column: "cost", reason: omitted.message });
        else if (report.total.gsf.value > 0 && report.total.existing.gsf.value >= report.total.gsf.value) notAvailable.push({ column: "cost", reason: COST_ALL_EXISTING });
        else if (missing) notAvailable.push({ column: "cost", reason: `The hard cost for ${missing.use} needs a count of ${missing.quantity}.` });
        else if (measureIn(report.total.gsf, "mm2") <= 0) notAvailable.push({ column: "cost", reason: COST_NO_AREA });
        else if (unpriced.length > 0) notAvailable.push({ column: "cost", reason: costUnpriced(unpriced) });
        else cost = { currency: report.currency, hardCost: report.total.hardCost, totalDevelopmentCost: report.total.totalDevelopmentCost };
      }
      const w = r.worstBreach;
      return {
        option: r.groupId, label: fit.groupName ?? r.groupId, envelope: fit.envelope, state: fit.state,
        storeys: fit.storeys, height: fit.height, grossArea: fit.grossArea, footprint: fit.footprint, coveragePct: r.coveragePct,
        target: fit.target, breachCount: r.breachCount,
        worstBreach: w === null ? null : { control: w.control, message: w.message, over: w.overMm !== null ? len(w.overMm) : w.overMm2 !== null ? area(w.overMm2) : null, overShare: w.overShare },
        units, cost, notAvailable, reasons: fit.reasons, fit,
      };
    }),
  };
}

function planPoints(points: readonly PlanPoint[] | undefined, what = "outline"): Vec2[] {
  if (!isReadonlyArray(points)) throw new ScriptRunError(`${FN}: ${what} is a list of plan points, { x: units.ft(0), y: units.ft(0) }, …`);
  return points.map((p: PlanPoint, i) => {
    if (!p || typeof p !== "object") throw new ScriptRunError(`${FN}: ${what} point ${i + 1} is not a point.`);
    return { x: lengthMm(p.x, `${what} point ${i + 1} x`, FN), y: lengthMm(p.y, `${what} point ${i + 1} y`, FN) };
  });
}

function planHoles(holes: readonly (readonly PlanPoint[])[] | undefined, what: string): Vec2[][] {
  if (holes === undefined) return [];
  if (!isReadonlyArray(holes)) throw new ScriptRunError(`${FN}: ${what} holes must be a list of polygon outlines (each a list of plan points).`);
  if (holes.length > MAX_HOLES) throw new ScriptRunError(`${FN}: ${what} has ${holes.length} holes, more than the ${MAX_HOLES} one slab takes.`);
  return holes.map((ring, i) => planPoints(ring, `${what} hole ${i + 1}`));
}

function checkedBuildingName(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.trim().length > 80) {
    throw new ScriptRunError(`${FN}: ${what} must be non-empty text, at most 80 characters.`);
  }
  return value.trim();
}

interface CheckedBand {
  readonly use: string;
  readonly storeys: number;
  readonly floorToFloorMm: number;
  readonly insetMm: number;
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly floorAreaMm2: number;
}

interface CheckedBuilding {
  readonly labelName: string;
  /** Written as `development.building` when set (always in multi-building mode; only when `building` is given in single-building mode). */
  readonly tagName: string | null;
  readonly thicknessMm: number;
  readonly roof: boolean;
  readonly baseMm: number;
  readonly highestMm: number;
  readonly storeys: number;
  readonly bands: readonly CheckedBand[];
}

export const massing = {
  /**
   * A massing option: floors stacked from a plan outline (with optional courtyard/lightwell `holes`) or multiple
   * `buildings` in bands of storeys, as ordinary slabs tagged with their use (`struct.occupancy`, and
   * `development.building` when named) in a group of their own, with a roof slab on top. Each band has a storey count,
   * a use, a floor-to-floor height, an optional inset from the outline (a tower on a podium), and optional band `holes`
   * (for example, a solid podium under a courtyard residential block). Reports storeys, height and net gross area
   * against an optional target, per-building totals, and, given `envelope`, the fit in the parcel's zoning envelope
   * (`civil.massing_fit`: setbacks, height, coverage, FAR). It never trims: an option that breaks the envelope is drawn
   * as asked and each breach says by how much and where. Run each option on its own branch to compare them.
   */
  stackFloors(ctx: ScriptContext, spec: StackFloorsSpec): StackedOption {
    if (!spec || typeof spec !== "object") throw new ScriptRunError(`${FN}(ctx, spec) takes your script's ctx, then { outline, level, bands, group } or { buildings, level, group }.`);
    assertKnownOptions(spec, STACK_OPTIONS, FN);
    if (typeof spec.group !== "string" || spec.group.trim() === "") throw new ScriptRunError(`${FN}: name the group the option's slabs go in (group: "massing-option-a").`);
    if (spec.groupName !== undefined && typeof spec.groupName !== "string") throw new ScriptRunError(`${FN}: groupName must be text.`);
    if (spec.roof !== undefined && typeof spec.roof !== "boolean") throw new ScriptRunError(`${FN}: roof must be true or false.`);
    if (spec.envelope !== undefined) {
      if (!spec.envelope || typeof spec.envelope !== "object") throw new ScriptRunError(`${FN}: envelope is { parcel, controls }.`);
      assertKnownOptions(spec.envelope, ENVELOPE_OPTIONS, `${FN} envelope`);
    }
    const defaultThicknessMm = spec.thickness === undefined ? 300 : lengthMm(spec.thickness, "thickness", FN);
    if (defaultThicknessMm <= 0) throw new ScriptRunError(`${FN}: thickness must be more than zero.`);
    const defaultBaseMm = spec.baseOffset === undefined ? 0 : lengthMm(spec.baseOffset, "baseOffset", FN);
    const defaultRoof = spec.roof ?? true;
    const targetMm2 = spec.target === undefined ? undefined : areaMm2(spec.target, "target", FN);
    const unitSystem = onWorkingIfAny(ctx, unitSystemOf);
    const groupDisplayName = (spec.groupName?.trim() || spec.group.trim()).slice(0, 80);

    const hasMulti = spec.buildings !== undefined;
    const hasSingle = spec.outline !== undefined || spec.bands !== undefined || spec.holes !== undefined || spec.building !== undefined;
    if (hasMulti && hasSingle) {
      throw new ScriptRunError(`${FN}: give either outline and bands (for one building) or buildings (for a multi-building option), not both.`);
    }

    const rawBuildings: {
      readonly prefix: string;
      readonly labelName: string;
      readonly tagName: string | null;
      readonly outline: readonly PlanPoint[] | undefined;
      readonly holes: readonly (readonly PlanPoint[])[] | undefined;
      readonly bands: readonly MassingBandSpec[] | undefined;
      readonly thicknessMm: number;
      readonly roof: boolean;
      readonly baseMm: number;
    }[] = [];

    if (hasMulti) {
      if (!isReadonlyArray(spec.buildings) || spec.buildings.length === 0) {
        throw new ScriptRunError(`${FN}: buildings must be a list of at least one building, { name, outline, bands }.`);
      }
      if (spec.buildings.length > MAX_BUILDINGS) {
        throw new ScriptRunError(`${FN}: ${spec.buildings.length} buildings is more than the ${MAX_BUILDINGS} one massing option takes.`);
      }
      const seenNames = new Set<string>();
      for (const [i, b] of spec.buildings.entries()) {
        const prefix = `building ${i + 1}`;
        if (!b || typeof b !== "object") throw new ScriptRunError(`${FN}: ${prefix} is not { name, outline, bands }.`);
        assertKnownOptions(b, BUILDING_OPTIONS, `${FN} ${prefix}`);
        const bName = checkedBuildingName(b.name, `${prefix} name`);
        if (seenNames.has(bName)) throw new ScriptRunError(`${FN}: building name "${bName}" is used more than once. Give each building a distinct name.`);
        seenNames.add(bName);
        if (b.roof !== undefined && typeof b.roof !== "boolean") throw new ScriptRunError(`${FN}: ${prefix} roof must be true or false.`);
        const bThicknessMm = b.thickness === undefined ? defaultThicknessMm : lengthMm(b.thickness, `${prefix} thickness`, FN);
        if (bThicknessMm <= 0) throw new ScriptRunError(`${FN}: ${prefix} thickness must be more than zero.`);
        const bBaseMm = b.baseOffset === undefined ? defaultBaseMm : lengthMm(b.baseOffset, `${prefix} baseOffset`, FN);
        rawBuildings.push({
          prefix: `${prefix} ("${bName}") `,
          labelName: bName,
          tagName: bName,
          outline: b.outline,
          holes: b.holes,
          bands: b.bands,
          thicknessMm: bThicknessMm,
          roof: b.roof ?? defaultRoof,
          baseMm: bBaseMm,
        });
      }
    } else {
      const singleTag = spec.building === undefined ? null : checkedBuildingName(spec.building, "building");
      rawBuildings.push({
        prefix: "",
        labelName: singleTag ?? groupDisplayName,
        tagName: singleTag,
        outline: spec.outline,
        holes: spec.holes,
        bands: spec.bands,
        thicknessMm: defaultThicknessMm,
        roof: defaultRoof,
        baseMm: defaultBaseMm,
      });
    }

    // Every building and band checked before anything is written, so a bad spec leaves the model as it was.
    let totalFloorSlabs = 0;
    const checkedBuildings: CheckedBuilding[] = rawBuildings.map((rb) => {
      const outline = planPoints(rb.outline, `${rb.prefix}outline`);
      const problem = planOutlineProblem(outline);
      if (problem) throw new ScriptRunError(`${FN}: ${rb.prefix}the outline can't be built on: ${problem}.`);
      const baseHoles = planHoles(rb.holes, `${rb.prefix}outline`);
      if (baseHoles.length > 0) {
        const holeProblem = areaRingsProblem(outline, baseHoles);
        if (holeProblem) throw new ScriptRunError(`${FN}: ${rb.prefix}outline holes can't be built on: ${holeProblem}.`);
      }
      if (!isReadonlyArray(rb.bands) || rb.bands.length === 0) {
        throw new ScriptRunError(`${FN}: ${rb.prefix}give at least one band, { storeys, use, floorToFloor }.`);
      }
      let buildingStoreys = 0;
      const checkedBands: CheckedBand[] = rb.bands.map((band, i) => {
        const what = `${rb.prefix}band ${i + 1}`;
        if (!band || typeof band !== "object") throw new ScriptRunError(`${FN}: ${what} is not { storeys, use, floorToFloor }.`);
        assertKnownOptions(band, BAND_OPTIONS, `${FN} ${what}`);
        if (!Number.isInteger(band.storeys) || band.storeys < 1) throw new ScriptRunError(`${FN}: ${what} storeys must be a whole number, 1 or more.`);
        buildingStoreys += band.storeys;
        totalFloorSlabs += band.storeys;
        if (typeof band.use !== "string" || band.use.trim() === "" || band.use.length > 120) throw new ScriptRunError(`${FN}: ${what} needs its use as text ("residential"), at most 120 characters.`);
        const use = band.use.trim();
        if (use.startsWith(ROOF_USE_PREFIX)) throw new ScriptRunError(`${FN}: ${what} needs a floor use. Uses starting with "${ROOF_USE_PREFIX}" are reserved for roofs, which add no floor area. The roof slab is added automatically unless roof is false.`);
        const floorToFloorMm = lengthMm(band.floorToFloor, `${what} floorToFloor`, FN);
        if (floorToFloorMm <= rb.thicknessMm) throw new ScriptRunError(`${FN}: ${what} floorToFloor must be more than the slab thickness.`);
        const insetMm = band.inset === undefined ? 0 : lengthMm(band.inset, `${what} inset`, FN);
        if (insetMm < 0) throw new ScriptRunError(`${FN}: ${what} inset can't be negative.`);
        const inset = insetPlanOutline(outline, insetMm, unitSystem);
        if (!inset.ok) throw new ScriptRunError(`${FN}: ${what}: ${inset.message}`);
        const bandHoles = band.holes !== undefined ? planHoles(band.holes, what) : baseHoles;
        if (bandHoles.length > 0) {
          const holeProblem = areaRingsProblem(inset.points, bandHoles);
          if (holeProblem) {
            const hint = band.holes === undefined && insetMm > 0
              ? " Use a smaller inset or pass explicit holes for this band."
              : "";
            throw new ScriptRunError(`${FN}: ${what}: ${holeProblem}.${hint}`);
          }
        }
        const floorAreaMm2 = polygonAreaAndCentroid(inset.points, bandHoles).areaMm2;
        if (!Number.isFinite(floorAreaMm2) || floorAreaMm2 <= 0) {
          throw new ScriptRunError(`${FN}: ${what}: the outline minus its holes leaves no floor area.`);
        }
        return { use, storeys: band.storeys, floorToFloorMm, insetMm, outline: inset.points, holes: bandHoles, floorAreaMm2 };
      });
      const highestMm = rb.baseMm + checkedBands.reduce((height, band) => height + band.storeys * band.floorToFloorMm, 0)
        - (rb.roof === false ? checkedBands[checkedBands.length - 1]?.floorToFloorMm ?? 0 : 0);
      if (Math.max(Math.abs(rb.baseMm), Math.abs(highestMm)) > PLACEMENT_MAX_OFFSET_MM) {
        throw new ScriptRunError(`${FN}: ${rb.prefix}keep every floor within ${lengthText(PLACEMENT_MAX_OFFSET_MM, unitSystem)} of its level.`);
      }
      return {
        labelName: rb.labelName,
        tagName: rb.tagName,
        thicknessMm: rb.thicknessMm,
        roof: rb.roof,
        baseMm: rb.baseMm,
        highestMm,
        storeys: buildingStoreys,
        bands: checkedBands,
      };
    });

    if (totalFloorSlabs > MAX_STOREYS) throw new ScriptRunError(`${FN}: ${totalFloorSlabs} floor slabs is more than the ${MAX_STOREYS} one stack takes.`);
    const level = levelOf(ctx, spec.level, `${FN}: the level`);

    // Never add to or replace an option already drawn.
    const existing = onWorkingIfAny(ctx, (model) => model.elements[spec.group]?.kind);
    if (existing && existing !== "organization") throw new ScriptRunError(`${FN}: "${spec.group}" is a ${existing}, not a group. Pick a new group id.`);
    if (existing) {
      // The group record can be in the script slice without its slabs.
      // Only reuse a group once we can rule out members elsewhere.
      const count = onCompleteWorking(ctx, FN, (model) => [...explicitGroupMemberIds(model.elements, spec.group)].length);
      if (count > 0) throw new ScriptRunError(`${FN}: group "${spec.group}" already holds ${count} element${count === 1 ? "" : "s"}. An option goes in a group of its own: pick a new group id, or delete what is there first.`);
    }

    return withWorkingEdits(ctx, FN, () => {
      if (!existing) {
        ctx.edit({ type: "create_group", groupId: spec.group, name: groupDisplayName, ...(spec.visibility !== undefined ? { defaultVisibility: spec.visibility } : {}) });
      }

      const fitLabel = (prefix: string, detail: string) => {
        const space = ELEMENT_LABEL_MAX_LENGTH - prefix.length - 1;
        return space > 1 ? prefix + (detail.length > space ? detail.slice(0, space - 1) + "…" : detail) + ")" : prefix.slice(0, ELEMENT_LABEL_MAX_LENGTH);
      };
      const slabLabel = (tagName: string | null, storey: number, use: string) => {
        const head = tagName ? `${groupDisplayName} / ${tagName}` : groupDisplayName;
        return fitLabel(`${head}: storey ${storey} (`, use);
      };
      const roofLabel = (tagName: string | null) => {
        const text = tagName ? `${groupDisplayName} / ${tagName}: roof` : `${groupDisplayName}: roof`;
        return text.length > ELEMENT_LABEL_MAX_LENGTH ? text.slice(0, ELEMENT_LABEL_MAX_LENGTH - 1) + "…" : text;
      };
      const slab = (
        outlinePts: readonly Vec2[],
        holePts: readonly (readonly Vec2[])[],
        offsetMm: number,
        use: string,
        label: string,
        thicknessMm: number,
        tagName: string | null,
      ): string => {
        const holes = holePts.length > 0 ? { holes: holePts.map((h) => h.map((p) => ({ x: p.x, y: p.y }))) } : {};
        const values: Record<string, string> = tagName ? { "struct.occupancy": use, [BUILDING_KEY]: tagName } : { "struct.occupancy": use };
        const command: CreateElement = {
          type: "create_element", elementId: ctx.id("slab"), levelId: level, kind: "slab",
          placement: { kind: "area", outline: outlinePts.map((p) => ({ x: p.x, y: p.y })), ...holes },
          ...(Math.abs(offsetMm) <= CREATE_MAX_BASE_OFFSET_MM ? { baseOffsetMm: offsetMm } : {}), size: { thicknessMm }, values, label,
        };
        ctx.edit(command);
        // Beyond the short create offset, place the slab with the same
        // command used to raise an existing floor, within this same undo step.
        if (Math.abs(offsetMm) > CREATE_MAX_BASE_OFFSET_MM) {
          ctx.edit({ type: "set_element_placement", elementId: command.elementId,
            placement: { kind: "area", levelId: level, outline: outlinePts.map(({ x, y }) => ({ x, y })), ...holes, offsetMm, vertical: "top" } });
        }
        return command.elementId;
      };

      const allSlabIds: string[] = [];
      const allRoofIds: string[] = [];
      const allBandRows: StackedBandResult[] = [];
      const buildingResults: StackedBuildingResult[] = [];
      let totalGrossMm2 = 0;
      let minBaseMm = Infinity;
      let maxTopMm = -Infinity;

      for (const b of checkedBuildings) {
        const bSlabIds: string[] = [];
        const bBandRows: StackedBandResult[] = [];
        let atMm = b.baseMm;
        let storey = 0;
        let bGrossMm2 = 0;
        for (const band of b.bands) {
          const ids: string[] = [];
          for (let s = 0; s < band.storeys; s++) {
            storey++;
            ids.push(slab(band.outline, band.holes, atMm, band.use, slabLabel(b.tagName, storey, band.use), b.thicknessMm, b.tagName));
            atMm += band.floorToFloorMm;
            bGrossMm2 += band.floorAreaMm2;
          }
          bSlabIds.push(...ids);
          bBandRows.push({
            use: band.use,
            storeys: band.storeys,
            floorToFloor: len(band.floorToFloorMm),
            inset: len(band.insetMm),
            floorArea: area(band.floorAreaMm2),
            holeCount: band.holes.length,
            slabIds: ids,
          });
        }
        const top = b.bands[b.bands.length - 1];
        const bRoofId = !b.roof || !top ? null : slab(top.outline, top.holes, atMm, ROOF_USE, roofLabel(b.tagName), b.thicknessMm, b.tagName);
        const bTopMm = bRoofId || !top ? atMm : atMm - top.floorToFloorMm;
        minBaseMm = Math.min(minBaseMm, b.baseMm);
        maxTopMm = Math.max(maxTopMm, bTopMm);
        totalGrossMm2 += bGrossMm2;
        allSlabIds.push(...bSlabIds);
        if (bRoofId) allRoofIds.push(bRoofId);
        allBandRows.push(...bBandRows);
        buildingResults.push({
          name: b.labelName,
          slabIds: bSlabIds,
          roofId: bRoofId,
          storeys: b.storeys,
          height: len(bTopMm - b.baseMm),
          grossArea: area(bGrossMm2),
          bands: bBandRows,
        });
      }

      ctx.edit({ type: "assign_elements_to_group", groupId: spec.group, ids: [...allSlabIds, ...allRoofIds] });

      const fit = spec.envelope === undefined ? null : readMassingFit(ctx, spec.envelope.parcel, {
        group: spec.group,
        ...(spec.envelope.controls !== undefined ? { controls: spec.envelope.controls } : {}),
        ...(spec.envelope.buildableZone !== undefined ? { buildableZone: spec.envelope.buildableZone } : {}),
        ...(spec.envelope.display !== undefined ? { display: spec.envelope.display } : {}),
        ...(spec.target !== undefined ? { target: spec.target } : {}),
      }, FN);
      const maxStoreys = Math.max(...buildingResults.map((b) => b.storeys));
      return {
        group: spec.group,
        slabIds: allSlabIds,
        roofId: allRoofIds[0] ?? null,
        roofIds: allRoofIds,
        storeys: maxStoreys,
        height: len(maxTopMm - minBaseMm),
        grossArea: area(totalGrossMm2),
        bands: allBandRows,
        buildings: buildingResults,
        target: targetMm2 === undefined ? null : { area: area(targetMm2), difference: area(totalGrossMm2 - targetMm2), met: totalGrossMm2 >= targetMm2 },
        envelope: fit?.envelope ?? "unknown",
        breaches: fit?.breaches ?? [],
        fit,
      };
    });
  },
};
