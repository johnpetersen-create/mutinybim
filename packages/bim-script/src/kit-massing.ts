// SPDX-License-Identifier: Apache-2.0
import { CREATE_MAX_BASE_OFFSET_MM, ELEMENT_LABEL_MAX_LENGTH, PLACEMENT_MAX_OFFSET_MM, lengthText, explicitGroupMemberIds, isReadonlyArray, insetPlanOutline, planOutlineProblem, polygonAreaAndCentroid, unitSystemOf, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";

type CreateElement = Extract<Command, { type: "create_element" }>;
import type { PlanPoint } from "./kit-building";
import type { CivilYieldStudySpec } from "./kit-civil";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking, onWorkingIfAny, withWorkingEdits } from "./working";

/**
 * Massing options as reviewable scripts (#2290, first slice). `building.stackFloors` turns a plan outline and bands
 * of storeys into ordinary slabs, tagged with their use, in a group of their own, so every read that measures slabs
 * (planArea, cost.proForma, schedules) works on the option. It never trims: an option that breaks the zoning envelope
 * is written as drawn and reported with by how much and where (`civil.massing_fit`, the same envelope the site yield
 * study reads).
 */

/** One band of storeys: how many, their use, their floor-to-floor height and an optional inset from the outline. */
export interface MassingBandSpec {
  /** Whole storeys, 1 or more. */
  readonly storeys: number;
  /** The floors' use, written as `struct.occupancy` ("retail", "residential", "office"): what cost.proForma reads. */
  readonly use: string;
  readonly floorToFloor: Measure;
  /** How far each edge moves in from the outline for this band (a tower on a podium). Measured from the outline, not from the band below. Default 0. */
  readonly inset?: Measure;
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
  /** The ground outline, in plan. A simple polygon: one that crosses itself is refused. */
  readonly outline: readonly PlanPoint[];
  /** The level the stack starts on (id, or the name of one level). */
  readonly level: string;
  /** Bottom to top. */
  readonly bands: readonly MassingBandSpec[];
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

export interface StackedOption {
  readonly group: string;
  /** The floor slabs, bottom to top. */
  readonly slabIds: readonly string[];
  readonly roofId: string | null;
  readonly storeys: number;
  /** Top of the first floor to the top of the roof slab (without a roof, to the top of the highest floor), as `civil.massing_fit` measures it. */
  readonly height: Measure;
  readonly grossArea: Measure;
  readonly bands: readonly { readonly use: string; readonly storeys: number; readonly floorToFloor: Measure; readonly inset: Measure; readonly floorArea: Measure; readonly slabIds: readonly string[] }[];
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
  /** Default: the model's unit system. */
  readonly display?: "imperial" | "metric";
  readonly target?: Measure;
}

const STACK_OPTIONS = knownOptionKeys<StackFloorsSpec>({ outline: true, level: true, bands: true, group: true, groupName: true, visibility: true, thickness: true, roof: true, baseOffset: true, target: true, envelope: true });
const BAND_OPTIONS = knownOptionKeys<MassingBandSpec>({ storeys: true, use: true, floorToFloor: true, inset: true });
const ENVELOPE_OPTIONS = knownOptionKeys<MassingEnvelopeSpec>({ parcel: true, controls: true, buildableZone: true, display: true });
const CONTROL_OPTIONS = knownOptionKeys<NonNullable<CivilYieldStudySpec["controls"]>>({ maxHeight: true, maxFar: true, maxCoveragePct: true });
const FIT_OPTIONS = knownOptionKeys<MassingFitSpec>({ group: true, controls: true, buildableZone: true, display: true, target: true });

const MAX_STOREYS = 200;
// Keep the kit independent of the optional Civil pack. Its massing_fit
// read reserves this prefix for slabs that set height but add no floor area.
const ROOF_USE_PREFIX = "struct.roof";
const ROOF_USE = `${ROOF_USE_PREFIX}_ordinary`;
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

/** The `civil.massing_fit` read's input, as `civil.massingFit` sends it and a massing fit block stores it (mm, mm²). */
export function massingFitReadInput(ctx: ScriptContext, parcelId: string, spec: MassingFitSpec, fn: string) {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${fn} takes the parcel id, then { group, controls, … }.`);
  assertKnownOptions(spec, FIT_OPTIONS, fn);
  if (typeof parcelId !== "string" || parcelId.trim() === "") throw new ScriptRunError(`${fn}: name the parcel (a civil.parcel zone) by its id.`);
  if (typeof spec.group !== "string" || spec.group.trim() === "") throw new ScriptRunError(`${fn}: name the group that holds the option.`);
  const controls = controlsIn(spec.controls, fn);
  return {
    parcelId,
    groupId: spec.group,
    display: spec.display ?? onWorkingIfAny(ctx, unitSystemOf) ?? "imperial",
    ...(spec.buildableZone !== undefined ? { buildableZoneId: spec.buildableZone } : {}),
    ...(controls !== undefined ? { controls } : {}),
    ...(spec.target !== undefined ? { targetGrossMm2: areaMm2(spec.target, "target", fn) } : {}),
  };
}

/** Reads one option's fit (`civil.massing_fit`). */
export function readMassingFit(ctx: ScriptContext, parcelId: string, spec: MassingFitSpec, fn = "civil.massingFit"): MassingFit {
  return fitOut(ctx.read<MassingFitRaw>("civil.massing_fit", massingFitReadInput(ctx, parcelId, spec, fn)));
}

function planPoints(points: readonly PlanPoint[] | undefined): Vec2[] {
  if (!isReadonlyArray(points)) throw new ScriptRunError(`${FN}: outline is a list of plan points, { x: units.ft(0), y: units.ft(0) }, …`);
  return points.map((p: PlanPoint, i) => {
    if (!p || typeof p !== "object") throw new ScriptRunError(`${FN}: outline point ${i + 1} is not a point.`);
    return { x: lengthMm(p.x, `outline point ${i + 1} x`, FN), y: lengthMm(p.y, `outline point ${i + 1} y`, FN) };
  });
}

export const massing = {
  /**
   * A massing option: floors stacked from a plan outline in bands of storeys, as ordinary slabs tagged with their use
   * (`struct.occupancy`) in a group of their own, with a roof slab on top. Each band has a storey count, a use, a
   * floor-to-floor height and an optional inset from the outline (a tower on a podium). Reports storeys, height and
   * gross area against an optional target, and, given `envelope`, the fit in the parcel's zoning envelope
   * (`civil.massing_fit`: setbacks, height, coverage, FAR). It never trims: an option that breaks the envelope is drawn
   * as asked and each breach says by how much and where. Run each option on its own branch to compare them.
   */
  stackFloors(ctx: ScriptContext, spec: StackFloorsSpec): StackedOption {
    if (!spec || typeof spec !== "object") throw new ScriptRunError(`${FN}(ctx, spec) takes your script's ctx, then { outline, level, bands, group }.`);
    assertKnownOptions(spec, STACK_OPTIONS, FN);
    const outline = planPoints(spec.outline);
    const problem = planOutlineProblem(outline);
    if (problem) throw new ScriptRunError(`${FN}: the outline can't be built on: ${problem}.`);
    if (!isReadonlyArray(spec.bands) || spec.bands.length === 0) throw new ScriptRunError(`${FN}: give at least one band, { storeys, use, floorToFloor }.`);
    if (typeof spec.group !== "string" || spec.group.trim() === "") throw new ScriptRunError(`${FN}: name the group the option's slabs go in (group: "massing-option-a").`);
    if (spec.envelope !== undefined) {
      if (!spec.envelope || typeof spec.envelope !== "object") throw new ScriptRunError(`${FN}: envelope is { parcel, controls }.`);
      assertKnownOptions(spec.envelope, ENVELOPE_OPTIONS, `${FN} envelope`);
    }
    const thicknessMm = spec.thickness === undefined ? 300 : lengthMm(spec.thickness, "thickness", FN);
    if (thicknessMm <= 0) throw new ScriptRunError(`${FN}: thickness must be more than zero.`);
    const baseMm = spec.baseOffset === undefined ? 0 : lengthMm(spec.baseOffset, "baseOffset", FN);
    const targetMm2 = spec.target === undefined ? undefined : areaMm2(spec.target, "target", FN);

    // Every band checked before anything is written, so a bad band leaves the model as it was.
    let total = 0;
    const bands = spec.bands.map((band, i) => {
      const what = `band ${i + 1}`;
      if (!band || typeof band !== "object") throw new ScriptRunError(`${FN}: ${what} is not { storeys, use, floorToFloor }.`);
      assertKnownOptions(band, BAND_OPTIONS, `${FN} ${what}`);
      if (!Number.isInteger(band.storeys) || band.storeys < 1) throw new ScriptRunError(`${FN}: ${what} storeys must be a whole number, 1 or more.`);
      total += band.storeys;
      if (typeof band.use !== "string" || band.use.trim() === "" || band.use.length > 120) throw new ScriptRunError(`${FN}: ${what} needs its use as text ("residential"), at most 120 characters.`);
      const use = band.use.trim();
      if (use.startsWith(ROOF_USE_PREFIX)) throw new ScriptRunError(`${FN}: ${what} needs a floor use. Uses starting with "${ROOF_USE_PREFIX}" are reserved for roofs, which add no floor area. The roof slab is added automatically unless roof is false.`);
      const floorToFloorMm = lengthMm(band.floorToFloor, `${what} floorToFloor`, FN);
      if (floorToFloorMm <= thicknessMm) throw new ScriptRunError(`${FN}: ${what} floorToFloor must be more than the slab thickness.`);
      const insetMm = band.inset === undefined ? 0 : lengthMm(band.inset, `${what} inset`, FN);
      if (insetMm < 0) throw new ScriptRunError(`${FN}: ${what} inset can't be negative.`);
      const inset = insetPlanOutline(outline, insetMm, onWorkingIfAny(ctx, unitSystemOf));
      if (!inset.ok) throw new ScriptRunError(`${FN}: ${what}: ${inset.message}`);
      const floorAreaMm2 = Math.abs(polygonAreaAndCentroid(inset.points).areaMm2);
      return { use, storeys: band.storeys, floorToFloorMm, insetMm, outline: inset.points, floorAreaMm2 };
    });
    if (total > MAX_STOREYS) throw new ScriptRunError(`${FN}: ${total} storeys is more than the ${MAX_STOREYS} one stack takes.`);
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
    const highest = baseMm + bands.reduce((height, band) => height + band.storeys * band.floorToFloorMm, 0)
      - (spec.roof === false ? bands[bands.length - 1]?.floorToFloorMm ?? 0 : 0);
    if (Math.max(Math.abs(baseMm), Math.abs(highest)) > PLACEMENT_MAX_OFFSET_MM) {
      throw new ScriptRunError(`${FN}: keep every floor within ${lengthText(PLACEMENT_MAX_OFFSET_MM, onWorkingIfAny(ctx, unitSystemOf))} of its level.`);
    }
    if (spec.groupName !== undefined && typeof spec.groupName !== "string") throw new ScriptRunError(`${FN}: groupName must be text.`);
    const name = (spec.groupName?.trim() || spec.group.trim()).slice(0, 80);
    return withWorkingEdits(ctx, FN, () => {
      if (!existing) {
        ctx.edit({ type: "create_group", groupId: spec.group, name, ...(spec.visibility !== undefined ? { defaultVisibility: spec.visibility } : {}) });
      }

      // Preserve the storey number and retain the full use in the slab's values.
      const slabLabel = (storey: number, use: string) => {
        const prefix = `${name}: storey ${storey} (`;
        const space = ELEMENT_LABEL_MAX_LENGTH - prefix.length - 1;
        return prefix + (use.length > space ? use.slice(0, space - 1) + "…" : use) + ")";
      };
      const slab = (outlinePts: readonly Vec2[], offsetMm: number, use: string, label: string): string => {
        const command: CreateElement = {
          type: "create_element", elementId: ctx.id("slab"), levelId: level, kind: "slab",
          placement: { kind: "area", outline: outlinePts.map((p) => ({ x: p.x, y: p.y })) },
          ...(Math.abs(offsetMm) <= CREATE_MAX_BASE_OFFSET_MM ? { baseOffsetMm: offsetMm } : {}), size: { thicknessMm }, values: { "struct.occupancy": use }, label,
        };
        ctx.edit(command);
        // Beyond the short create offset, place the slab with the same
        // command used to raise an existing floor, within this same undo step.
        if (Math.abs(offsetMm) > CREATE_MAX_BASE_OFFSET_MM) {
          ctx.edit({ type: "set_element_placement", elementId: command.elementId,
            placement: { kind: "area", levelId: level, outline: outlinePts.map(({ x, y }) => ({ x, y })), offsetMm, vertical: "top" } });
        }
        return command.elementId;
      };
      const slabIds: string[] = [];
      const bandRows: StackedOption["bands"][number][] = [];
      let atMm = baseMm;
      let storey = 0;
      let grossMm2 = 0;
      for (const band of bands) {
        const ids: string[] = [];
        for (let s = 0; s < band.storeys; s++) {
          storey++;
          ids.push(slab(band.outline, atMm, band.use, slabLabel(storey, band.use)));
          atMm += band.floorToFloorMm;
          grossMm2 += band.floorAreaMm2;
        }
        slabIds.push(...ids);
        bandRows.push({ use: band.use, storeys: band.storeys, floorToFloor: len(band.floorToFloorMm), inset: len(band.insetMm), floorArea: area(band.floorAreaMm2), slabIds: ids });
      }
      const top = bands[bands.length - 1];
      const roofId = spec.roof === false || !top ? null : slab(top.outline, atMm, ROOF_USE, `${name}: roof`);
      ctx.edit({ type: "assign_elements_to_group", groupId: spec.group, ids: roofId ? [...slabIds, roofId] : slabIds });

      const fit = spec.envelope === undefined ? null : readMassingFit(ctx, spec.envelope.parcel, {
        group: spec.group,
        ...(spec.envelope.controls !== undefined ? { controls: spec.envelope.controls } : {}),
        ...(spec.envelope.buildableZone !== undefined ? { buildableZone: spec.envelope.buildableZone } : {}),
        ...(spec.envelope.display !== undefined ? { display: spec.envelope.display } : {}),
        ...(spec.target !== undefined ? { target: spec.target } : {}),
      }, FN);
      return {
        group: spec.group, slabIds, roofId, storeys: total,
        height: len((roofId || !top ? atMm : atMm - top.floorToFloorMm) - baseMm), grossArea: area(grossMm2), bands: bandRows,
        target: targetMm2 === undefined ? null : { area: area(targetMm2), difference: area(grossMm2 - targetMm2), met: grossMm2 >= targetMm2 },
        envelope: fit?.envelope ?? "unknown",
        breaches: fit?.breaches ?? [],
        fit,
      };
    });
  },
};
