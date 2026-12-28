// SPDX-License-Identifier: Apache-2.0
import {
  COOLING_MODE_LABELS, DX_RATING_POINT, coolingModeTables, coolingTableCells, coolingTableCoverage, coolingTableCautions, coolingTableNotes, readCoolingCapacityTables,
  type CoolingCapacityTables, type CoolingModeTable, type CoolingTableCell,
} from "@permitzip/bim-pack-thermal";
import type { Drawing } from "./drawing-paper";
import { unitPlate } from "./unit-plate";

/**
 * A unit's cooling capacity tables on a sheet, with every cell that is not the
 * maker's own marked. It prints what `mechanical.selectUnit` and the energy
 * export read, so an estimate can't pass for product data.
 */
export const CAPACITY_TABLE_DIAGRAM = "mechanical.capacity_table";

const WIDTH = 770;
const GUTTER = 14;
const TOP = 40;
const NOTES = 372;
const BOTTOM = 500;
const MODES = ["cooling", "subcooling", "hot_gas_reheat"] as const;
const MARKS = { published: "", makers_correction: " C", extrapolated: " E", impossible: "" } as const;
const MODE_TITLES = { cooling: "NORMAL COOLING", subcooling: COOLING_MODE_LABELS.subcooling.toUpperCase(), hot_gas_reheat: COOLING_MODE_LABELS.hot_gas_reheat.toUpperCase() } as const;

const mbh = (btuh: number): string => (btuh / 1000).toFixed(1);
const nearest = (values: readonly number[], v: number): number => values.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
const ticks = (cells: readonly CoolingTableCell[], key: "airflowCfm" | "ewbF" | "edbF" | "odbF"): readonly number[] => [...new Set(cells.map((c) => c[key]))];

/** One stage and mode at its own airflow and one outdoor temperature: wet bulbs down, dry bulbs across. */
function drawTable(p: Drawing, table: CoolingModeTable, x: number, y: number, w: number, h: number): void {
  const all = coolingTableCells(table);
  const airflowCfm = nearest(ticks(all, "airflowCfm"), table.airflowCfm);
  const odbF = nearest(ticks(all, "odbF"), DX_RATING_POINT.odbF);
  const cells = all.filter((c) => c.airflowCfm === airflowCfm && c.odbF === odbF);
  const wet = ticks(cells, "ewbF");
  const dry = ticks(cells, "edbF");
  p.heading(x, y, w, `STAGE ${table.stage}  /  ${MODE_TITLES[table.mode]}`);
  p.text(x, y + 11, `${airflowCfm.toLocaleString("en-US")} CFM, ${odbF} °F outdoors. Total / sensible, MBH ${table.basis}`, 3.2, "left", w);
  const first = 46;
  const span = (w - first) / dry.length;
  const pitch = Math.min(16, (h - 32) / (wet.length + 1));
  const top = y + 17;
  const words = (c: CoolingTableCell | undefined): string => (!c || c.origin === "impossible" ? "—" : `${mbh(c.totalBtuh)} / ${mbh(c.sensibleBtuh)}${MARKS[c.origin]}`);
  const at = (ewbF: number, edbF: number): CoolingTableCell | undefined => cells.find((c) => c.ewbF === ewbF && c.edbF === edbF);
  const end = p.table(x, top, [first, ...dry.map(() => span)], ["Wet bulb", ...dry.map((d) => `${d} °F dry bulb`)], wet.map((ewbF) => [`${ewbF} °F`, ...dry.map((edbF) => words(at(ewbF, edbF)))]), pitch, Math.min(4, pitch * 0.32));
  wet.forEach((ewbF, i) => dry.forEach((edbF, k) => {
    if (at(ewbF, edbF)?.origin === "extrapolated") p.box(x + first + k * span, top + (i + 1) * pitch, span, pitch, "heavy");
  }));
  const c = coolingTableCoverage(table);
  const counts = [[c.published, "published"], [c.corrected, "corrected"], [c.extrapolated.length, "estimated"], [c.impossible, "can't happen"]] as const;
  p.text(x, end + 6, `Whole table: ${counts.filter(([n], i) => i === 0 || n > 0).map(([n, name]) => `${n.toLocaleString("en-US")} ${name}`).join(", ")}`, 3.2, "left", w, true);
}

export function drawCapacityTables(p: Drawing, { source, stages }: CoolingCapacityTables): void {
  const tables = stages.flatMap((st) => coolingModeTables({ source, stages: [st] }));
  const modes = MODES.filter((m) => tables.some((t) => t.mode === m));
  const w = Math.min(310, (WIDTH - GUTTER * (modes.length - 1)) / modes.length);
  const h = (NOTES - TOP) / stages.length;
  for (const table of tables) drawTable(p, table, modes.indexOf(table.mode) * (w + GUTTER), TOP + stages.findIndex((s) => s.stage === table.stage) * h, w, h);

  const key = 230;
  p.heading(0, NOTES, key, "HOW TO READ THE CELLS");
  const y = [
    "No mark: published by the maker.",
    "C: the maker's own correction to a dry bulb the table isn't printed at.",
    "E, in a heavy box: an estimate, worked out from published cells because the maker's cell is blank. Get the real value before you select the unit on it.",
    "—: a wet bulb above the dry bulb, which can't happen.",
    "Sensible below zero: the unit heats the air while it dries it.",
  ].reduce((at, line) => p.paragraph(0, at, key, line, 3.4, 6.4) + 1.5, NOTES + 16);
  p.paragraph(0, y + 2, key, `Source: ${source}`, 3.4, 6.4);

  const x = key + 24;
  p.heading(x, NOTES, WIDTH - x, "WHAT ISN'T THE MAKER'S OWN");
  // Estimates and airflows outside a table first: a long list is cut off, and they are what must not be missed.
  const cautions = tables.flatMap((t) => coolingTableCautions(t));
  const notes = [...cautions, ...tables.flatMap(coolingTableNotes).filter((n) => !cautions.includes(n))];
  if (notes.length === 0) p.paragraph(x, NOTES + 16, WIDTH - x, "Nothing. Every cell is published.", 3.4, 6.4);
  let at = NOTES + 16;
  for (const [i, note] of notes.entries()) {
    if (at > BOTTOM - 14) {
      p.text(x, at, `${notes.length - i} more are in the unit's coolingTableReport().`, 3.4, "left", WIDTH - x, true);
      break;
    }
    at = p.paragraph(x, at, WIDTH - x, `${i + 1}. ${note.charAt(0).toUpperCase()}${note.slice(1)}.`, 3.4, 6.4) + 1;
  }
}

export const { graph: CAPACITY_TABLE_GRAPH, layout: CAPACITY_TABLE_LAYOUT } = unitPlate<CoolingCapacityTables>({
  kind: CAPACITY_TABLE_DIAGRAM,
  label: "Cooling capacity tables",
  title: "COOLING CAPACITY TABLES",
  aside: "READ BY UNIT SELECTION AND ENERGYPLUS",
  foot: "Confirm every value against the submitted unit's own tables, at its altitude and airflow, before release.",
  emptyMessage: "Choose a packaged unit whose part type holds its published cooling capacity.",
  refusals: { notAUnit: "Capacity tables are read from a placed unit.", noUnit: "Select a placed unit.", noData: "This unit's part type has no cooling capacity tables that can be read. Add them with coolingCapacityTables." },
  read: (elements, unit) => {
    const type = elements[unit.typeId];
    return type?.kind === "part_type" ? readCoolingCapacityTables({ def: type.definition, values: unit.values }).tables : null;
  },
  draw: drawCapacityTables,
});
