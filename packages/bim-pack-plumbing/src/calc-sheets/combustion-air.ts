// SPDX-License-Identifier: Apache-2.0
import { unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { combustionAirWithReads, type CombustionAirAppliance, type CombustionAirReview } from "../plumbing/combustion-air-review";

/**
 * `plumbing.combustion_air` as a live block: one room's gas appliances against the ratios in its options. Read from the
 * model each time the sheet draws.
 */
export const COMBUSTION_AIR_SHEET_ID = "plumbing.combustion_air";

const NUMBERS = ["roomFt3PerMbh", "openingIn2PerMbh", "leastOpeningIn2", "openingCount"] as const;
const OPTIONS = ["source", ...NUMBERS, "openings", "openTo"] as const;
const AIR: Record<CombustionAirAppliance["air"], string> = { room: "the room", own_pipe: "its own pipe", left_out: "left out" };
const ANSWER: Record<CombustionAirReview["byVolume"], string> = { enough: "Enough", short: "Short", not_known: "Not known", not_used: "Not used" };
const STATUS: Record<CombustionAirReview["status"], string> = { enough: "Enough", short: "Short", not_known: "Not known", nothing_to_check: "No appliance burns the room's air" };

export function combustionAirSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => !(OPTIONS as readonly string[]).includes(k));
  if (unknown.length > 0) return { refused: `Combustion air takes ${OPTIONS.join(", ")}; ${unknown.join(", ")} is not an option.` };
  if (!request.subjectId) return { refused: "Place this block on a space." };
  if (typeof o.source !== "string" || o.source.trim() === "") return { refused: "Say where the ratios come from in source: the code, its edition and section." };
  const n: Partial<Record<(typeof NUMBERS)[number], number>> = {};
  for (const k of NUMBERS) {
    const v = o[k];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return { refused: `${k} must be a number above 0.` };
    n[k] = v;
  }
  const list = (v: unknown): string[] => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : []);
  const openings: { id: string; freeArea: Measure }[] = [];
  for (const row of list(o.openings)) {
    const cut = row.lastIndexOf(":");
    const free = Number(row.slice(cut + 1));
    if (cut < 1 || !Number.isFinite(free) || free <= 0) return { refused: "openings is text like louver-1:240, louver-2:240, with each free area in square inches." };
    openings.push({ id: row.slice(0, cut).trim(), freeArea: measure("area", free, "in2") });
  }
  const per = measure("flow_gas_energy", 1, "MBH");
  const read = combustionAirWithReads(model, {
    space: String(request.subjectId), openTo: list(o.openTo), openings,
    rule: {
      source: o.source,
      ...(n.roomFt3PerMbh === undefined ? {} : { roomVolume: { volume: measure("volume", n.roomFt3PerMbh, "ft3"), per } }),
      ...(n.openingIn2PerMbh === undefined ? {} : {
        opening: { area: measure("area", n.openingIn2PerMbh, "in2"), per, ...(n.leastOpeningIn2 === undefined ? {} : { least: measure("area", n.leastOpeningIn2, "in2") }), ...(n.openingCount === undefined ? {} : { count: n.openingCount }) },
      }),
    },
  });
  if ("refused" in read) return read;
  const r = read.result;

  const metric = unitSystemOf(model) === "metric";
  const heat = (m: Measure | null): string => (m === null ? "not known" : metric ? `${round(measureIn(m, "kW"), 1)} kW` : `${round(measureIn(m, "MBH"), 1)} MBH`);
  const vol = (m: Measure | null): string => (m === null ? "not known" : metric ? `${round(measureIn(m, "m3"), 1)} m³` : `${round(measureIn(m, "ft3"), 0).toLocaleString("en-US")} cu ft`);
  const free = (m: Measure | null): string => (m === null ? "not known" : metric ? `${round(measureIn(m, "cm2"), 0)} cm²` : `${round(measureIn(m, "in2"), 0)} sq in`);
  return {
    template: COMBUSTION_AIR_SHEET_ID,
    title: `Combustion air: ${r.name}`,
    inputs: [{ key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: r.problems.length }, basis: r.problems.length === 0 ? "nothing found" : "see below" }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: "Rule", note: `${o.source.trim()}, as entered.` },
      { section: "Not checked", note: r.notChecked.join(" ") },
    ],
    sections: [
      {
        title: `Gas appliances in ${r.name}`,
        headers: ["Appliance", "Input", "Burns air from"],
        rows: r.appliances.length > 0 ? r.appliances.map((a) => [a.mark, heat(a.input), AIR[a.air]]) : [["none", "", ""]],
      },
      ...(r.status === "nothing_to_check" ? [] : [{
        title: "Air",
        headers: ["Way", "Needed", "There", "Result"],
        rows: [
          ...(r.byVolume === "not_used" ? [] : [["Room volume", vol(r.neededVolume), vol(r.roomVolume), ANSWER[r.byVolume]]]),
          ...r.openings.map((x) => [`Opening ${x.mark}, free area`, free(x.needed), free(x.freeArea), x.enough === null ? "Not known" : x.enough ? "Enough" : "Short"]),
          ["Either way", "", "", STATUS[r.status]],
        ],
      }]),
      ...(r.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: r.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: read.reads,
  };
}

export const COMBUSTION_AIR_TEMPLATE: CalcSheetTemplateRow = {
  id: COMBUSTION_AIR_SHEET_ID,
  label: "Combustion air",
  discipline: "plumbing",
  subjectKinds: ["space"],
  build: (model, request) => combustionAirSpec(model, request),
  // A gas appliance placed in the room later has no id to watch yet.
  additionalReads: () => (el) => el.kind === "part",
};
