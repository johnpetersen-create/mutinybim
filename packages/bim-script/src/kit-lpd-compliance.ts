// SPDX-License-Identifier: Apache-2.0
import {
  LPD_COMPLIANCE_CALC_ID,
  LPD_COMPLIANCE_SHEET_ID,
  lpdComplianceBlockOptions,
  type LpdAdditionalAllowanceCategory,
  type LpdBuildingType,
  type LpdCodeEdition,
  type LpdComplianceInput,
  type LpdSpaceType,
} from "@permitzip/bim-pack-electrical";
import { isReadonlyArray } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { documents } from "./kit-documents";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type {
  LpdAdditionalAllowanceCategory,
  LpdBuildingType,
  LpdCodeEdition,
  LpdSpaceType,
};

/** One itemized luminaire group contributing connected lighting power. */
export interface LpdFixtureSpec {
  readonly label: string;
  readonly count: number;
  readonly wattsEach: number;
}

/** Caller-supplied LPD allowance override (W/ft²) with explicit source citation. */
export interface LpdAllowanceOverrideSpec {
  readonly value: number;
  readonly source: string;
}

/** Explicit additional interior lighting power allowance (W) per ASHRAE 90.1 §9.5.2.2 / IECC §C405.3.2.2.1. */
export interface LpdAdditionalAllowanceSpec {
  readonly value: number;
  readonly source: string;
  readonly category: LpdAdditionalAllowanceCategory;
}

/** One space evaluated under the Space-by-Space Method. */
export interface LpdSpaceSpec {
  readonly id: string;
  readonly name: string;
  readonly spaceType: LpdSpaceType;
  /** Lighted floor area as an area Measure (e.g. `units.of("area", 2000, "ft2")`) or square feet number. */
  readonly area: Measure | number;
  /** Direct connected lighting wattage (W). Supply either `connectedWatts` or `fixtures`. */
  readonly connectedWatts?: number;
  /** Itemized luminaire schedule. Supply either `fixtures` or `connectedWatts`. */
  readonly fixtures?: readonly LpdFixtureSpec[];
  /** Optional W/ft² allowance override with explicit source citation. */
  readonly allowanceOverride?: LpdAllowanceOverrideSpec;
  /** Optional Room Cavity Ratio for Table 9.5.2.1-1 RCR threshold review flag. */
  readonly rcr?: number;
  /** Optional explicit additional interior lighting power allowance (never auto-invented). */
  readonly additionalAllowance?: LpdAdditionalAllowanceSpec;
}

/** Explicit Control Power Adjustment Factor (PAF) credit per ASHRAE 90.1 Table 9.6.3 / IECC Table C405.3.2.2.1. */
export interface LpdPafCreditSpec {
  readonly spaceId: string;
  /** Control Power Adjustment Factor (> 0 and <= 0.30). */
  readonly factor: number;
  readonly controlType: string;
  readonly source: string;
  /** Optional controlled lighting wattage (defaults to the space's full connected wattage). */
  readonly controlledWatts?: number;
}

/** Inputs for `electrical.lpdCompliance` (Building-Area or Space-by-Space Method). */
export interface LpdComplianceSpec {
  readonly edition: LpdCodeEdition;
  readonly method: "building_area" | "space_by_space";
  readonly projectName?: string;
  /** Building-Area Method building type (required when `method === "building_area"`). */
  readonly buildingType?: LpdBuildingType;
  /** Building-Area Method lighted floor area as an area Measure or square feet number. */
  readonly area?: Measure | number;
  /** Building-Area Method direct connected wattage (W). */
  readonly connectedWatts?: number;
  /** Building-Area Method itemized luminaire schedule. */
  readonly fixtures?: readonly LpdFixtureSpec[];
  /** Building-Area Method optional W/ft² allowance override with explicit source. */
  readonly allowanceOverride?: LpdAllowanceOverrideSpec;
  /** Space-by-Space Method space list (required when `method === "space_by_space"`). */
  readonly spaces?: readonly LpdSpaceSpec[];
  /** Space-by-Space Method optional Control PAF credits. */
  readonly pafCredits?: readonly LpdPafCreditSpec[];
}

/** Inputs for placing a live `electrical.lpd_compliance` calculation block on a sheet. */
export interface LpdComplianceBlockSpec extends LpdComplianceSpec {
  /** Target drawing sheet id or number. */
  readonly sheet: string;
  /** Placement origin on the sheet. */
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Optional explicit drawing item id. */
  readonly id?: string;
  /** Optional custom block title. */
  readonly title?: string;
  /** Optional block caption. */
  readonly caption?: string;
  /** Optional printed text size. */
  readonly textSize?: Measure;
}

const LPD_SPEC_KEYS = knownOptionKeys<LpdComplianceSpec>({
  edition: true,
  method: true,
  projectName: true,
  buildingType: true,
  area: true,
  connectedWatts: true,
  fixtures: true,
  allowanceOverride: true,
  spaces: true,
  pafCredits: true,
});

const LPD_BLOCK_KEYS = knownOptionKeys<LpdComplianceBlockSpec>({
  edition: true,
  method: true,
  projectName: true,
  buildingType: true,
  area: true,
  connectedWatts: true,
  fixtures: true,
  allowanceOverride: true,
  spaces: true,
  pafCredits: true,
  sheet: true,
  at: true,
  id: true,
  title: true,
  caption: true,
  textSize: true,
});

const FIXTURE_KEYS = knownOptionKeys<LpdFixtureSpec>({ label: true, count: true, wattsEach: true });
const OVERRIDE_KEYS = knownOptionKeys<LpdAllowanceOverrideSpec>({ value: true, source: true });
const ADDITIONAL_KEYS = knownOptionKeys<LpdAdditionalAllowanceSpec>({ value: true, source: true, category: true });
const SPACE_KEYS = knownOptionKeys<LpdSpaceSpec>({
  id: true,
  name: true,
  spaceType: true,
  area: true,
  connectedWatts: true,
  fixtures: true,
  allowanceOverride: true,
  rcr: true,
  additionalAllowance: true,
});
const PAF_KEYS = knownOptionKeys<LpdPafCreditSpec>({
  spaceId: true,
  factor: true,
  controlType: true,
  source: true,
  controlledWatts: true,
});
const AT_KEYS = knownOptionKeys<LpdComplianceBlockSpec["at"]>({ x: true, y: true });

function areaSqftOf(value: Measure | number | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "object" && value !== null && value.kind === "area") {
    return measureIn(value, "ft2");
  }
  throw new ScriptRunError(`${label} must be an area Measure (such as units.of("area", 1000, "ft2")) or a square-foot number.`);
}

function mapFixtures(
  fixtures: readonly LpdFixtureSpec[] | undefined,
  owner: string,
): { readonly label: string; readonly count: number; readonly watts_each: number }[] | undefined {
  if (fixtures === undefined) return undefined;
  if (!isReadonlyArray(fixtures)) throw new ScriptRunError(`${owner}: fixtures must be an array.`);
  return fixtures.map((f, i) => {
    if (typeof f !== "object" || f === null) throw new ScriptRunError(`${owner}[${i}] must be an object.`);
    assertKnownOptions(f, FIXTURE_KEYS, `${owner}[${i}]`);
    return { label: f.label, count: f.count, watts_each: f.wattsEach };
  });
}

function mapOverride(
  override: LpdAllowanceOverrideSpec | undefined,
  owner: string,
): { readonly value: number; readonly source: string } | undefined {
  if (override === undefined) return undefined;
  if (typeof override !== "object" || override === null) throw new ScriptRunError(`${owner}: allowanceOverride must be { value, source }.`);
  assertKnownOptions(override, OVERRIDE_KEYS, owner);
  return { value: override.value, source: override.source };
}

function toLpdCalcInput(spec: LpdComplianceSpec, helper: string): LpdComplianceInput {
  const fixtures = mapFixtures(spec.fixtures, `${helper}.fixtures`);
  const allowanceOverride = mapOverride(spec.allowanceOverride, `${helper}.allowanceOverride`);
  const areaSqft = areaSqftOf(spec.area, `${helper}.area`);

  let spaces: LpdComplianceInput["spaces"];
  if (spec.spaces !== undefined) {
    if (!isReadonlyArray(spec.spaces)) throw new ScriptRunError(`${helper}: spaces must be an array.`);
    spaces = spec.spaces.map((sp, i) => {
      if (typeof sp !== "object" || sp === null) throw new ScriptRunError(`${helper}.spaces[${i}] must be an object.`);
      const path = `${helper}.spaces[${i}]`;
      assertKnownOptions(sp, SPACE_KEYS, path);
      const spFixtures = mapFixtures(sp.fixtures, `${path}.fixtures`);
      const spOverride = mapOverride(sp.allowanceOverride, `${path}.allowanceOverride`);
      let spAdd: { readonly value: number; readonly source: string; readonly category: LpdAdditionalAllowanceCategory } | undefined;
      if (sp.additionalAllowance !== undefined) {
        if (typeof sp.additionalAllowance !== "object" || sp.additionalAllowance === null) {
          throw new ScriptRunError(`${path}.additionalAllowance must be { value, source, category }.`);
        }
        assertKnownOptions(sp.additionalAllowance, ADDITIONAL_KEYS, `${path}.additionalAllowance`);
        spAdd = {
          value: sp.additionalAllowance.value,
          source: sp.additionalAllowance.source,
          category: sp.additionalAllowance.category,
        };
      }
      const spArea = areaSqftOf(sp.area, `${path}.area`);
      return {
        id: sp.id,
        name: sp.name,
        space_type: sp.spaceType,
        area_sqft: spArea as number,
        ...(sp.connectedWatts !== undefined ? { connected_watts: sp.connectedWatts } : {}),
        ...(spFixtures !== undefined ? { fixtures: spFixtures } : {}),
        ...(spOverride !== undefined ? { allowance_override: spOverride } : {}),
        ...(sp.rcr !== undefined ? { rcr: sp.rcr } : {}),
        ...(spAdd !== undefined ? { additional_allowance_w: spAdd } : {}),
      };
    });
  }

  let pafCredits: LpdComplianceInput["paf_credits"];
  if (spec.pafCredits !== undefined) {
    if (!isReadonlyArray(spec.pafCredits)) throw new ScriptRunError(`${helper}: pafCredits must be an array.`);
    pafCredits = spec.pafCredits.map((c, i) => {
      if (typeof c !== "object" || c === null) throw new ScriptRunError(`${helper}.pafCredits[${i}] must be an object.`);
      const path = `${helper}.pafCredits[${i}]`;
      assertKnownOptions(c, PAF_KEYS, path);
      return {
        space_id: c.spaceId,
        factor: c.factor,
        control_type: c.controlType,
        source: c.source,
        ...(c.controlledWatts !== undefined ? { controlled_watts: c.controlledWatts } : {}),
      };
    });
  }

  return {
    edition: spec.edition,
    method: spec.method,
    ...(spec.projectName !== undefined ? { project_name: spec.projectName } : {}),
    ...(spec.buildingType !== undefined ? { building_type: spec.buildingType } : {}),
    ...(areaSqft !== undefined ? { area_sqft: areaSqft } : {}),
    ...(spec.connectedWatts !== undefined ? { connected_watts: spec.connectedWatts } : {}),
    ...(fixtures !== undefined ? { fixtures } : {}),
    ...(allowanceOverride !== undefined ? { allowance_override: allowanceOverride } : {}),
    ...(spaces !== undefined ? { spaces } : {}),
    ...(pafCredits !== undefined ? { paf_credits: pafCredits } : {}),
  };
}

/**
 * Runs the ASHRAE 90.1-2022 / 90.1-2019 / IECC 2021 Interior Lighting Power
 * Density (LPD) compliance calculation (`electrical.lpd_compliance`) in either
 * Building-Area or Space-by-Space mode. Read-only; edits nothing.
 */
export function lpdCompliance(ctx: ScriptContext, spec: LpdComplianceSpec): RunResult {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.lpdCompliance(ctx, spec) requires an options object.");
  }
  assertKnownOptions(spec, LPD_SPEC_KEYS, "electrical.lpdCompliance");
  const inputs = toLpdCalcInput(spec, "electrical.lpdCompliance");
  return ctx.calc({ calc: LPD_COMPLIANCE_CALC_ID, inputs });
}

/**
 * Validates and places a live `electrical.lpd_compliance` calculation block on
 * a drawing sheet (`documents.placeCalcBlock`). Refuses invalid inputs before
 * placing anything; returns the placed block element ID.
 */
export function lpdComplianceBlock(ctx: ScriptContext, spec: LpdComplianceBlockSpec): string {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) {
    throw new ScriptRunError("electrical.lpdComplianceBlock(ctx, spec) requires an options object with sheet, at, edition, and method.");
  }
  assertKnownOptions(spec, LPD_BLOCK_KEYS, "electrical.lpdComplianceBlock");
  if (typeof spec.sheet !== "string" || !spec.sheet.trim()) {
    throw new ScriptRunError("electrical.lpdComplianceBlock: give a non-empty sheet id or number.");
  }
  if (typeof spec.at !== "object" || spec.at === null || Array.isArray(spec.at)) {
    throw new ScriptRunError("electrical.lpdComplianceBlock: give placement coordinates at: { x, y } as length Measures.");
  }
  assertKnownOptions(spec.at, AT_KEYS, "electrical.lpdComplianceBlock.at");

  const { sheet, at, id, title, caption, textSize, ...calcSpec } = spec;
  const calcInput = toLpdCalcInput(calcSpec, "electrical.lpdComplianceBlock");
  const checked = ctx.calc({ calc: LPD_COMPLIANCE_CALC_ID, inputs: calcInput });
  if (!checked.ok) {
    throw new ScriptRunError(`electrical.lpdComplianceBlock: ${checked.reason}`);
  }
  const options = lpdComplianceBlockOptions(calcInput);
  if ("refused" in options) {
    throw new ScriptRunError(`electrical.lpdComplianceBlock: ${options.refused}`);
  }
  return documents.placeCalcBlock(ctx, sheet, LPD_COMPLIANCE_SHEET_ID, at, {
    title: title ?? (calcSpec.projectName ? `${calcSpec.projectName.toUpperCase()} — LPD COMPLIANCE` : "INTERIOR LPD COMPLIANCE"),
    caption: caption ?? "ASHRAE 90.1 / IECC Interior LPD Compliance",
    options,
    ...(id !== undefined ? { id } : {}),
    ...(textSize !== undefined ? { textSize } : {}),
  });
}
