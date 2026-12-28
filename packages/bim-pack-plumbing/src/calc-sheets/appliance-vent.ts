// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { applianceVentWithReads, type ApplianceVentRun } from "../vents/appliance-vent-review";

/**
 * `plumbing.appliance_vent` as a live block: one appliance's exhaust and combustion air pipes against the maker's
 * limits, which are its options. Read from the model each time the sheet draws.
 */
export const APPLIANCE_VENT_SHEET_ID = "plumbing.appliance_vent";

const NUMBERS = ["maxLengthFt", "diameterIn", "elbow90Ft", "elbow45Ft", "minRiseInPerFt", "minSeparationFt"] as const;
const OPTIONS = ["source", "exhaustConnector", "airConnector", ...NUMBERS] as const;
const STATUS: Record<ApplianceVentRun["status"], string> = { within_limit: "Within", too_long: "Too long", not_known: "Not known" };
const WHAT: Record<ApplianceVentRun["kind"], string> = { exhaust: "Exhaust", air: "Combustion air" };

export function applianceVentSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !(OPTIONS as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `An appliance vent takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a gas appliance." };
  if (typeof o.source !== "string" || o.source.trim() === "") return { refused: "Say where the limits come from in source: the maker's instructions and page." };
  const n: Partial<Record<(typeof NUMBERS)[number], number>> = {};
  for (const k of NUMBERS) {
    const v = o[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return { refused: `${k} must be a number of 0 or more.` };
    n[k] = v;
  }
  const ft = (v: number): Measure => measure("length", v, "ft");
  const inch = (v: number): Measure => measure("length", v, "in");
  const read = applianceVentWithReads(model, {
    appliance: String(request.subjectId),
    exhaustConnector: o.exhaustConnector,
    airConnector: o.airConnector,
    rule: {
      source: o.source,
      ...(n.maxLengthFt === undefined ? {} : { maxLength: ft(n.maxLengthFt) }),
      ...(n.diameterIn === undefined ? {} : { diameter: inch(n.diameterIn) }),
      ...(n.minRiseInPerFt === undefined ? {} : { minRise: { rise: inch(n.minRiseInPerFt), per: ft(1) } }),
      elbows: [...(n.elbow90Ft === undefined ? [] : [{ angleDeg: 90, counts: ft(n.elbow90Ft) }]), ...(n.elbow45Ft === undefined ? [] : [{ angleDeg: 45, counts: ft(n.elbow45Ft) }])],
    },
    ...(n.minSeparationFt === undefined ? {} : { minSeparation: ft(n.minSeparationFt) }),
  });
  if ("refused" in read) return read;
  const r = read.result;

  const units = unitSystemOf(model);
  const per = units === "metric" ? 1000 : 304.8;
  const len = (m: Measure | null, none: string): string => (m === null ? none : lengthText(measureIn(m, "mm"), units));
  return {
    template: APPLIANCE_VENT_SHEET_ID,
    title: `Appliance vent: ${r.mark}`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: r.problems.length }, basis: r.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Limits", note: `${o.source.trim()}, as entered.` },
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      {
        title: "Pipes",
        headers: ["Pipe", "Size", "Straight", "Elbows", "Length, counted", "Allowed", "Length"],
        rows: r.runs.map((x) => [
          WHAT[x.kind], x.diameters.map((d) => len(d, "")).join(", ") || "none", len(x.straight, ""), String(x.elbows.reduce((t, e) => t + e.count, 0)),
          len(x.equivalentLength, "not known"), len(x.maxLength, "not given"), STATUS[x.status],
        ]),
      },
      ...(r.runs.some((x) => x.elbows.length > 0) ? [{
        title: "Elbows",
        headers: ["Pipe", "Angle", "How many", "Each counts for"],
        rows: r.runs.flatMap((x) => x.elbows.map((e) => [WHAT[x.kind], `${round(e.angleDeg, 1)}°`, String(e.count), len(e.each, "not given")])),
      }] : []),
      {
        title: "Ends and falls",
        headers: ["What", "Measured"],
        rows: [
          ...r.runs.flatMap((x) => (x.kind === "exhaust" && x.leastRise !== null ? [[`Exhaust, least rise in ${lengthText(per, units)}`, Math.abs(x.leastRise) < 1e-4 ? "level" : `${x.leastRise < 0 ? "falls " : ""}${lengthText(Math.abs(x.leastRise) * per, units)}`]] : [])),
          ...(r.separation === null ? [] : [["Between the two open ends", len(r.separation, "")]]),
        ],
      },
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: read.reads,
  };
}

export const APPLIANCE_VENT_TEMPLATE: CalcSheetTemplateRow = {
  id: APPLIANCE_VENT_SHEET_ID,
  label: "Appliance vent",
  discipline: "plumbing",
  subjectKinds: ["part"],
  build: (model, request) => applianceVentSpec(model, request),
};
