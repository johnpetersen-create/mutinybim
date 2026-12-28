// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces } from "../blocks/option-text";
import { convert, unitCandidates, type UnitCode } from "@permitzip/bim-units";
import { unitSystemOf } from "../display-units";
import { DEFAULT_DISAGREE_OVER, installProgress, installProgressOptionsProblem, installProgressStageIds, type InstallProgressOptions, type InstallQuantity } from "../construction/install-progress";
import type { PackRefusal } from "../packs/points";
import type { ModelState } from "../types";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * Installed progress against the 4D plan as a live calculation block (#2291,
 * Showcase G-988). The block stores only the day it reads and, optionally,
 * which stages and how far apart percents may be; every draw and print reads
 * the stages, their elements and each element's recorded status again
 * (`installProgress`). Record an element installed, or undo that, and the
 * printed table follows. Paper stays black on white: no colour carries
 * meaning here.
 *
 * The kernel's own template (every trade's), so it needs no add-on. A script
 * places it with `schedule.progressBlock` and `documents.placeCalcBlock`.
 */

export const INSTALL_PROGRESS_SHEET_ID = "kernel.install_progress";

/** What an installed progress block reads. Block options are flat. Stage ids with commas use a JSON list in the same string. */
export interface InstallProgressBlockInput {
  readonly on: string;
  readonly stageIds?: readonly string[];
  readonly disagreeOver?: number;
}

/** Late elements listed by name per block, at most. */
const LATE_ROWS = 12;

/** A block's flat options for `input`. */
export function installProgressSheetOptions(input: InstallProgressBlockInput): Readonly<Record<string, string | number>> {
  const ids = input.stageIds;
  // One id such as "west,east" must never turn into two other stages on paper.
  const stages = ids?.some(id => id.includes(",") || id.startsWith("[") || id.trim() !== id) ? JSON.stringify(ids) : ids?.join(",");
  const filter = stages === undefined ? {} : stages.length <= CALC_OPTION_LENGTH ? { stages } : optionPieces("s", JSON.stringify(ids));
  return {
    on: input.on,
    ...filter,
    ...(input.disagreeOver !== undefined ? { disagreeOver: input.disagreeOver } : {}),
  };
}

/** The input back from a block's options, or the reason in words. An empty stages string reads no stage, as an empty list does. */
export function installProgressInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): InstallProgressBlockInput | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => !["on", "stages", "disagreeOver"].includes(k) && !/^s\d+$/.test(k));
  if (unknown.length > 0) return { refused: `An installed progress block takes on, stages and disagreeOver; ${unknown.join(", ")} is not one of them.` };
  if (typeof o.on !== "string" || o.on.trim() === "") return { refused: "An installed progress block names the day it reads (option on, YYYY-MM-DD)." };
  if (o.stages !== undefined && typeof o.stages !== "string") return { refused: "An installed progress block's stages are stage ids separated by commas." };
  if (o.disagreeOver !== undefined && typeof o.disagreeOver !== "number") return { refused: "disagreeOver is a number of percentage points." };
  const chunks = readOptionPieces(o, "s");
  if (chunks !== null && typeof chunks !== "string") return chunks;
  if (chunks !== null && o.stages !== undefined) return { refused: "The block has two stage filters." };
  let stageIds: string[] | undefined;
  const encoded = chunks ?? o.stages;
  if (encoded !== undefined) {
    const text = encoded.trim();
    if (chunks !== null || text.startsWith("[")) {
      let ids: unknown;
      try { ids = JSON.parse(text); } catch { ids = null; }
      const list = installProgressStageIds.safeParse(ids);
      if (!list.success) return { refused: "The block's stored stage list is incomplete or unreadable." };
      stageIds = [...new Set(list.data)];
    } else {
      stageIds = [...new Set(text.split(",").map(s => s.trim()).filter(Boolean))];
    }
  }
  return { on: o.on.trim(), ...(stageIds !== undefined ? { stageIds } : {}), ...(o.disagreeOver !== undefined ? { disagreeOver: o.disagreeOver } : {}) };
}

const US: Readonly<Record<string, { readonly unit: UnitCode; readonly word: string }>> = { m: { unit: "ft", word: "ft" }, m2: { unit: "ft2", word: "sq ft" }, m3: { unit: "ft3", word: "cu ft" }, kg: { unit: "lb", word: "lb" } };
const METRIC: Readonly<Record<string, string>> = { m: "m", m2: "sq m", m3: "cu m", kg: "kg", ea: "ea" };

function amount(value: number, unit: string, display: "us" | "metric"): string {
  let v = value;
  let word = METRIC[unit] ?? unit;
  const us = display === "us" ? US[unit] : undefined;
  const from = unitCandidates(unit).find((c) => c === unit);
  if (us && from) {
    v = convert(value, from, us.unit);
    word = us.word;
  }
  const a = Math.abs(v);
  const r = a >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
  return `${r.toLocaleString("en-US")} ${word}`;
}

const percent = (p: number | null): string => (p === null ? "-" : `${p}%`);
const STATE: Readonly<Record<string, string>> = { "not-started": "Not started", "in-progress": "Under way", complete: "Due done", undated: "No dates" };
/** Plain characters a printed sheet's font has. */
const printable = (text: string) => text.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

function quantityWords(rows: readonly InstallQuantity[], display: "us" | "metric"): string {
  if (rows.length === 0) return "-";
  return rows.map((q) => `${amount(q.installed, q.unit, display)} of ${amount(q.planned, q.unit, display)}`).join("; ");
}

export function installProgressSheetSpec(model: Pick<ModelState, "elements" | "settings">, input: InstallProgressBlockInput): CalcSheetSpec | PackRefusal {
  const options: InstallProgressOptions = { ...(input.stageIds !== undefined ? { stageIds: input.stageIds } : {}), ...(input.disagreeOver !== undefined ? { disagreeOver: input.disagreeOver } : {}) };
  const problem = installProgressOptionsProblem(model.elements, input.on, options);
  if (problem) return { refused: `${problem}.` };
  const p = installProgress(model.elements, input.on, options);
  const display = unitSystemOf(model) === "metric" ? "metric" : "us";
  const late = p.stages.flatMap((s) => s.late.map((id) => [printable(s.name), id] as const));
  const after = p.stages.flatMap((s) => s.recordedAfter.map((id) => [printable(s.name), id] as const));
  const notCounted = [
    ...p.stages.filter((s) => s.unmeasured.length > 0).map((s) => [printable(s.name), `${s.unmeasured.length} element${s.unmeasured.length === 1 ? "" : "s"} no measure rule reads: counted, not weighed (${s.unmeasured.slice(0, 4).join(", ")}${s.unmeasured.length > 4 ? " ..." : ""})`]),
    ...after.map(([stage, id]) => [stage, `${id} recorded installed after ${p.on}: not counted yet`]),
    ...p.problems.map((x) => [x.elementId, `Record not read (${x.message}): counted not installed`]),
    ...(p.unstaged.length > 0 ? [["No stage", `${p.unstaged.length} element${p.unstaged.length === 1 ? " is" : "s are"} recorded installed outside every stage: ${p.unstaged.slice(0, 4).join(", ")}${p.unstaged.length > 4 ? " ..." : ""}`]] : []),
  ];
  const disagreeOver = p.disagreeOver;
  return {
    template: INSTALL_PROGRESS_SHEET_ID,
    title: `Installed against plan on ${p.on}: ${p.totals.installed} of ${p.totals.elements} elements`,
    inputs: [{ key: "installed", label: "Elements recorded installed", unit: "1", bind: { from: "typed", value: p.totals.installed }, basis: `installed or inspected on or before ${p.on}, in the stages read` }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Recorded, not observed", note: "Installed and inspected days are what site recorded on each element (schedule.setInstallStatus). Nothing here is read from photos or scans." },
      { section: "Two percents", note: `% by count is installed elements over the stage's elements. Recorded % is the stage's hand-entered percent complete, kept as entered. They disagree when more than ${disagreeOver} points apart${disagreeOver === DEFAULT_DISAGREE_OVER ? " (the default)" : ""}.` },
    ],
    sections: [
      {
        title: "By stage",
        headers: ["Stage", "Planned", "Plan on day", "Plan %", "Elements", "Installed", "Inspected", "% by count", "% by quantity", "Recorded %", "Agree?"],
        rows: p.stages.map((s) => [
          printable(s.name),
          s.plannedStart === null ? "no dates" : s.kind === "milestone" ? s.plannedStart : `${s.plannedStart} to ${s.plannedFinish}`,
          STATE[s.plannedState] ?? s.plannedState,
          percent(s.plannedPercent),
          String(s.elementCount),
          String(s.installed),
          String(s.inspected),
          percent(s.percentByCount),
          s.percentByQuantity !== null ? percent(s.percentByQuantity) : s.quantities.length > 1 ? "mixed measures" : "-",
          percent(s.recordedPercent),
          s.disagreement ? `NO, ${s.disagreement.difference} pts apart` : s.recordedPercent === null || s.percentByCount === null ? "-" : "yes",
        ]),
      },
      {
        title: "Quantity installed",
        headers: ["Stage", "Installed of planned"],
        rows: p.stages.filter((s) => s.quantities.length > 0).map((s) => [printable(s.name), quantityWords(s.quantities, display)]),
      },
      {
        title: late.length > LATE_ROWS ? `Late (first ${LATE_ROWS} of ${late.length})` : "Late",
        headers: ["Stage", "Element due done and not recorded installed"],
        rows: late.length > 0 ? late.slice(0, LATE_ROWS).map((r) => [...r]) : [["(none)", `nothing due done by ${p.on} is missing an install record`]],
      },
      { title: "Not counted", headers: ["Where", "Why"], rows: notCounted.length > 0 ? notCounted : [["(none)", "every element in the stages read was measured and its record read"]] },
    ],
    result: { key: "installed", label: `Elements recorded installed by ${p.on}` },
  };
}

export const INSTALL_PROGRESS_SHEET: CalcSheetTemplateRow = {
  id: INSTALL_PROGRESS_SHEET_ID,
  label: "Installed progress against the 4D plan",
  discipline: "general",
  readsWholeModel: true,
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = installProgressInputFromOptions(request.options);
    if ("refused" in input) return input;
    return installProgressSheetSpec(model, input);
  },
};
