// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { defineCalc, type CalcOutput, type CalcUnit } from "@permitzip/bim-pack/runtime";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { printableCalcText as print } from "../calc-words";
import { calcSheetOptions, inputIssues } from "./cfs-strap-wall-sheet";
import { cfsSectionProperties, cfsSectionSchema, type CfsSectionInput, type CfsSectionResult } from "./cfs-thin-wall";

/** `struct.cfs_section`: the gross properties of one bent section, as a calculation and as a live block on a sheet. */

export const CFS_SECTION_ID = "struct.cfs_section";
const GROSS = "Gross properties of the shape alone, from the sizes stated. No strength, no effective section and no hole. Compare them with the maker's own table.";

/** No clause gives these: they are geometry, worked along the middle of the sheet. */
const BASIS: CalcValue["cite"] = [{
  source: "method", code: "Thin-walled section properties", edition: null, clause: "summation along the middle line of the sheet", detail: "bends drawn as arcs, warping by the sectorial coordinate",
  text: "Thin-walled section properties, summed along the middle line of the sheet with its bends as arcs",
}];

const EXAMPLE: CfsSectionInput = { kind: "z", webIn: 8, flangeIn: 2.5, lipIn: 0.9, lipAngleDeg: 50, thicknessIn: 0.0713, radiusIn: 0.107, source: "SAMPLE: a synthetic girt, from no maker" };
const TURNS = { both: "about both axes", one: "about one axis", point: "about its middle", none: "none" } as const;

/** Each property with its unit and how many figures mean anything. */
export function sectionRows(r: CfsSectionResult): readonly { readonly key: string; readonly label: string; readonly value: number | null; readonly unit: CalcUnit }[] {
  const p = r.properties;
  return [
    { key: "area", label: "Area", value: p.areaIn2, unit: "in2" }, { key: "weight", label: "Weight", value: p.weightLbPerFt, unit: "plf" },
    { key: "ix", label: "Ix", value: p.ixIn4, unit: "in4" }, { key: "sx", label: "Sx", value: p.sxIn3, unit: "in3" }, { key: "rx", label: "rx", value: p.rxIn, unit: "in" },
    { key: "iy", label: "Iy", value: p.iyIn4, unit: "in4" }, { key: "sy", label: "Sy", value: p.syIn3, unit: "in3" }, { key: "ry", label: "ry", value: p.ryIn, unit: "in" },
    { key: "ixy", label: "Ixy", value: p.ixyIn4, unit: "in4" }, { key: "i1", label: "Greatest I", value: p.i1In4, unit: "in4" }, { key: "i2", label: "Least I", value: p.i2In4, unit: "in4" },
    { key: "turned", label: "Axis of the greatest I, turned from x", value: p.axisDeg, unit: "deg" }, { key: "r_min", label: "Least r", value: p.rMinIn, unit: "in" },
    { key: "cx", label: "Centroid from the left", value: p.centroidIn.x, unit: "in" }, { key: "cy", label: "Centroid from the bottom", value: p.centroidIn.y, unit: "in" },
    { key: "xo", label: "Centroid to shear center, along x", value: p.shearCenterIn.x, unit: "in" }, { key: "yo", label: "Centroid to shear center, along y", value: p.shearCenterIn.y, unit: "in" },
    { key: "ro", label: "ro", value: p.roIn, unit: "in" }, { key: "j", label: "J", value: p.jIn4, unit: "in4" }, { key: "cw", label: "Cw", value: p.cwIn6, unit: "in6" },
  ];
}
const figures = (v: number) => +v.toPrecision(5);

export const CFS_SECTION_CALC = defineCalc({
  id: CFS_SECTION_ID, version: "1.0.0", domain: "struct", title: "Properties of a bent steel section",
  summary: "Area, weight, inertia, section modulus, principal axes, shear center, torsion and warping constants of a section bent from one sheet: C, track, Z, hat, angle, flat strip, any path of flats and bends, open or closed, or two equal C-sections joined. Bends are round. It works out the shape only: the strength checks take lipped C-sections and track, with their own properties.",
  codeFamily: null, needsModel: false, input: cfsSectionSchema, example: EXAMPLE,
  run: (input): CalcOutput<CfsSectionResult | null> => {
    const r = cfsSectionProperties(input);
    if ("refused" in r) return { values: [{ key: "status", label: "Status", value: "not worked out", unit: null, cite: [] }], steps: [], issues: [{ severity: "error", message: r.refused, cite: [] }], detail: null };
    const info = (message: string): CalcIssue => ({ severity: "info", message, cite: [] });
    return {
      values: sectionRows(r).flatMap((x): CalcValue[] => (x.value === null ? [] : [{ key: x.key, label: x.label, value: figures(x.value), unit: x.unit, cite: BASIS }])),
      steps: [{ label: r.name, detail: `Symmetric ${TURNS[r.symmetry]}. Flats, width over thickness: ${r.flats.map((f) => f.overThickness.toFixed(1)).join(", ")}.`, cite: BASIS }],
      issues: [info(GROSS), info(`Strength checks: ${r.checks}`), ...r.notes.map(info)],
      detail: r,
    };
  },
});

export function cfsSectionSheet(_model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = cfsSectionSchema.safeParse(calcSheetOptions(request));
  if (!parsed.success) return { refused: `These section properties need: ${inputIssues(parsed.error)}` };
  const r = cfsSectionProperties(parsed.data);
  if ("refused" in r) return { refused: r.refused };
  const one = parsed.data.kind === "pair" ? parsed.data.of : parsed.data;
  const source = one.kind === "designation" ? (one.dimensions?.source ?? "sizes by its designation and the trade's usual lip and bends") : one.source;
  return {
    template: CFS_SECTION_ID, title: `Properties of a bent steel section: ${print(r.name)}`,
    inputs: [{ key: "thickness", label: "Design thickness", unit: "in", bind: { from: "typed", value: r.thicknessIn }, basis: print(source) }],
    lookups: [], steps: [], checks: [], citations: [{ section: "Scope", note: GROSS }, { section: "Strength", note: print(r.checks) }],
    sections: [{ title: "Gross properties", headers: ["Property", "Value", "Unit"], rows: [
      ...sectionRows(r).map((x) => [x.label, x.value === null ? "not worked out" : String(+x.value.toPrecision(4)), String(x.unit)]), ["Symmetric", TURNS[r.symmetry], ""],
    ] }, ...(r.notes.length ? [{ title: "Notes", headers: ["Note"], rows: r.notes.map((n) => [print(n)]) }] : [])],
    result: { key: "thickness", label: "Thickness the properties are for" },
  };
}
export const CFS_SECTION_SHEET: CalcSheetTemplateRow = { id: CFS_SECTION_ID, label: "Properties of a bent steel section", discipline: "structure", build: (model, request) => cfsSectionSheet(model, request) };
