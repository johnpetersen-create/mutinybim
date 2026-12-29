// SPDX-License-Identifier: Apache-2.0
import type { PackRefusal } from "../packs/points";
import type { ModelState } from "../types";
import { installStatusFilter, installStatusFilterProblem } from "../construction/install-status-filter";
import type { CalcSheetBuildRequest, CalcSheetTemplateRow } from "./point";
import type { CalcSheetSpec } from "./types";

/**
 * The installed-status filter's key as a live block (#2291, Showcase G-988):
 * how many elements each class holds on a day, the same read the editor's
 * Colour by installed status draws with. The block stores only the day;
 * each draw reads every stage and record again, so recording an install, or
 * its undo, changes the print. Paper stays black on white: the classes are
 * named, never coloured.
 */

export const INSTALL_STATUS_KEY_SHEET_ID = "kernel.install_status_key";

/** Late or unreadable elements listed by id, at most, per class. */
const LISTED = 8;

/** The day back from a block's options, or the reason in words. */
export function installStatusKeyInputFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly on: string } | PackRefusal {
  const o = options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "on");
  if (unknown.length > 0) return { refused: `An installed status key takes only on; ${unknown.join(", ")} is not an option.` };
  const problem = installStatusFilterProblem(typeof o.on === "string" ? o.on.trim() : o.on);
  if (problem) return { refused: `An installed status key names the day it reads: ${problem}.` };
  return { on: (o.on as string).trim() };
}

export function installStatusKeySheetSpec(model: Pick<ModelState, "elements">, on: string): CalcSheetSpec {
  const f = installStatusFilter(model.elements, on);
  const listed = (ids: readonly string[]) => (ids.length === 0 ? "-" : `${ids.slice(0, LISTED).join(", ")}${ids.length > LISTED ? ` and ${ids.length - LISTED} more` : ""}`);
  const installed = f.groups.filter((g) => g.status === "installed" || g.status === "inspected").reduce((n, g) => n + g.elementIds.length, 0);
  return {
    template: INSTALL_STATUS_KEY_SHEET_ID,
    title: `Installed status on ${f.on}: ${installed} of ${f.classed} elements installed`,
    inputs: [{ key: "installed", label: "Elements recorded installed or inspected", unit: "1", bind: { from: "typed", value: installed }, basis: `on or before ${f.on}, of the elements in a stage or with a record` }],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "On screen", note: "Manage, then Colour by installed status, colours these classes in the live model with the theme's status colours. schedule.installStatusFilter returns the same classes to a script." },
      { section: "Classed", note: "Only elements in a construction stage or with an installed record. Late: the stage's planned finish has passed by the day with no install counted. A step recorded after the day doesn't count yet." },
    ],
    sections: [
      {
        title: "Key",
        headers: ["Class", "Elements", "Which (late and unreadable)"],
        rows: f.groups.map((g) => [g.label, String(g.elementIds.length), g.status === "late" || g.status === "unreadable" ? listed(g.elementIds) : ""]),
      },
    ],
    result: { key: "installed", label: `Elements recorded installed by ${f.on}` },
  };
}

export const INSTALL_STATUS_KEY_SHEET: CalcSheetTemplateRow = {
  id: INSTALL_STATUS_KEY_SHEET_ID,
  label: "Installed status key",
  discipline: "general",
  readsWholeModel: true,
  build(model: ModelState, request: CalcSheetBuildRequest) {
    const input = installStatusKeyInputFromOptions(request.options);
    if ("refused" in input) return input;
    return installStatusKeySheetSpec(model, input.on);
  },
};
