// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";
import { CAPACITY_TABLE_DIAGRAM } from "@permitzip/bim-pack-mechanical";
import type { CoolingCapacityRow, CoolingCapacityTableSpec } from "@permitzip/bim-pack-thermal";
import { capacityOnType } from "./showcase-unit-selection";

/**
 * M-317: a rooftop unit's cooling tables, typed in the way a maker prints them.
 *
 * The tables are blank where the wet bulb would be above the dry bulb. The
 * reheat tables are printed at one entering dry bulb with the coil's bypass
 * factors, and many of their rows heat the air while they dry it. One reheat
 * row can't be right as printed, so it is left out and estimated. The unit runs
 * stage 1 at an airflow 1.8% under the lowest its tables print, so the table is
 * held there and the sheet says so. The sheet is a live drawing of the placed
 * unit's type with the cells marked.
 *
 * The unit is planned work on no duct system, so it joins no load, schedule of
 * served rooms or energy model of the building. Every number is made up.
 */
export const CAPACITY_TABLE_SHEET = "sheet-m317";
export const CAPACITY_TABLE_UNIT = "rtu-m317";
export const CAPACITY_TABLE_TYPE = "showcase.rtu-catalog-tables";

/** `airflowCfm`: the middle of the tables' airflows. `runsAtCfm`: what the unit moves in that stage. */
const STAGES = [
  { airflowCfm: 1300, runsAtCfm: 1080, btuh: 38_000, bypassFactors: { 1100: 0.05, 1300: 0.06, 1500: 0.08 } },
  { airflowCfm: 1900, runsAtCfm: 1900, btuh: 60_000, bypassFactors: { 1600: 0.06, 1900: 0.08, 2200: 0.11 } },
] as const;

/** Straight lines in each condition, to the nearest hundred. `reheatShare` of the cooling comes back as heat. */
function printed(stage: (typeof STAGES)[number], dryBulbs: readonly number[], reheatShare = 0): CoolingCapacityRow[] {
  const hundred = (v: number): number => Math.round(v / 100) * 100;
  return Object.keys(stage.bypassFactors).map(Number).flatMap((airflowCfm) =>
    [62, 67, 72, 77].flatMap((ewbF) =>
      dryBulbs.filter((edbF) => edbF >= ewbF).flatMap((edbF) =>
        [85, 95, 105].map((odbF) => {
          const total = stage.btuh * (1 + 0.012 * (ewbF - 67)) * (1 - 0.006 * (odbF - 95)) * (0.9 + (0.1 * airflowCfm) / stage.airflowCfm);
          const sensible = total * Math.min(1, 0.72 + 0.03 * (edbF - 80) - 0.035 * (ewbF - 67));
          return { airflowCfm, ewbF, edbF, odbF, totalBtuh: hundred(total * (reheatShare > 0 ? 1.04 - reheatShare : 1)), sensibleBtuh: hundred(sensible - reheatShare * total) };
        }),
      ),
    ),
  );
}

export const catalogTables = (): CoolingCapacityTableSpec => ({
  basis: "gross",
  source: "Made-up catalog table CAT-RTU-5, not a manufacturer's data",
  stages: STAGES.map((stage) => ({
    airflowCfm: stage.runsAtCfm,
    rows: printed(stage, [75, 80, 85]),
    subcooling: { rows: printed(stage, [80], 0.25), dryBulbCorrection: { tableDryBulbF: 80, bypassFactors: stage.bypassFactors } },
    hotGasReheat: {
      rows: printed(stage, [75], 0.65).filter((r) => !(r.airflowCfm === 1900 && r.ewbF === 62 && r.odbF === 95)),
      extrapolateMissing: true,
      dryBulbCorrection: { tableDryBulbF: 75, bypassFactors: stage.bypassFactors },
    },
  })),
});

function partType(): PartTypeDefinition {
  const capacity = capacityOnType(catalogTables());
  return {
    familyName: "Packaged rooftop unit",
    typeName: "5 ton two-stage, catalog tables (made up)",
    category: "mechanical_equipment",
    geometry: [{ kind: "box", center: [0, 0, 533.5], size: [2134, 1219, 1067] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [2134, 1219] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1" },
    connectors: [],
    typeParams: [...capacity.params],
    typeValues: { ...capacity.values },
    instanceParams: [],
    curves: capacity.curves,
  };
}

/** The type, one placed unit, and its tables drawn live. */
export const showcaseCapacityTableSheet = (): readonly Command[] => [
  { type: "save_part_types", label: "Rooftop unit with catalog tables (M-317)", types: [{ typeId: CAPACITY_TABLE_TYPE, definition: partType() }] },
  { type: "place_part", partId: CAPACITY_TABLE_UNIT, typeId: CAPACITY_TABLE_TYPE, levelId: "ROOF", position: { x: 38_000, y: -9_000 }, mark: "RTU-5C" },
  { type: "create_view", viewId: "view-m317", name: "RTU-5C Cooling Capacity Tables", viewType: "detail", props: { discipline: "mechanical", diagram: { kind: CAPACITY_TABLE_DIAGRAM, hints: { roots: [CAPACITY_TABLE_UNIT] } } } },
  { type: "create_sheet", sheetId: CAPACITY_TABLE_SHEET, number: "M-317", name: "COOLING CAPACITY TABLES AS PUBLISHED", discipline: "mechanical", group: "Mechanical", sortOrder: 417 },
  { type: "place_viewport", viewportId: "vp-m317", viewId: "view-m317", sheetId: CAPACITY_TABLE_SHEET, center: { x: 407, y: 305 }, title: "none" },
];
