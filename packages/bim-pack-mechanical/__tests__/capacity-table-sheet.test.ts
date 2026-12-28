// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A unit's cooling capacity tables as a drawing: what each cell prints, and
 * that the largest unit still fits the plate. Every number is made up.
 */
import { buildCoolingCapacityTables, COOLING_TABLE_SOURCE_PARAM, coolingStageAirflowParam, readCoolingCapacityTables, type CoolingCapacityRow, type CoolingCapacityStageSpec } from "@permitzip/bim-pack-thermal";
import { CAPACITY_TABLE_GRAPH, CAPACITY_TABLE_LAYOUT, drawCapacityTables } from "../src/automation/drawing-capacity-table";
import { Drawing } from "../src/automation/drawing-paper";

const row = (airflowCfm: number, ewbF: number, edbF: number, odbF: number, share = 0): CoolingCapacityRow => ({ airflowCfm, ewbF, edbF, odbF, totalBtuh: 40_000, sensibleBtuh: 24_000 + 800 * (edbF - 80) - 40_000 * share });
const rows = (cfm: number, dry: readonly number[], share = 0) => [cfm - 200, cfm].flatMap((f) => [57, 62, 67, 72, 77].flatMap((w) => dry.filter((d) => d >= w).flatMap((d) => [85, 95].map((o) => row(f, w, d, o, share)))));
const stage = (cfm: number): CoolingCapacityStageSpec => {
  const bypassFactors = { [cfm - 200]: 0.05, [cfm]: 0.08 };
  return {
    airflowCfm: cfm, rows: rows(cfm, [75, 80, 85, 90]),
    subcooling: { rows: rows(cfm, [80], 0.2), dryBulbCorrection: { tableDryBulbF: 80, bypassFactors } },
    hotGasReheat: { rows: rows(cfm, [75], 0.7).slice(1), extrapolateMissing: true, dryBulbCorrection: { tableDryBulbF: 75, bypassFactors } },
  };
};

function drawn(stages: readonly CoolingCapacityStageSpec[]) {
  const source = "Made-up table";
  const built = buildCoolingCapacityTables({ basis: "gross", source, stages });
  const values = { [COOLING_TABLE_SOURCE_PARAM]: source, ...Object.fromEntries(built.stageAirflowCfm.map((cfm, i) => [coolingStageAirflowParam(i + 1), cfm])) };
  const { tables } = readCoolingCapacityTables({ def: { curves: built.curves, typeParams: [], typeValues: values, instanceParams: [] } });
  if (!tables) throw new Error(built.issues.join(" "));
  const p = new Drawing("tables");
  drawCapacityTables(p, tables);
  const text = p.items.flatMap((i) => (i.shape === "text" ? [i.lines.map((l) => l.text).join(" ")] : []));
  const lowest = Math.max(...p.items.flatMap((i) => (i.shape === "text" ? [p.from(i.at).y] : i.shape === "line" ? i.points.map((x) => p.from(x).y) : [])));
  return { text, lowest };
}

describe("cooling capacity tables on a sheet", () => {
  it("prints a published table with no marks, and says there is nothing to confirm", () => {
    const { text } = drawn([{ airflowCfm: 1200, rows: [1000, 1200].flatMap((f) => [62, 67].flatMap((w) => [75, 80].flatMap((d) => [85, 95].map((o) => row(f, w, d, o))))) }]);
    expect(text).toContain("40.0 / 24.0");
    expect(text).toContain("Whole table: 16 published");
    expect(text).toContain("Nothing. Every cell is published.");
    expect(text.filter((t) => / [CE]$/.test(t))).toEqual([]);
  });

  it("fits four stages in three modes above the foot, and says how many notes are left out", () => {
    const { text, lowest } = drawn([1200, 1600, 2000, 2400].map(stage));
    expect(lowest).toBeLessThan(505);
    expect(text.filter((t) => t.startsWith("STAGE "))).toHaveLength(12);
    expect(text.join("\n")).toMatch(/\d+ more are in the unit's coolingTableReport\(\)\./);
    // The estimates of all four stages come first, so none is cut off.
    expect(text.filter((t) => /are estimates/.test(t))).toHaveLength(4);
    // 24,000 − 4,000 − 28,000 at the printed 75 °F, and by the correction at 80 °F: + 1.08 × 1,200 × 0.92 × 5.
    expect(text).toContain("40.0 / -8.0");
    expect(text).toContain("40.0 / -2.0 C");
  });

  it("draws nothing without a placed unit", () => {
    expect(CAPACITY_TABLE_GRAPH.build({}, {}, { units: "imperial" })).toEqual({ roots: [], warnings: [], reads: [] });
    expect(CAPACITY_TABLE_LAYOUT.kind).toBe("mechanical.capacity_table");
  });
});
