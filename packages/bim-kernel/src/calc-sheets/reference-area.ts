// SPDX-License-Identifier: Apache-2.0
import { stockSizeText, unitSystemOf } from "../display-units";
import { referenceHandoffRow } from "../qto/reference-row";
import { referenceScaleY } from "../spaces/reference-scale";
import { referenceRegionScaleText } from "../spaces/reference-measurement";
import { isLiveElement } from "../store";
import type { CalcSheetTemplateRow } from "./point";

/** Live projection of a single PDF area. The subject is the page, never a cached handoff or a copy of the measurements. */
export const REFERENCE_AREA_SHEET_ID = "kernel.reference_area";

const m2 = (value: number) => `${value.toFixed(2)} m²`;
// A note or file name cannot create a second row or a column in a block.
const cell = (value: string) => value.replace(/[\r\n]+/g, " ").replaceAll("|", "¦");

export const REFERENCE_AREA_SHEET: CalcSheetTemplateRow = {
  id: REFERENCE_AREA_SHEET_ID,
  label: "Reference area from a PDF page",
  discipline: "general",
  subjectKinds: ["drawing_underlay"],
  build(model, { subjectId, options }) {
    const page = subjectId && Object.hasOwn(model.elements, subjectId) ? model.elements[subjectId] : undefined;
    if (!isLiveElement(page) || page.kind !== "drawing_underlay") return { refused: "The linked PDF page is missing." };
    const id = options?.measurementId;
    if (typeof id !== "string" || !id.trim()) return { refused: "Choose an area measurement on the linked page." };
    const measurement = page.referenceMeasurements?.find((m) => m.id === id);
    if (!measurement || measurement.kind !== "area") return { refused: "The selected area measurement is missing from this page." };
    // Drawing the saved model cannot observe a linked PDF's current bytes. Keep its
    // saved decision visible but never pass the model's own digest as an observation.
    const row = referenceHandoffRow(page, measurement);
    const status = row.status === "unverified" ? "unverified (saved review accepted)" : row.status;
    const scaleX = row.region?.mmPerUnit ?? row.calibration.mmPerUnit;
    const scaleY = referenceScaleY(row.region ?? row.calibration);
    const units = unitSystemOf(model);
    const recordedScale = scaleY !== scaleX
      ? `1 page unit = ${stockSizeText(scaleX, units)} X / ${stockSizeText(scaleY, units)} Y`
      : `1 page unit = ${stockSizeText(scaleX, units)}`;
    const scaleFrom = row.region
      ? `${cell(row.region.name)} (${referenceRegionScaleText(row.region.mmPerUnit, row.region.mmPerUnitY)})`
      : scaleY !== scaleX
        ? `The page (${referenceRegionScaleText(scaleX, scaleY)})`
        : "The page";
    const rows = [
      ["Measurement", cell(row.label)],
      ["Page", `${cell(row.source.name ?? row.source.ref)}, page ${row.source.page}`],
      // A page unit can be smaller than a drawing increment. Preserve fractional dimensions.
      ["Recorded scale", recordedScale],
      ["Scale from", scaleFrom],
      ["Outlines", String(1 + (row.otherOutlines?.length ?? 0))],
      ["Deductions", String(row.deductions?.length ?? 0)],
      ["Outlines' area (gross)", m2(row.gross ?? row.value)],
      ["Deducted", m2(row.deducted ?? 0)],
      ["Net area", m2(row.value)],
      ["Review", status],
      ...(row.reviewNote ? [["Review note", cell(row.reviewNote)]] : []),
    ];
    return {
      template: REFERENCE_AREA_SHEET_ID,
      title: "Reference area from the page",
      inputs: [{
        key: "net", label: "Recorded net area", unit: "m²", bind: { from: "typed", value: row.value },
        basis: `PDF measurement, ${status}`,
      }],
      lookups: [], steps: [], checks: [], citations: [],
      sections: [{ title: "Quantity handoff, separate from model takeoff", headers: ["Item", "Value"], rows }],
      result: { key: "net", label: `Recorded net area (m²), ${status}` },
      reads: [page.id],
    };
  },
};
