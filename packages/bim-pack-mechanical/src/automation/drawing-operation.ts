// SPDX-License-Identifier: Apache-2.0
import { unitOperatingModel, type UnitModeCapacity, type UnitOperatingModel, type UnitValue, type UnitValueSource } from "@permitzip/bim-pack-thermal";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { unitControlsOf } from "../controls/unit-controls";
import { MISSING } from "../sequence/text";
import type { Drawing } from "./drawing-paper";
import { unitPlate } from "./unit-plate";

/**
 * How one unit runs, on a sheet: each mode with its airflows and capacity, the
 * settings that move the unit between them, and what is missing or disagrees.
 * It prints the operating model the energy export reads (`unitOperatingModel`),
 * so a number here is the number that is simulated.
 */

export const UNIT_OPERATION_DIAGRAM = "mechanical.unit_operation";

const SOURCES: Readonly<Record<UnitValueSource, string>> = { unit: "Unit data", sequence: "Sequence", run: "This run", assumed: "ASSUMED" };
const cfm = (m: Measure): string => Math.round(measureIn(m, "cfm")).toLocaleString("en-US");
const mbh = (m: Measure): string => (measureIn(m, "Btu/h") / 1000).toFixed(1);
const air = (v: UnitValue): string => (v.value ? cfm(v.value) : MISSING);
const sourceOf = (v: UnitValue): string => (v.source ? SOURCES[v.source] : MISSING);

function capacityCells(c: UnitModeCapacity | null): [string, string] {
  if (!c) return ["", ""];
  if (c.kind === "missing") return [MISSING, `${c.reason.charAt(0).toUpperCase()}${c.reason.slice(1)}`];
  if (c.kind === "rating") return [mbh(c.total), `One rating (${c.from})`];
  return [c.atRating ? mbh(c.atRating) : "", c.outside ? `${c.source}. ${c.outside.charAt(0).toUpperCase()}${c.outside.slice(1)}` : c.source];
}

const MODE_COLUMNS = [150, 58, 100, 62, 62, 338];
const SETTING_COLUMNS = [178, 78, 62, 160];
const LEFT = SETTING_COLUMNS.reduce((a, b) => a + b, 0);
const RIGHT_X = LEFT + 20;
const BOTTOM = 498;

/** Between the plate's title strip and its foot, in the drawing's own coordinates. */
export function drawOperation(p: Drawing, model: UnitOperatingModel): void {
  p.heading(0, 34, 770, "01   OPERATING MODES");
  const modePitch = Math.min(14, 200 / (model.modes.length + 1));
  const modesEnd = p.table(0, 46, MODE_COLUMNS, ["Mode", "Supply CFM", "Supply from", "Outdoor CFM", "Total MBH *", "Capacity from"],
    model.modes.map((m) => [m.label, air(m.supplyAirflow), sourceOf(m.supplyAirflow), m.outdoorAirflow.value ? cfm(m.outdoorAirflow.value) : m.outdoorAirflow.from === "not stated" ? MISSING : "None", ...capacityCells(m.capacity)]), modePitch, Math.min(3.6, modePitch * 0.3));
  p.text(0, modesEnd + 7, "* Table: gross total cooling at 80 °F dry bulb and 67 °F wet bulb entering, 95 °F outdoors. One rating: the unit's rated output. Outdoor CFM is the least in the mode; an economizer or CO2 control can open the damper further.", 3.2);

  const top = modesEnd + 22;
  p.heading(0, top, LEFT, "02   CONTROL SETTINGS");
  const settingPitch = Math.min(13, (BOTTOM - top - 12) / (model.controls.length + 1));
  p.table(0, top + 12, SETTING_COLUMNS, ["Setting", "Value", "Source", "Control point or parameter"],
    model.controls.map((c) => [c.label, c.text ?? MISSING, sourceOf(c), c.source === "unit" ? c.from : c.source === "run" ? c.from : c.id]), settingPitch, Math.min(3.6, settingPitch * 0.3));

  const width = 770 - RIGHT_X;
  p.heading(RIGHT_X, top, width, "03   MISSING, DISAGREEING OR TO CHECK");
  const notes = [...model.conflicts.map((c) => `${c.message}.`), ...model.gaps.map((g) => g.message), ...(model.cautions ?? []).map((c) => c.message)];
  let y = top + 18;
  if (notes.length === 0) p.paragraph(RIGHT_X, y, width, "Nothing. Every mode has its airflow and capacity, and every setting has a value.", 3.6, 6.2);
  for (const [i, note] of notes.entries()) {
    if (y > BOTTOM - 14) {
      p.text(RIGHT_X, y, `${notes.length - i} more are in the unit's operating model.`, 3.4, "left", width, true);
      break;
    }
    y = p.paragraph(RIGHT_X, y, width, `${i + 1}. ${note}`, 3.4, 5.8) + 2;
  }
}

export const { graph: UNIT_OPERATION_GRAPH, layout: UNIT_OPERATION_LAYOUT } = unitPlate<UnitOperatingModel>({
  kind: UNIT_OPERATION_DIAGRAM,
  label: "Operating modes and settings",
  title: "OPERATING MODES AND SETTINGS",
  aside: "READ BY THE ENERGY MODEL",
  foot: "DESIGN INTENT ONLY    /    Confirm each value against the submitted unit and its control sequence before release.",
  emptyMessage: "Choose a packaged unit to list its operating modes and control settings.",
  refusals: { notAUnit: "Operating modes are read from a placed unit.", noUnit: "Select a placed unit." },
  reads: (elements, unit) => unitControlsOf(elements, unit.id)?.reads ?? [],
  read: (elements, unit) => unitOperatingModel(elements, unit.id),
  draw: drawOperation,
});
