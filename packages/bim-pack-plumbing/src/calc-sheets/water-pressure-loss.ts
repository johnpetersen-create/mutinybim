import { pipeSegmentOf, pipeFamilyOf, type BimElement, type MepSystem, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetCitation, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { ASHRAE_CURVES, type DemandCurveId } from "../calc/packs/hunter/curves";
import { WATER_PSI_PER_FT, waterReportOf } from "../fields/water";
import { hunterStyleGpm, interpolateTable } from "../routing/pipe/hydraulics";

/**
 * Water pressure loss as a live sheet (round 12 P12, upgraded for explicit
 * engineering evidence & configurable inputs): street pressure, the losses
 * before the first drawn pipe (meter, backflow preventer), static elevation
 * head and friction along the path to the most remote fixture, residual
 * pressure vs. fixture minimum, and peak velocity/friction against firm or
 * sheet-configured limits.
 */

export const WATER_PRESSURE_LOSS_TEMPLATE_ID = "water_pressure_loss";

const IPC_E_VALVE_LABEL = "IPC Table E103.3 (Flushometer valve)";
const IPC_E_TANK_LABEL = "IPC Table E103.3 (Flush tank)";

export const WATER_HUNTER_CURVE_LABELS: Readonly<Record<string, string>> = {
  model: "Model default (IPC E103.3 / Hunter)",
  ipc_e_valve: IPC_E_VALVE_LABEL,
  ipc_e_tank: IPC_E_TANK_LABEL,
  ashrae_a: "ASHRAE Curve A (Restaurants)",
  ashrae_b: "ASHRAE Curve B (Hospitals / Hotels)",
  ashrae_c: "ASHRAE Curve C (Apartments)",
  ashrae_d: "ASHRAE Curve D (Offices / Schools)",
};

/** IPC Table E103.3(3) flushometer-valve and flush-tank WSFU → GPM curves. */
const IPC_E103_VALVE: ReadonlyArray<readonly [number, number]> = [
  [5, 15], [10, 27], [15, 31], [20, 35], [25, 38], [30, 42], [40, 46], [50, 51], [60, 54],
  [70, 58], [80, 61], [90, 64], [100, 67], [120, 73], [140, 77], [160, 82], [200, 91], [300, 108], [500, 143],
];
const IPC_E103_TANK: ReadonlyArray<readonly [number, number]> = [
  [1, 3], [3, 6.5], [5, 9.4], [10, 14.3], [15, 18.4], [20, 22], [25, 25], [30, 28], [40, 33],
  [50, 37.5], [60, 41.5], [70, 45], [80, 48], [90, 51], [100, 54], [120, 59], [140, 64], [160, 68.5], [200, 77], [300, 95], [500, 128],
];

function curveGpm(curveId: string, wsfu: number): { readonly gpm: number; readonly label: string } | null {
  if (!(wsfu > 0)) return null;
  if (curveId === "ashrae_a" || curveId === "ashrae_b" || curveId === "ashrae_c" || curveId === "ashrae_d") {
    const c = ASHRAE_CURVES[curveId];
    const val = interpolateTable(c.points.map((p) => ({ x: p.wsfu, y: p.gpm })), wsfu);
    if (val === null || !Number.isFinite(val)) return null;
    return {
      gpm: Math.round(val * 10) / 10,
      label: WATER_HUNTER_CURVE_LABELS[curveId] ?? c.label,
    };
  }
  if (curveId === "ipc_e_valve") {
    const val = interpolateTable(IPC_E103_VALVE.map(([x, y]) => ({ x, y })), wsfu);
    if (val === null || !Number.isFinite(val)) return null;
    return { gpm: Math.round(val * 10) / 10, label: IPC_E_VALVE_LABEL };
  }
  if (curveId === "ipc_e_tank") {
    const val = interpolateTable(IPC_E103_TANK.map(([x, y]) => ({ x, y })), wsfu);
    if (val === null || !Number.isFinite(val)) return null;
    return { gpm: Math.round(val * 10) / 10, label: IPC_E_TANK_LABEL };
  }
  if (curveId === "legacy_fit") {
    return { gpm: Math.round(hunterStyleGpm(wsfu) * 10) / 10, label: "Hunter power fit" };
  }
  return null;
}

function systemOf(model: Pick<ModelState, "elements">, id: string): MepSystem | null {
  const el = model.elements[id];
  if (el?.kind === "mep_system") return el;
  const seg = pipeSegmentOf(model.elements, id);
  const sys = seg ? model.elements[seg.systemId] : undefined;
  return sys?.kind === "mep_system" ? sys : null;
}

function finiteOpt(opts: Readonly<Record<string, unknown>> | undefined, key: string): number | null {
  const v = opts?.[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function levelLabelOf(elements: Readonly<Record<string, BimElement>>, elementId: string): string {
  const el = elements[elementId];
  if (!el || !("levelId" in el) || typeof el.levelId !== "string") return "";
  const lvl = elements[el.levelId];
  if (lvl?.kind === "level") {
    const short = lvl.name.replace(/^Level\s+/i, "L");
    return short;
  }
  return el.levelId;
}

export function waterPressureLossSpec(model: Pick<ModelState, "elements">, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  if (!request.subjectId) return { refused: "Pick the water system this sheet checks" };
  const system = systemOf(model, request.subjectId);
  if (!system || pipeFamilyOf(system.systemKind) !== "water") return { refused: "Water pressure loss needs a domestic water system: pick the system or one of its pipes" };
  const field = (path: string) => ({ from: "field" as const, subjectId: system.id, path });
  const report = waterReportOf(model.elements, system.id);
  const opts = request.options;

  // Configurable sheet options (Hunter curve, street static PSI, velocity & friction limits)
  const rawCurve = typeof opts?.hunterCurve === "string" ? opts.hunterCurve.trim().toLowerCase() : "";
  const curveOverride = rawCurve && rawCurve !== "model" && report ? curveGpm(rawCurve as DemandCurveId, report.totalFixtureUnits) : null;
  const supplyOverride = finiteOpt(opts, "supplyPsi");
  const maxVelOverride = finiteOpt(opts, "maxVelocityFps");
  const maxFricOverride = finiteOpt(opts, "maxFrictionPsi");

  // Compute explicit engineering basis text for every row (zero vague "from the model"!)
  const supplyBasis =
    supplyOverride !== null
      ? `Sheet override: ${supplyOverride} psi static`
      : report?.flowTest
        ? `Hydrant test: ${report.flowTest.staticPsi} static / ${report.flowTest.residualPsi} @ ${report.flowTest.testGpm} gpm`
        : report?.supplyPsi !== null && report?.supplyPsi !== undefined
          ? `Street main static (${Math.round(report.supplyPsi * 10) / 10} psi)`
          : "System street supply setting";

  const baseFixed = system.design?.pipe?.fixedLossesPsi ?? 0;
  const fixedParts: string[] = [];
  if (report && report.deviceLosses.length > 0) {
    for (const d of report.deviceLosses) fixedParts.push(`${d.label} (${Math.round(d.lossPsi * 10) / 10} psi)`);
  }
  if (baseFixed > 0) fixedParts.push(`Service allowance (${Math.round(baseFixed * 10) / 10} psi)`);
  const fixedBasis = fixedParts.length > 0 ? fixedParts.join(" + ") : "No inline meter/backflow losses";

  let elevBasis = "Static head @ 0.433 psi/ft";
  if (report?.critical) {
    const deltaFt = Math.round((report.critical.elevationFt - report.rootElevationFt) * 10) / 10;
    const lvl = levelLabelOf(model.elements, report.critical.elementId);
    const loc = lvl ? ` @ ${lvl}` : "";
    elevBasis = `Critical: ${report.critical.label}${loc} (${deltaFt >= 0 ? "+" : ""}${deltaFt} ft × 0.433)`;
  }

  // Compute demand / friction / velocity basis (and scale if Hunter curve override is selected)
  const basePeakGpm = report?.peakGpm ?? 0;
  const effectiveGpm = curveOverride ? curveOverride.gpm : Math.round(basePeakGpm * 10) / 10;
  const flowRatio = curveOverride && basePeakGpm > 0 ? curveOverride.gpm / basePeakGpm : 1;
  const baseCriticalFriction =
    report && report.supplyPsi !== null && report.critical
      ? Math.max(
          0,
          report.supplyPsi -
            ((system.design?.pipe?.fixedLossesPsi ?? 0) + (report.criticalDeviceLossPsi ?? 0)) -
            report.critical.pressure -
            (report.critical.elevationFt - report.rootElevationFt) * WATER_PSI_PER_FT,
        )
      : null;
  const scaledFriction = curveOverride && baseCriticalFriction !== null ? Math.round(baseCriticalFriction * Math.pow(flowRatio, 1.852) * 100) / 100 : null;
  const baseMaxVel = report && report.segments.length > 0 ? Math.max(...report.segments.map((s) => s.velocityFps)) : null;
  const scaledVel = curveOverride && baseMaxVel !== null ? Math.round(baseMaxVel * flowRatio * 100) / 100 : null;

  const totalRunFt = report ? Math.round(report.segments.reduce((s, seg) => s + seg.lengthFt, 0)) : 0;
  const cFactor = report?.method.friction === "darcy" ? "Darcy" : "H-W C=130";
  const curveName = curveOverride
    ? curveOverride.label
    : report?.method.demandCurveLabel ?? "IPC E103.3 / Hunter";
  const frictionBasis = report
    ? `${Math.round(report.totalFixtureUnits * 10) / 10} WSFU → ${effectiveGpm} gpm (${curveName}, ${cFactor}${totalRunFt > 0 ? `, ${totalRunFt} ft net` : ""})`
    : `${curveName} (${cFactor})`;

  const neededBasis = report?.critical
    ? `IPC Table 604.3 (${report.critical.label} min operating)`
    : "IPC Table 604.3 min operating pressure";

  const [firstSeg] = report?.segments ?? [];
  const maxVelSeg = report && firstSeg
    ? report.segments.reduce((best, cur) => (cur.velocityFps > best.velocityFps ? cur : best), firstSeg)
    : null;
  const velBasis = maxVelSeg
    ? `Peak in ${maxVelSeg.label} (${Math.round(maxVelSeg.gpm * flowRatio * 10) / 10} gpm)`
    : "Peak pipe velocity across system";

  const inputs: CalcSheetInput[] = [
    {
      key: "supply",
      label: "Street static pressure",
      unit: "psi",
      bind: supplyOverride !== null ? { from: "typed", value: supplyOverride } : field("water.supply_psi"),
      basis: supplyBasis,
    },
    {
      key: "fixed",
      label: "Meter & backflow losses",
      unit: "psi",
      bind: field("water.fixed_losses_psi"),
      basis: fixedBasis,
    },
    {
      key: "elevation",
      label: "Static elevation head",
      unit: "psi",
      bind: field("water.elevation_psi"),
      basis: elevBasis,
    },
    {
      key: "friction",
      label: "Pipe & fitting friction",
      unit: "psi",
      bind: scaledFriction !== null ? { from: "typed", value: scaledFriction } : field("water.friction_psi"),
      basis: frictionBasis,
    },
    {
      key: "needed",
      label: "Min. fixture pressure",
      unit: "psi",
      bind: field("water.min_fixture_psi"),
      basis: neededBasis,
    },
    {
      key: "velocity",
      label: "Max system velocity",
      unit: "ft/s",
      bind: scaledVel !== null ? { from: "typed", value: scaledVel } : field("water.max_velocity_fps"),
      basis: velBasis,
    },
  ];

  const citations: CalcSheetCitation[] = [
    { section: "Most remote fixture method", note: "Friction from hydraulic pressure solve to most remote fixture; static head at 0.433 psi/ft." },
    {
      section: "Hunter WSFU demand",
      note: report
        ? `${curveName}: ${report.totalFixtureUnits} WSFU → ${effectiveGpm} gpm at root; branches capped at simultaneous fixture flow (IPC Table 604.3).`
        : `${curveName}; branches capped at simultaneous fixture flow (IPC Table 604.3).`,
    },
    ...(report?.flowTest
      ? [{ section: "Hydrant / service flow test", note: `Supply ${report.flowTest.availableAtDesignPsi} psi at design flow from ${report.flowTest.staticPsi} psi static / ${report.flowTest.residualPsi} psi @ ${report.flowTest.testGpm} gpm (N^1.85).` }]
      : []),
    ...(report && report.deviceLosses.length > 0
      ? [{ section: "Inline device losses", note: `Modeled drops: ${report.deviceLosses.map((d) => `${d.label} (${Math.round(d.lossPsi * 100) / 100} psi, ${d.basis})`).join(", ")}.` }]
      : []),
  ];

  return {
    template: WATER_PRESSURE_LOSS_TEMPLATE_ID,
    title: `Water pressure loss, ${system.name}`,
    inputs,
    lookups: [],
    steps: [
      { key: "available", label: "Residual at critical fixture", formula: "{supply} - {fixed} - {elevation} - {friction}", unit: "psi" },
      { key: "spare", label: "Margin above minimum", formula: "{available} - {needed}", unit: "psi" },
      { key: "passes", label: "Pressure adequate (1=yes, 0=no)", formula: "{available} >= {needed}", unit: "1" },
    ],
    checks: [
      {
        key: "velocity_check",
        label: "Velocity",
        value: "velocity",
        limit: { quantity: "velocity", system: system.systemKind },
        ...(maxVelOverride !== null ? { maxOverride: { value: maxVelOverride, unit: "ft/s", label: `configured limit ${maxVelOverride} ft/s` } } : {}),
      },
      {
        key: "friction_check",
        label: "Pressure loss",
        value: "friction",
        limit: { quantity: "pressure", system: system.systemKind },
        ...(maxFricOverride !== null ? { maxOverride: { value: maxFricOverride, unit: "psi", label: `configured limit ${maxFricOverride} psi` } } : {}),
      },
    ],
    citations,
    result: { key: "available", label: "Residual at critical fixture (psi)" },
  };
}

export const WATER_PRESSURE_LOSS_TEMPLATE: CalcSheetTemplateRow = {
  id: WATER_PRESSURE_LOSS_TEMPLATE_ID,
  label: "Water pressure loss",
  discipline: "plumbing",
  subjectKinds: ["mep_system", "run_segment"],
  build: (model, request) => waterPressureLossSpec(model, request),
};
