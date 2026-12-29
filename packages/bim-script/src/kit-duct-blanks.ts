// SPDX-License-Identifier: Apache-2.0
import { catalogElementId } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure, type UnitCode } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { ScriptExportRequest } from "./output";

/**
 * `mechanical.ductCutList`, `saveDuctCutList` and `exportDuctBlanks`:
 * rectangular or rolled round duct laid flat for a sheet metal shop. The layout, the list and
 * every reason a piece has no blank are the Mechanical add-on's.
 */

export interface DuctCutListSettings {
  /** Duct segment and fitting ids. Repeats are dropped. */
  readonly elements: readonly string[];
  /** What every piece mark starts with, such as "SA1" for SA1-S1. */
  readonly marks: string;
  readonly sheet: {
    /** What the shop calls it, printed as given: "24 ga G90". */
    readonly gauge: string;
    readonly thickness: Measure;
    readonly density: Measure;
  };
  /** Finished length of a full joint of straight duct. The last joint takes what is left. */
  readonly jointLength: Measure;
  /** Opt in for rolled round straights only. Both seam additions must be positive.
   * Use separate couplings, zero connector allowance and zero corner notch.
   * The neutral surface is at mid-thickness. jointLength is the longest piece. */
  readonly round?: {
    readonly seam: "longitudinal";
    readonly diameter: "inside" | "neutral" | "outside";
    readonly ends: "plain";
    readonly minimumJointLength: Measure;
    readonly maxBlankWidth: Measure;
  };
  readonly seam: {
    readonly name: string;
    /** Sheet added along the edge with the pocket half of the seam. */
    readonly pocket: Measure;
    /** Sheet added along the edge that goes into it. */
    readonly flange: Measure;
  };
  readonly connector: {
    readonly name: string;
    /** Sheet added past each end of a piece. */
    readonly allowance: Measure;
    /** Cut back from each corner of that sheet. 0 slits the corner. */
    readonly cornerNotch: Measure;
  };
}

export interface DuctBlankRow {
  readonly mark: string;
  readonly qty: number;
  /** Diameter of the developed mid-surface, for round joints only. */
  readonly neutralDiameter?: Measure;
  /** A straight, round or transition blank. */
  readonly piece: string;
  readonly size: string;
  readonly length: Measure;
  readonly gauge: string;
  /** The rectangle of sheet it is cut from. */
  readonly blankWidth: Measure;
  readonly blankLength: Measure;
  /** Of one, inside the cut line. */
  readonly area: Measure;
  /** Of one. */
  readonly weight: Measure;
  readonly elementIds: readonly string[];
}

export interface DuctCutListReport {
  readonly rows: readonly DuctBlankRow[];
  readonly totals: { readonly blanks: number; readonly area: Measure; readonly weight: Measure };
  /** Everything asked for that has no blank, and why. Read it before you call a list complete. */
  readonly notLaidOut: readonly { readonly elementId: string; readonly what: string; readonly reason: string }[];
  /** How the blanks are measured. */
  readonly basis: readonly string[];
}

export interface SavedDuctCutList {
  readonly name: string;
  /** For a live view: `diagram: { kind: "mechanical.duct_cut_list", hints: { roots: [id] } }`. `sheetIndex` picks the page. */
  readonly id: string;
  readonly report: DuctCutListReport;
}

export interface ExportDuctBlanksSpec {
  /** The name or id of a list kept with `mechanical.saveDuctCutList`. */
  readonly saved: string;
  /** Unit of every DXF and of the list. The model's own unless given. */
  readonly unit?: "in" | "mm";
  readonly label?: string;
  readonly fileName?: string;
}

/** The parts of the add-on's answer used here (`DuctBlanks`). */
interface Answer {
  readonly blanks: readonly {
    readonly mark: string; readonly qty: number; readonly piece: string; readonly size: string; readonly lengthMm: number; readonly neutralDiameterMm?: number; readonly gauge: string;
    readonly blankWidthMm: number; readonly blankLengthMm: number; readonly areaM2: number; readonly weightKg: number; readonly elementIds: readonly string[];
  }[];
  readonly totals: { readonly blanks: number; readonly areaM2: number; readonly weightKg: number };
  readonly notLaidOut: DuctCutListReport["notLaidOut"];
  readonly basis: readonly string[];
}

function amount(m: Measure, kind: Measure["kind"], unit: UnitCode, what: string): number {
  if (typeof m !== "object" || m === null || m.kind !== kind) throw new ScriptRunError(`${what} is a measure of ${kind}, e.g. ${kind === "length" ? "units.in(1)" : `units.of("${kind}", 1, "${unit}")`}.`);
  return measureIn(m, unit);
}

const LIST_KEYS = knownOptionKeys<DuctCutListSettings>({ elements: true, marks: true, sheet: true, jointLength: true, round: true, seam: true, connector: true });
const ROUND_KEYS = knownOptionKeys<NonNullable<DuctCutListSettings["round"]>>({
  seam: true, diameter: true, ends: true, minimumJointLength: true, maxBlankWidth: true,
});
const SAVED_KEYS = new Set(["saved"]);
const SHEET_KEYS = knownOptionKeys<DuctCutListSettings["sheet"]>({ gauge: true, thickness: true, density: true });
const SEAM_KEYS = knownOptionKeys<DuctCutListSettings["seam"]>({ name: true, pocket: true, flange: true });
const CONNECTOR_KEYS = knownOptionKeys<DuctCutListSettings["connector"]>({ name: true, allowance: true, cornerNotch: true });

/** The settings as the model stores them. Every size has to be there: none has a default. */
function stored(list: DuctCutListSettings) {
  const { sheet, seam, connector, round } = list;
  if (round !== undefined) assertKnownOptions(round, ROUND_KEYS, "duct cut list round");
  if (!sheet || !seam || !connector) throw new ScriptRunError("A duct cut list needs sheet, seam and connector. They are the shop's own sizes, so none is assumed.");
  assertKnownOptions(sheet, SHEET_KEYS, "duct cut list sheet");
  assertKnownOptions(seam, SEAM_KEYS, "duct cut list seam");
  assertKnownOptions(connector, CONNECTOR_KEYS, "duct cut list connector");
  const mm = (m: Measure, what: string): number => amount(m, "length", "mm", what);
  return {
    elements: [...new Set(list.elements)],
    marks: list.marks,
    sheet: { gauge: sheet.gauge, thicknessMm: mm(sheet.thickness, "sheet.thickness"), densityKgM3: amount(sheet.density, "density", "kg/m3", "sheet.density") },
    jointLengthMm: mm(list.jointLength, "jointLength"),
    ...(round === undefined ? {} : { round: {
      seam: round.seam, diameter: round.diameter, ends: round.ends,
      minimumJointLengthMm: mm(round.minimumJointLength, "round.minimumJointLength"),
      maxBlankWidthMm: mm(round.maxBlankWidth, "round.maxBlankWidth"),
    } }),
    seam: { name: seam.name, pocketMm: mm(seam.pocket, "seam.pocket"), flangeMm: mm(seam.flange, "seam.flange") },
    connector: { name: connector.name, allowanceMm: mm(connector.allowance, "connector.allowance"), cornerNotchMm: mm(connector.cornerNotch, "connector.cornerNotch") },
  };
}

function read(ctx: ScriptContext, input: { readonly saved: string } | { readonly list: ReturnType<typeof stored> }): DuctCutListReport {
  const made = ctx.read<Answer>("mechanical.duct_blanks", input);
  const mm = (value: number): Measure => measure("length", value, "mm");
  const m2 = (value: number): Measure => measure("area", value, "m2");
  const kg = (value: number): Measure => measure("mass", value, "kg");
  return {
    rows: made.blanks.map((b) => ({
      mark: b.mark, qty: b.qty, piece: b.piece, size: b.size, length: mm(b.lengthMm), gauge: b.gauge,
      ...(b.neutralDiameterMm === undefined ? {} : { neutralDiameter: mm(b.neutralDiameterMm) }),
      blankWidth: mm(b.blankWidthMm), blankLength: mm(b.blankLengthMm), area: m2(b.areaM2), weight: kg(b.weightKg), elementIds: b.elementIds,
    })),
    totals: { blanks: made.totals.blanks, area: m2(made.totals.areaM2), weight: kg(made.totals.weightKg) },
    notLaidOut: made.notLaidOut,
    basis: made.basis,
  };
}

export function ductCutList(ctx: ScriptContext, list: DuctCutListSettings | { readonly saved: string }): DuctCutListReport {
  assertKnownOptions(list, "saved" in list ? SAVED_KEYS : LIST_KEYS, "mechanical.ductCutList");
  return read(ctx, "saved" in list ? { saved: list.saved } : { list: stored(list) });
}

const CUT_LIST_TYPE = "mechanical.duct_cut_list";

export function saveDuctCutList(ctx: ScriptContext, name: string, list: DuctCutListSettings): SavedDuctCutList {
  assertKnownOptions(list, LIST_KEYS, "mechanical.saveDuctCutList");
  const saved = name.trim();
  if (saved === "" || saved.length > 40) throw new ScriptRunError("mechanical.saveDuctCutList: give the list a name of up to 40 characters.");
  const settings = stored(list);
  const report = read(ctx, { list: settings });
  if (report.rows.length === 0) throw new ScriptRunError(`mechanical.saveDuctCutList: nothing on "${saved}" can be laid flat. ${report.notLaidOut.map((n) => `${n.what}: ${n.reason}`).join(" ")}`);
  ctx.edit({ type: "save_catalog_entry", entry: { type: CUT_LIST_TYPE, name: saved, ...settings } });
  return { name: saved, id: catalogElementId(CUT_LIST_TYPE, saved), report };
}

const EXPORT_DUCT_BLANKS_OPTIONS = knownOptionKeys<ExportDuctBlanksSpec>({ saved: true, unit: true, label: true, fileName: true });

export function exportDuctBlanks(ctx: ScriptContext, spec: ExportDuctBlanksSpec): ScriptExportRequest {
  assertKnownOptions(spec, EXPORT_DUCT_BLANKS_OPTIONS, "mechanical.exportDuctBlanks");
  // Read first, so a missing list or one that can't be laid out fails here and not at the file.
  const { rows } = read(ctx, { saved: spec.saved });
  if (rows.length === 0) throw new ScriptRunError(`mechanical.exportDuctBlanks: nothing on "${spec.saved}" can be laid flat. mechanical.ductCutList says why.`);
  const stem = (spec.fileName ?? `${spec.saved}-flat-patterns`).replace(/\.zip$/i, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "duct-flat-patterns";
  const request: ScriptExportRequest = {
    target: "mechanical.duct_blanks",
    scope: { kind: "elements", ids: [spec.saved.startsWith("etype:") ? spec.saved : catalogElementId(CUT_LIST_TYPE, spec.saved)] },
    ...(spec.unit ? { unit: spec.unit } : {}),
    label: spec.label?.trim().slice(0, 160) || `${spec.saved}: duct flat patterns (DXF)`,
    fileName: `${stem}.zip`,
  };
  ctx.export(request);
  return request;
}
