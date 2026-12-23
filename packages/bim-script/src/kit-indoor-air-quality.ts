// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";

/**
 * `mechanical.indoorAirQuality`: engineered ventilation by contaminant balance
 * (`mech.indoor_air_quality`). The balance, the two tests, the limits and every
 * reason a result can't be shown are the Mechanical add-on's.
 */

export type ConcentrationUnit = "ug/m3" | "ppm" | "ppb";
export type EmissionUnit = "ug/h" | "mg/h" | "L/s" | "L/h" | "cfm";
export type AreaEmissionUnit = "ug/h/m2" | "ug/h/ft2" | "mg/h/m2" | "mg/h/ft2";
/** The contaminants MutinyBIM knows by id. Any other id needs a `name` and a `unit`. */
export type KnownContaminantId =
  | "acetaldehyde" | "acetone" | "benzene" | "dichloromethane" | "formaldehyde" | "naphthalene" | "phenol" | "tetrachloroethylene"
  | "toluene" | "trichloroethane_111" | "xylene" | "carbon_monoxide" | "pm25" | "ozone" | "ammonia" | "co2";

export interface ContaminantEmission {
  readonly value: number;
  readonly unit: EmissionUnit;
  /** Where the number was read: a report, standard, data sheet or measurement. */
  readonly source: string;
}

export interface IndoorContaminantSpec {
  readonly id: KnownContaminantId | (string & {});
  /** For a contaminant of your own. */
  readonly name?: string;
  readonly unit?: ConcentrationUnit;
  /** g/mol, to read a mass emission in ppm or ppb. */
  readonly molarMass?: number;
  /** `indicator`: reported beside the tests, never counted in them. CO2 is one unless you say `test`. */
  readonly role?: "test" | "indicator";
  /** Outdoor concentration, in the contaminant's unit. */
  readonly outdoor?: { readonly value: number; readonly source: string };
  readonly perPerson?: ContaminantEmission;
  readonly perArea?: { readonly value: number; readonly unit: AreaEmissionUnit; readonly source: string };
  /** Anything else in one zone. */
  readonly sources?: readonly (ContaminantEmission & { readonly zone: string })[];
  /** The project's own limit. Used with `iaqProcedure`; the lower of the two governs. */
  readonly limit?: { readonly value: number; readonly source: string };
}

export interface AirCleanerRemoval {
  readonly contaminant: KnownContaminantId | (string & {});
  /** Fraction removed in one pass, for a cleaner in the unit. */
  readonly fraction?: number;
  /** The same when the media is due for replacement. The lower of the two is credited. */
  readonly endOfLife?: number;
  /** Clean air rate, for a cleaner in a room. */
  readonly cleanAirCfm?: number;
  readonly endOfLifeCleanAirCfm?: number;
  /** Without a test the number is a claim and gets no credit. */
  readonly test?: { readonly method: string; readonly conditions: string; readonly source: string };
}

export interface AirCleanerSpec {
  readonly id: string;
  readonly name: string;
  /** `outdoor_air` and `return` before mixing, `supply` after it, or `room`. */
  readonly position: "outdoor_air" | "return" | "supply" | "room";
  /** The zone id, for a cleaner in a room. */
  readonly zone?: string;
  /** Share of the airstream that passes through it. Default 1. */
  readonly share?: number;
  readonly removal?: readonly AirCleanerRemoval[];
  /** Ozone it gives off. 0 needs a source too; left out, it is not known and nothing passes. */
  readonly ozone?: { readonly mgPerHour: number; readonly source: string };
}

export interface IndoorAirQualitySpec {
  /** A unit in the model: its zones, people, areas, airflows and 403.3 rate are read. Or give `zones`. */
  readonly unitId?: string;
  readonly system?: string;
  readonly zones?: readonly { readonly id: string; readonly name: string; readonly people: number; readonly areaFt2: number; readonly supplyCfm: number; readonly exhaustCfm?: number; readonly ez?: number }[];
  /** Proposed outdoor air. With `unitId`, the unit's scheduled outdoor air unless given. */
  readonly outdoorAirCfm?: number;
  /** Outdoor air by the 403.3 rates, with `zones`. With `unitId` it is calculated. */
  readonly codeOutdoorAirCfm?: number;
  readonly contaminants: readonly IndoorContaminantSpec[];
  readonly cleaners?: readonly AirCleanerSpec[];
  /** Also compare with ASHRAE 62.1's IAQ procedure limits, from this edition. There is no default edition. */
  readonly iaqProcedure?: { readonly edition: "ashrae_62_1_2022" | "ashrae_62_1_2025"; readonly animals?: boolean };
}

export type IaqOutcome = "passes" | "fails" | "cannot_show";

/** Columns and rows ready for `documents.staticTable(ctx, table)`. */
export interface IaqTable {
  readonly name: string;
  readonly columns: readonly { readonly key: string; readonly label: string; readonly widthMm: number; readonly align?: "left" | "center" | "right" }[];
  readonly rows: readonly Readonly<Record<string, string>>[];
  readonly footerNotes: readonly string[];
}

export interface IaqAirResult {
  /** Highest zone concentration and the zone it is in. */
  readonly peak: number;
  readonly peakZone: string;
  readonly supply: number;
  readonly return: number;
  readonly zones: readonly { readonly zoneId: string; readonly name: string; readonly value: number }[];
}

export interface IndoorAirQualityReport {
  /** False when the calculation could not run (`issues` says why). It is not a verdict. */
  readonly ok: boolean;
  /** Test 1, IMC 403.2's exception: no contaminant's highest zone above what the 403.3 outdoor air gives with no cleaning. */
  readonly equivalence: {
    readonly outcome: IaqOutcome;
    readonly text: string;
    readonly missing: readonly string[];
    readonly codeOutdoorAirCfm: number | null;
    readonly proposedOutdoorAirCfm: number | null;
    /** Null when no airflow passes or it can't be worked out. 0 with `setBy` null: the cleaning covers the whole list, so the test sets none. */
    readonly lowestOutdoorAirCfm: number | null;
    readonly setBy: string | null;
    /** The same in words, or why it can't be worked out. */
    readonly leastText: string;
    readonly contaminant: string | null;
    readonly zone: string | null;
  } | null;
  /** Test 2, ASHRAE 62.1's IAQ procedure limits and mixtures. Null when no edition was asked for. Neither test stands in for the other. */
  readonly iaqProcedure: {
    readonly edition: string;
    readonly label: string;
    readonly outcome: IaqOutcome;
    readonly text: string;
    readonly missing: readonly string[];
    readonly mixtures: readonly { readonly id: string; readonly name: string; readonly members: readonly string[]; readonly sum: number | null; readonly zone: string | null; readonly outcome: IaqOutcome; readonly missing: readonly string[] }[];
    readonly limitsSource: string;
  } | null;
  readonly contaminants: readonly {
    readonly id: string;
    readonly name: string;
    readonly unit: ConcentrationUnit;
    readonly role: "test" | "indicator";
    readonly outdoor: number | null;
    /** Removal credited from tests, by airstream, and clean air delivered in rooms. */
    readonly credit: { readonly outdoorAir: number; readonly return: number; readonly supply: number; readonly roomCfm: number };
    readonly missing: readonly string[];
    readonly atCodeRate: IaqAirResult | null;
    readonly atProposed: IaqAirResult | null;
    /** Null for an indicator. */
    readonly equivalence: IaqOutcome | null;
    /** Zones above their own level at the 403.3 rate, even when the highest zone isn't. */
    readonly zonesAbove: readonly string[];
    readonly lowestOutdoorAirCfm: number | null;
    readonly limit: { readonly value: number; readonly authority: string; readonly outcome: IaqOutcome; readonly missing: readonly string[] } | null;
  }[];
  readonly tables: { readonly system: IaqTable; readonly contaminants: IaqTable; readonly cleaners: IaqTable; readonly balance: IaqTable; readonly equivalence: IaqTable; readonly iaqProcedure: IaqTable | null } | null;
  /** What every reader must see beside either result, the code official's acceptance first. */
  readonly notes: readonly string[];
  readonly issues: readonly { readonly severity: string; readonly message: string }[];
}

type IaqDetail = Omit<IndoorAirQualityReport, "ok" | "issues">;
const isDetail = (v: unknown): v is IaqDetail =>
  typeof v === "object" && v !== null && "equivalence" in v && typeof v.equivalence === "object" && "contaminants" in v && Array.isArray(v.contaminants) && "tables" in v && typeof v.tables === "object" && "notes" in v && Array.isArray(v.notes);

export function indoorAirQuality(ctx: ScriptContext, spec: IndoorAirQualitySpec | { readonly saved: string }): IndoorAirQualityReport {
  const res = ctx.calc({ calc: "mech.indoor_air_quality", inputs: "saved" in spec ? { saved: spec.saved } : { design: spec } });
  const issues = res.ok ? res.run.issues.map((i) => ({ severity: i.severity, message: i.message })) : [{ severity: "error", message: res.reason }];
  const detail = res.ok ? res.run.detail : null;
  if (!isDetail(detail)) return { ok: false, equivalence: null, iaqProcedure: null, contaminants: [], tables: null, notes: [], issues };
  const { equivalence, iaqProcedure, contaminants, tables, notes } = detail;
  return { ok: true, equivalence, iaqProcedure, contaminants, tables, notes, issues };
}

export function saveIndoorAirQualityDesign(ctx: ScriptContext, name: string, design: IndoorAirQualitySpec): string {
  const saved = name.trim();
  if (saved === "") throw new ScriptRunError("mechanical.saveIndoorAirQualityDesign: give the design a name.");
  ctx.edit({ type: "save_catalog_entry", entry: { ...design, type: "iaq_design", name: saved } });
  return saved;
}
