/**
 * Single-source ASHRAE modified Hunter demand curve tables (WSFU -> GPM) and
 * human-readable curve labels shared cleanly by pipe hydraulics, calc sheets,
 * riser diagrams, and printable charts without circular module imports.
 */

export type AshraeCurveId = "ashrae_a" | "ashrae_b" | "ashrae_c" | "ashrae_d";

export interface DemandCurvePoint {
  readonly x: number;
  readonly y: number;
}

const pts = (rows: ReadonlyArray<readonly [number, number]>): readonly DemandCurvePoint[] =>
  rows.map(([x, y]) => ({ x, y }));

export const ASHRAE_CURVE_POINTS: Readonly<Record<AshraeCurveId, readonly DemandCurvePoint[]>> = {
  ashrae_a: pts([
    [0, 21.5], [5, 24.1], [10, 27.2], [15, 30.4], [20, 33.8], [25, 37.5], [30, 40.3], [35, 43.2], [40, 46.0], [43.25, 48.0], [45, 48.8], [50, 50.8],
    [60, 54.8], [70, 58.3], [75, 59.6], [80, 61.1], [90, 64.3], [100, 67.4], [110, 70.5], [125, 74.7], [150, 79.7], [175, 84.9], [200, 89.8], [225, 94.8], [250, 99.6],
  ]),
  ashrae_b: pts([
    [0, 10.3], [10, 13.1], [20, 16.2], [25, 17.6], [30, 19.0], [40, 22.3], [50, 25.0], [60, 26.8], [70, 28.9], [75, 29.9], [80, 31.0], [90, 32.7], [100, 34.2],
    [125, 38.3], [150, 41.1], [175, 43.9], [200, 46.0], [225, 48.1], [250, 50.3], [275, 52.6], [300, 54.7], [325, 57.1], [350, 59.2], [375, 62.2], [400, 64.3],
  ]),
  ashrae_c: pts([
    [0, 7.8], [5, 8.8], [10, 9.4], [15, 11.2], [20, 12.0], [25, 13.5], [30, 14.2], [35, 15.3], [40, 16.5], [45, 17.6], [50, 18.5], [60, 20.3], [70, 21.9], [80, 23.5], [90, 24.9], [100, 26.0],
    [125, 29.0], [150, 31.1], [175, 33.3], [200, 35.2], [225, 37.1], [250, 38.9], [275, 40.6], [300, 42.1], [325, 43.4], [350, 44.5], [375, 45.6], [400, 46.4],
  ]),
  ashrae_d: pts([
    [0, 5.1], [5, 5.8], [10, 6.6], [15, 7.4], [20, 8.2], [25, 8.6], [35, 10.7], [40, 11.0], [45, 11.4], [50, 12.5], [60, 13.3], [70, 14.2], [80, 15.0], [90, 15.8], [100, 16.6],
    [125, 18.8], [150, 20.7], [175, 22.0], [200, 23.5], [225, 24.9], [250, 26.2], [275, 27.1], [300, 28.1], [325, 29.1], [350, 29.8], [375, 30.4], [400, 31.0],
  ]),
};

/** IPC Table E103.3(3) flushometer-valve and flush-tank WSFU -> GPM points, one copy for the calc sheet and the pressure solve. */
export const IPC_E103_CURVE_POINTS: Readonly<Record<"ipc_e_valve" | "ipc_e_tank", readonly DemandCurvePoint[]>> = {
  ipc_e_valve: pts([
    [5, 15], [10, 27], [15, 31], [20, 35], [25, 38], [30, 42], [40, 46], [50, 51], [60, 54],
    [70, 58], [80, 61], [90, 64], [100, 67], [120, 73], [140, 77], [160, 82], [200, 91], [300, 108], [500, 143],
  ]),
  ipc_e_tank: pts([
    [1, 3], [3, 6.5], [5, 9.4], [10, 14.3], [15, 18.4], [20, 22], [25, 25], [30, 28], [40, 33],
    [50, 37.5], [60, 41.5], [70, 45], [80, 48], [90, 51], [100, 54], [120, 59], [140, 64], [160, 68.5], [200, 77], [300, 95], [500, 128],
  ]),
};

/** The points a named curve is solved on; null when it has none here (a firm curve, the power fit). */
export function demandCurvePointsOf(id: string | null | undefined): readonly DemandCurvePoint[] | null {
  if (isAshraeCurveId(id)) return ASHRAE_CURVE_POINTS[id];
  return id === "ipc_e_valve" || id === "ipc_e_tank" ? IPC_E103_CURVE_POINTS[id] : null;
}

/** What the demand is called when the system's own fixture-unit table gives it. */
export const OWN_DEMAND_TABLE_LABEL = "System's own demand table";

export const DEMAND_CURVE_LABELS: Readonly<Record<string, string>> = {
  ashrae_a: "ASHRAE Curve A (Restaurants)",
  ashrae_b: "ASHRAE Curve B (Hospitals / Hotels)",
  ashrae_c: "ASHRAE Curve C (Apartments)",
  ashrae_d: "ASHRAE Curve D (Offices / Schools)",
  ipc_e_valve: "IPC Table E103.3 (Flushometer valve)",
  ipc_e_tank: "IPC Table E103.3 (Flush tank)",
  legacy_fit: "Hunter power fit (Q = 1.47 FU^0.735)",
  firm: "Firm demand curve",
};

export function isAshraeCurveId(id: string | null | undefined): id is AshraeCurveId {
  return id === "ashrae_a" || id === "ashrae_b" || id === "ashrae_c" || id === "ashrae_d";
}

export function demandCurveLabelOf(id: string | null | undefined): string | null {
  if (!id) return null;
  return DEMAND_CURVE_LABELS[id] ?? id;
}
