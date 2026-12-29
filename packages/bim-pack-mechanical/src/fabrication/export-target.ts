// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, utf8Bytes } from "@permitzip/bim-kernel";
import { ExportTargetError, flatPatternDxf, type ExportTargetDef, type FlatPatternUnit } from "@permitzip/bim-kernel/formats";
import { storedZip } from "@permitzip/bim-kernel/stored-zip";
import { csvRows } from "../automation/bacnet";
import { ductBlanks, savedCutList, type DuctBlanks } from "./duct-blanks";

const PER_MM: Readonly<Record<FlatPatternUnit, number>> = { mm: 1, in: 1 / 25.4 };
const AREA = { mm: { per: 1, label: "m2" }, in: { per: 1 / 0.09290304, label: "ft2" } } as const;
const WEIGHT = { mm: { per: 1, label: "kg" }, in: { per: 1 / 0.45359237, label: "lb" } } as const;

/** The cut list as a spreadsheet file, one line a blank, in the unit the drawings use. */
export function cutListCsv({ blanks, totals }: Pick<DuctBlanks, "blanks" | "totals">, unit: FlatPatternUnit): string {
  const length = (mm: number): string => (mm * PER_MM[unit]).toFixed(unit === "in" ? 4 : 2);
  const area = (m2: number): string => (m2 * AREA[unit].per).toFixed(3);
  const weight = (kg: number): string => (kg * WEIGHT[unit].per).toFixed(3);
  return csvRows([
    ["Mark", "Qty", "Piece", "Duct size", `Finished length (${unit})`, "Gauge", `Blank width (${unit})`, `Blank length (${unit})`, `Area each (${AREA[unit].label})`, `Area total (${AREA[unit].label})`, `Weight each (${WEIGHT[unit].label})`, `Weight total (${WEIGHT[unit].label})`, "Drawing"],
    ...blanks.map((b) => [b.mark, String(b.qty), b.piece, b.size, length(b.lengthMm), b.gauge, length(b.blankWidthMm), length(b.blankLengthMm), area(b.areaM2), area(b.areaM2 * b.qty), weight(b.weightKg), weight(b.weightKg * b.qty), `${b.mark}.dxf`]),
    ["Total", String(totals.blanks), "", "", "", "", "", "", "", area(totals.areaM2), "", weight(totals.weightKg), ""],
  ]);
}

function settingsText({ spec, basis }: DuctBlanks, unit: FlatPatternUnit): string {
  const length = (mm: number): string => `${Number((mm * PER_MM[unit]).toFixed(4))} ${unit}`;
  return [
    `Every DXF is in ${unit === "in" ? "inches" : "millimeters"}, at true size. Layers: CUT, BEND, MARK.`,
    `Sheet: ${spec.sheet.gauge}, ${length(spec.sheet.thicknessMm)} thick, ${spec.sheet.densityKgM3} kg/m3`,
    `Joint length: ${length(spec.jointLengthMm)}`,
    `Seam: ${spec.seam.name}, pocket ${length(spec.seam.pocketMm)}, flange ${length(spec.seam.flangeMm)}`,
    `Connector: ${spec.connector.name}, ${length(spec.connector.allowanceMm)} each end, corner notch ${length(spec.connector.cornerNotchMm)}`,
    ...basis,
    "These are flat shapes, not machine code. Nest and cut them with the machine's own software.",
    "",
  ].join("\r\n");
}

/** `mechanical.duct_blanks`: a saved cut list as one ZIP, a DXF for each mark beside the list and the settings it was made with. */
export const DUCT_BLANKS_EXPORT_TARGET: ExportTargetDef = {
  id: "mechanical.duct_blanks",
  label: "Duct flat patterns (ZIP of DXF)",
  extension: ".zip",
  mediaType: "application/zip",
  scopes: ["elements"],
  write({ model, scope, options, fileName }) {
    const [ref, ...others] = scope.kind === "elements" ? scope.ids : [];
    if (ref === undefined || others.length > 0) throw new ExportTargetError("Choose one saved duct cut list. Nothing was written.");
    const asked = options?.unit ?? (unitSystemOf(model) === "metric" ? "mm" : "in");
    if (asked !== "mm" && asked !== "in") throw new ExportTargetError("Duct flat patterns are written in \"in\" or \"mm\". Nothing was written.");
    const saved = savedCutList(model.elements, ref);
    if (typeof saved === "string") throw new ExportTargetError(`${saved}. Nothing was written.`);
    // Use the requested output units for sizes in the DXF notes and settings, too.
    const made = ductBlanks({ elements: model.elements, settings: { unitSystem: asked === "mm" ? "metric" : "imperial" } }, saved.spec);
    const warnings = made.notLaidOut.map((n) => `${n.what} (${n.elementId}) has no blank. ${n.reason}`);
    if (made.blanks.length === 0) throw new ExportTargetError(`Nothing on "${saved.name}" can be laid flat. ${warnings.join(" ")} Nothing was written.`);
    const file = (name: string, text: string) => ({ name, data: utf8Bytes(text) });
    const stem = saved.name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "duct";
    return {
      bytes: storedZip([
        file("cut-list.csv", cutListCsv(made, asked)),
        file("settings.txt", settingsText(made, asked)),
        ...(made.notLaidOut.length > 0 ? [file("no-blank.csv", csvRows([["Piece", "Element", "Why"], ...made.notLaidOut.map((n) => [n.what, n.elementId, n.reason])]))] : []),
        ...made.blanks.map((b) => file(`${b.mark}.dxf`, flatPatternDxf(b.pattern, asked))),
      ]),
      fileName: fileName?.trim() || `${stem}-flat-patterns.zip`,
      summary: `${made.blanks.length} drawing${made.blanks.length === 1 ? "" : "s"} for ${made.totals.blanks} blank${made.totals.blanks === 1 ? "" : "s"}${warnings.length > 0 ? `, ${warnings.length} without a blank` : ""}`,
      warnings,
      counts: { drawings: made.blanks.length, blanks: made.totals.blanks, notLaidOut: warnings.length },
    };
  },
};
