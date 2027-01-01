// SPDX-License-Identifier: Apache-2.0
import { isLiveElement, lengthText, unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { BlockDependencyDef, PackRefusal } from "@permitzip/bim-pack/runtime";
import { TAKEOFF_GROUP_LABELS } from "@permitzip/bim-pack-structural";
import { qty, to } from "@permitzip/bim-units";
import { RESIDENTIAL_TAKEOFF_SHEET_ID } from "./ids";
import { additionalReads, sheetDependency, sheetReads } from "./sheet-reads";
import { IncompleteTakeoffError, round2, TakeoffDimensionError } from "./shared";
import { computeMasterTakeoff, type MasterTakeoffResult } from "./starters-takeoff/master-takeoff";

export { RESIDENTIAL_TAKEOFF_SHEET_ID };
const scopes = [
  ["demo", "Demolition (demo)"],
  ["tie_in", "Tie-ins (tie_in)"],
  ["new", "New residential materials (new)"],
] as const;

function quantity(value: number, unit: string, units: UnitSystem): [string, string] {
  const metric = units === "metric";
  const show = (n: number, u: string): [string, string] => [String(Number(n.toFixed(3))), u];
  if (unit === "mm") {
    const u = metric ? "m" : "ft";
    return show(to(qty("length", value, "mm"), u), u);
  }
  if (unit === "mm2") {
    const u = metric ? "m2" : "ft2";
    return show(to(qty("area", value, "mm2"), u), u);
  }
  if (!metric) return show(value, unit);
  switch (unit) {
    case "ft": case "lf": return show(to(qty("length", value, "ft"), "m"), "m");
    case "ft2": case "sf": case "sq": return show(to(qty("area", unit === "sq" ? value * 100 : value, "ft2"), "m2"), "m2");
    case "yd3": return show(to(qty("volume", value, "yd3"), "m3"), "m3");
    case "gal": return show(to(qty("volume", value, "gal"), "L"), "L");
    case "lb": return show(to(qty("mass", value, "lb"), "kg"), "kg");
    case "bd ft": return show(value * 0.002359737, "m3");
    default: return show(value, unit);
  }
}

// The manifest preserves the original purchasing units, including package sizes.
function description(text: string, units: UnitSystem): string {
  if (units !== "metric") return text;
  return text.replace("membrane roofing squares", "membrane roofing")
    .replace(/(\d+(?:\.\d+)?(?: x \d+(?:\.\d+)?)*) in\./g, (_, dims: string) =>
      dims.split(" x ").map((n) => lengthText(to(qty("length", Number(n), "in"), "mm"), units)).join(" x "))
    .replace(/(\d+(?:\.\d+)?)[ -](ft|gal|lb)\b/g, (_, n: string, u: string) => {
      const [amount, label] = quantity(Number(n), u, units);
      return `${round2(Number(amount))} ${label}`;
    });
}

export function residentialTakeoffSheetSpec(model: ModelState, request: CalcSheetBuildRequest = {}): CalcSheetSpec | PackRefusal {
  if (request.subjectId !== undefined && !isLiveElement(model.elements[request.subjectId])) {
    return { refused: "The selected takeoff subject is missing or deleted." };
  }
  let result: MasterTakeoffResult;
  try {
    result = computeMasterTakeoff(model);
  } catch (error) {
    if (error instanceof TakeoffDimensionError || error instanceof IncompleteTakeoffError) return { refused: error.message };
    throw error;
  }
  const units = unitSystemOf(model);
  const { rows, structuralHandoff: wood, hazmatNotices } = result;
  const print = (text: string) => description(text, units);
  return {
    template: RESIDENTIAL_TAKEOFF_SHEET_ID,
    title: "Residential material and remodel takeoff",
    reads: sheetReads(model.elements),
    inputs: [
      { key: "lines", label: "Residential lines", unit: "1", bind: { from: "typed", value: rows.length }, basis: "All phases" },
      { key: "sets", label: "Wood framing sets", unit: "1", bind: { from: "typed", value: wood.ownedSets.length }, basis: "Retained sets" },
    ],
    lookups: [], steps: [], checks: [],
    sections: [
      ...scopes.map(([scope, title]) => ({
        title, headers: ["Trade", "Item", "Net", "Order", "Unit"],
        rows: rows.filter((row) => row.scopeKind === scope).map((row) => [
          row.trade.replaceAll("_", " "), print(row.item), quantity(row.netQty, row.unit, units)[0],
          ...quantity(row.orderQty, row.unit, units),
        ]),
      })),
      ...(wood.ownedSets.length ? [{
        title: "Structural wood framing & panels", headers: ["Group", "Item", "Quantity", "Unit", "Basis"],
        rows: wood.lines.map((line) => [
          TAKEOFF_GROUP_LABELS[line.group], print(line.item), ...quantity(line.quantity, line.unit, units), print(line.basis),
        ]),
      }, {
        title: "Structural items left open", headers: ["Group", "Reason"],
        rows: wood.missing.map((item) => [TAKEOFF_GROUP_LABELS[item.group], print(item.why)]),
      }] : []),
      { title: "Hazmat notices", headers: ["Before disturbance"], rows: hazmatNotices.map((notice) => [notice]) },
    ],
    citations: [{
      section: "Count once",
      note: "Structural owns rough lumber, sheathing, trusses and framed deck sets. Residential excludes these. Choose bags or ready mix for piers.",
    }],
    result: { key: "lines", label: "Residential lines excluding Structural" },
  };
}

export const RESIDENTIAL_TAKEOFF_SHEET: CalcSheetTemplateRow = {
  id: RESIDENTIAL_TAKEOFF_SHEET_ID, label: "Residential material and remodel takeoff",
  discipline: "architecture", build: residentialTakeoffSheetSpec, additionalReads,
};
export const RESIDENTIAL_TAKEOFF_BLOCK_DEPENDENCY: BlockDependencyDef = sheetDependency(RESIDENTIAL_TAKEOFF_SHEET_ID);
