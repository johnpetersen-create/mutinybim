// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { ModelState } from "@permitzip/bim-kernel";
import { citeChecks } from "../calc-basis";
import { printableCalcText as print } from "../calc-words";
import type { CfsCheck } from "./cfs-check";
import { cite } from "./cfs-cite";
import { cfsStandard } from "./cfs-edition";
import { cfsShearWallSchema, checkCfsShearWall, type CfsShearWallResult } from "./cfs-shear-wall";
import { cfsStrapWallSchema, checkCfsStrapWall, type CfsStrapWallResult } from "./cfs-strap-wall";

/**
 * `struct.cfs_strap_wall` and `struct.cfs_shear_wall` as live calculation
 * blocks. The options are the calc's own inputs. A block's options are flat, so an input inside another is
 * written with a dot: `strap.widthIn`, `chord.end.kind`.
 */

export const CFS_STRAP_WALL_SHEET_ID = "struct.cfs_strap_wall";
export const CFS_SHEAR_WALL_SHEET_ID = "struct.cfs_shear_wall";

type Tree = { [key: string]: unknown };
const isTree = (v: unknown): v is Tree => typeof v === "object" && v !== null && !Array.isArray(v);

/** Dotted options as the nested input they stand for. The schema refuses what doesn't fit. */
function nested(options: Readonly<Record<string, unknown>>): Tree {
  const out = Object.create(null) as Tree;
  for (const [key, value] of Object.entries(options)) {
    const path = key.split(".");
    const last = path.pop() ?? key;
    let at = out;
    for (const step of path) {
      const next = at[step];
      if (isTree(next)) at = next;
      else at = at[step] = Object.create(null) as Tree;
    }
    at[last] = value;
  }
  return out;
}

const lb = (v: number) => `${Math.round(v)} lb`;
type Table = NonNullable<CalcSheetSpec["sections"]>[number];
interface Wall {
  readonly basis: "seismic" | "other"; readonly shearLb: number; readonly combination: string; readonly loadSource: string;
  readonly chord: { readonly count: number; readonly designation: string; readonly end?: { readonly kind: string } | undefined };
  readonly finish?: { readonly kind: "none" } | { readonly kind: "stated"; readonly meanPlf: number } | undefined;
}

/** What the two kinds of wall print alike. */
function wallSheet(template: string, name: string, i: Wall, r: CfsStrapWallResult | CfsShearWallResult, rows: readonly (readonly [string, string])[], forces: readonly Table[]): CalcSheetSpec {
  // The chord's end is its connector's to hold, which the result counts as settled.
  const connector = (c: CfsCheck) => c.status === "not_checked" && c.key.startsWith("chord_end") && i.chord.end?.kind === "connector";
  const open = r.checks.filter((c) => (c.status === "not_checked" || c.status === "unsupported") && !connector(c));
  const state = r.checks.some((c) => c.status === "over") ? "OVER STRENGTH" : r.passes ? "every check passes" : "NOT FULLY CHECKED";
  return {
    template,
    title: `${name}, ${cfsStandard(i.basis === "seismic" ? "S400" : "S240", r.edition)}: ${state}`,
    inputs: [{ key: "shear", label: "Shear on the wall", unit: "lbf", bind: { from: "typed", value: Math.round(r.sway?.firstOrderShearLb ?? i.shearLb) }, basis: print(`${i.combination}; ${i.loadSource}`) }],
    lookups: [], steps: [], checks: [],
    citations: [
      { section: [...new Set(citeChecks(r.checks, cite).map((c) => `${c.code}-${(c.edition ?? "").slice(2)} ${c.clause}`))].join("; ") },
      { section: "Not covered", note: print(r.external.join(" ")) },
    ],
    sections: [
      { title: "Wall", headers: ["Item", "Stated"], rows: [
        ...rows.map((x) => [...x]),
        ["Chords", print(`${i.chord.count} x ${i.chord.designation}`)],
        ...(r.sway ? [["Building's lean", print(r.sway.kind === "factor" ? `B2 of ${r.sway.b2}: checked for ${lb(r.sway.shearLb)}` : r.sway.kind === "included" ? "in the stated shear" : "left out by its stability coefficient, which S100 doesn't allow")]] : []),
        ...(i.finish ? [["Finish", print(i.finish.kind === "none" ? "none" : `${i.finish.meanPlf} lb per ft, both faces`)]] : []),
      ] },
      ...forces,
      { title: "Checks", headers: ["Check", "Ratio", "Result", "Clause"], rows: r.checks.map((c) => [print(c.label), c.ratio === null ? "-" : c.ratio.toFixed(2), c.status === "ok" ? "OK" : c.status === "over" ? "OVER" : connector(c) ? "BY ITS CONNECTOR" : "NOT CHECKED", c.clause]) },
      ...(open.length || r.checks.some((c) => c.caution) ? [{ title: "Open items", headers: ["Item", "Why"], rows: [...open.map((c) => [print(c.label), print(c.how)]), ...r.checks.flatMap((c) => (c.caution ? [[print(c.label), print(c.caution)]] : []))] }] : []),
    ],
    result: { key: "shear", label: r.sway?.kind === "factor" ? "Shear before B2 (not a finding of compliance)" : "Shear the wall was checked for (not a finding of compliance)" },
  };
}

const HOW_FINISH_COUNTS = { stated: "as stated", least: "the least that counts", ceiling: "cut off by the 1.8 limit" } as const;
const FORCES = { title: "Which force each part holds", headers: ["Part", "Force", "Set by"] } as const;
export const inputIssues = (error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }) => error.issues.map((x) => `${x.path.join(".") || "options"}: ${x.message}`).join("; ");
export const calcSheetOptions = (request: CalcSheetBuildRequest): Tree => { const { useBuiltinFallback: _unused, ...options } = request.options ?? {}; return nested(options); };

export function cfsStrapWallSheet(_model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = cfsStrapWallSchema.safeParse(calcSheetOptions(request));
  if (!parsed.success) return { refused: `This strap wall check needs: ${inputIssues(parsed.error)}` };
  const i = parsed.data;
  const r = checkCfsStrapWall(i);
  if ("refused" in r) return { refused: r.refused };
  const e = r.expected;
  const strapForce = i.overstrength && r.designTensionLb < i.strap.widthIn * i.strap.thicknessIn * i.strap.faces * i.strap.fyKsi * 1000 * (i.strap.ry ?? 1) ? "the load with overstrength" : "the strap's expected yield";
  return wallSheet(CFS_STRAP_WALL_SHEET_ID, "Strap-braced steel wall", i, r, [
    ["Size", `${i.heightFt} ft tall, ${i.lengthFt} ft between chords`],
    ["Straps", print(`${i.strap.faces === 2 ? "both faces" : "one face"}, ${i.strap.widthIn} x ${i.strap.thicknessIn} in, Fy ${i.strap.fyKsi} ksi`)],
  ], e ? [{ ...FORCES, headers: [...FORCES.headers], rows: [
    ["Strap's ends", `${lb(r.designTensionLb)} along the strap`, strapForce],
    ["Finish counted", `${Math.round(e.finishPlf)} lb per ft`, HOW_FINISH_COUNTS[e.governs]],
    ["Chords, hold-downs, track, collector", `${lb(e.wallShearLb)} across the wall`, e.byOverstrength ? "the load with overstrength" : `${e.factor.toFixed(3)} times the wall's nominal strength`],
    ["Chord, strap off center", `${Math.round(e.offCenterLbFt)} lb-ft`, e.offCenterIn ? `${e.offCenterIn} in, all of the wall's pull on the straps' face` : "straps on both faces balance"],
  ] }] : []);
}

export function cfsShearWallSheet(_model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const parsed = cfsShearWallSchema.safeParse(calcSheetOptions(request));
  if (!parsed.success) return { refused: `This shear wall check needs: ${inputIssues(parsed.error)}` };
  const i = parsed.data;
  const r = checkCfsShearWall(i);
  if ("refused" in r) return { refused: r.refused };
  const { sheathing: b } = i;
  const e = r.expected;
  return wallSheet(CFS_SHEAR_WALL_SHEET_ID, `Sheathed steel wall, Type ${i.type}`, i, r, [
    ["Size", `${i.heightFt} ft tall, ${i.lengthFt} ft long`],
    ["Sheathing", print(`${b.material}, ${b.faces === 2 ? "both faces" : "one face"}, ${b.blocked ? "blocked" : "unblocked"}, screws at ${b.edgeScrewIn} in edges`)],
    ["Nominal strength", print(`${b.nominalPlf} lb per ft: ${b.table.document}, ${b.table.table}, ${b.table.row}`)],
  ], r.expectedLb !== null ? [{ ...FORCES, headers: [...FORCES.headers], rows: [
    ["Sheathing", `${lb(r.sway?.shearLb ?? i.shearLb)} across the wall`, "the stated shear"],
    ...(e ? [["Finish", `${e.factor.toFixed(3)} times nominal`, HOW_FINISH_COUNTS[e.governs]]] : []),
    ["Chords, hold-downs, track, collector", `${lb(r.designShearLb)} across the wall`, r.designShearLb < r.expectedLb ? "the load with overstrength" : "the wall's expected strength"],
  ] }] : []);
}

export const CFS_STRAP_WALL_SHEET: CalcSheetTemplateRow = { id: CFS_STRAP_WALL_SHEET_ID, label: "Strap-braced steel wall (AISI S400, S240)", discipline: "structure", build: (model, request) => cfsStrapWallSheet(model, request) };
export const CFS_SHEAR_WALL_SHEET: CalcSheetTemplateRow = { id: CFS_SHEAR_WALL_SHEET_ID, label: "Sheathed steel shear wall (AISI S400, S240)", discipline: "structure", build: (model, request) => cfsShearWallSheet(model, request) };
