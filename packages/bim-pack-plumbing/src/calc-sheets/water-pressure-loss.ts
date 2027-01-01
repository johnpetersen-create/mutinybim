import { catalogElementId, pipeSegmentOf, pipeFamilyOf, type BimElement, type MepSystem, type ModelState, type PipeDesign } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetCitation, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { fastestWaterPipe, pressureResultOf, waterPressureParts } from "../fields/water";
import { DEMAND_CURVE_LABELS } from "../routing/pipe/demand-curves";
import { directWaterFlow, pipeSystemReportOf, PRESSURE_TOLERANCE_PSI } from "../routing/pipe/hydraulics";
import { PLUMBING_SETTINGS_NAME } from "../routing/pipe/plumbing-settings";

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

/** The curves a sheet may be worked with in place of the model's. */
const PICKABLE_CURVES = ["ashrae_a", "ashrae_b", "ashrae_c", "ashrae_d", "ipc_e_valve", "ipc_e_tank", "legacy_fit"] as const;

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
  const opts = request.options;

  // Configurable sheet options (Hunter curve, street static PSI, velocity & friction limits)
  const rawCurve = typeof opts?.hunterCurve === "string" ? opts.hunterCurve.trim().toLowerCase() : "";
  // Loads already in gpm aren't fixture units, so no curve applies to them.
  const pickedCurve = directWaterFlow(system) ? undefined : PICKABLE_CURVES.find((id) => id === rawCurve);
  const supplyOverride = finiteOpt(opts, "supplyPsi");
  const maxVelOverride = finiteOpt(opts, "maxVelocityFps");
  const maxFricOverride = finiteOpt(opts, "maxFrictionPsi");

  // A picked curve or typed supply is solved, not scaled from the model's answer: the flow moves the supply pressure of a
  // flow test, the meter and backflow losses and even which fixture is critical, not only the friction.
  const inPlaceOf: PipeDesign | null =
    pickedCurve || supplyOverride !== null
      ? {
          ...(pickedCurve ? { demandCurve: pickedCurve, demandMethod: undefined, demandTable: undefined } : {}),
          ...(supplyOverride !== null ? { supplyPressurePsi: supplyOverride, flowTest: undefined } : {}),
        }
      : null;
  const outcome = inPlaceOf ? pipeSystemReportOf(model.elements, system.id, { inPlaceOf }) : pressureResultOf(model.elements, system.id);
  const report = outcome?.kind === "water" ? outcome : null;
  const parts = report ? waterPressureParts(system, report) : null;
  const fastest = report ? fastestWaterPipe(report) : null;
  /** The model's field, or this sheet's own solve when it doesn't use the model's inputs. */
  const bind = (path: string, solved: number | null | undefined) =>
    inPlaceOf && typeof solved === "number" && Number.isFinite(solved) ? { from: "typed" as const, value: solved } : field(path);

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

  const effectiveGpm = Math.round((report?.peakGpm ?? 0) * 10) / 10;
  const totalRunFt = report ? Math.round(report.segments.reduce((s, seg) => s + seg.lengthFt, 0)) : 0;
  const c = system.design?.pipe?.hazenC;
  const cFactor = report?.method.friction === "darcy" ? "Darcy" : c === undefined ? "H-W C by material" : `H-W C=${c}`;
  const curveName = !report ? "not solved yet" : (report.method.demandCurveLabel ?? (report.method.demand === "flow_is_gpm" ? "Loads read as gpm" : DEMAND_CURVE_LABELS.legacy_fit));
  const direct = report?.method.demand === "flow_is_gpm";
  const frictionBasis = report
    ? `${direct ? "" : `${Math.round(report.totalFixtureUnits * 10) / 10} WSFU → `}${effectiveGpm} gpm (${curveName}, ${cFactor}${totalRunFt > 0 ? `, ${totalRunFt} ft net` : ""})`
    : `${curveName} (${cFactor})`;

  const neededBasis = report?.critical
    ? `IPC Table 604.3 (${report.critical.label} min operating)`
    : "IPC Table 604.3 min operating pressure";

  const velBasis = fastest ? `Peak in ${fastest.label} (${Math.round(fastest.gpm * 10) / 10} gpm)` : "Peak pipe velocity across system";

  // A pass this report can't stand behind is left empty with its reason; a failure stands.
  const unverified = outcome?.kind === "not_calculated" ? [outcome.reason] : report && report.pass !== false ? (report.unverified ?? []) : [];
  // The limit checks read numbers that can be too low even when the system fails its pressure.
  const withheld = (reasons: readonly string[] | undefined) => (reasons && reasons.length > 0 ? { withheld: reasons.join(" ") } : {});
  // A changed level can move the critical fixture and a changed project
  // flow test or demand curve can alter the residual without a pipe edit.
  const members = [...(outcome?.memberIds ?? []), ...(report?.otherRuns ?? []).flatMap((run) => run.memberIds)];
  const reads = new Set([...members, catalogElementId("plumbing_settings", PLUMBING_SETTINGS_NAME)]);
  for (const id of members) {
    const el = model.elements[id];
    if (el?.kind === "run_segment" || el?.kind === "run_fitting") reads.add(el.levelId);
  }

  const inputs: CalcSheetInput[] = [
    {
      key: "supply",
      label: "Street static pressure",
      unit: "psi",
      bind: supplyOverride !== null ? { from: "typed", value: supplyOverride } : bind("water.supply_psi", report?.supplyPsi),
      basis: supplyBasis,
    },
    {
      key: "fixed",
      label: "Meter & backflow losses",
      unit: "psi",
      bind: bind("water.fixed_losses_psi", parts?.fixed),
      basis: fixedBasis,
    },
    {
      key: "elevation",
      label: "Static elevation head",
      unit: "psi",
      bind: bind("water.elevation_psi", parts?.elevation),
      basis: elevBasis,
    },
    {
      key: "friction",
      label: "Pipe & fitting friction",
      unit: "psi",
      bind: bind("water.friction_psi", parts?.friction),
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
      bind: bind("water.max_velocity_fps", fastest?.velocityFps),
      basis: velBasis,
    },
  ];

  const citations: CalcSheetCitation[] = [
    { section: "Most remote fixture method", note: "Friction from hydraulic pressure solve to most remote fixture; static head at 0.433 psi/ft." },
    {
      section: direct ? "Direct flow" : "Hunter WSFU demand",
      note: direct ? `Loads read as gpm: ${effectiveGpm} gpm at root. No fixture-unit curve applied.` : report
        ? `${curveName}: ${report.totalFixtureUnits} WSFU → ${effectiveGpm} gpm at root; branches capped at simultaneous fixture flow (IPC Table 604.3).`
        : `${curveName}; branches capped at simultaneous fixture flow (IPC Table 604.3).`,
    },
    ...(report?.flowTest
      ? [{ section: "Hydrant / service flow test", note: `Supply ${round(report.flowTest.availableAtDesignPsi, 3)} psi at design flow from ${report.flowTest.staticPsi} psi static / ${report.flowTest.residualPsi} psi @ ${report.flowTest.testGpm} gpm (N^1.85).` }]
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
      { key: "passes", label: "Pressure adequate (1=yes, 0=no)", formula: `{spare} >= -${PRESSURE_TOLERANCE_PSI.toFixed(9)}`, unit: "1", ...withheld(unverified) },
    ],
    checks: [
      {
        key: "velocity_check",
        label: "Velocity",
        value: "velocity",
        limit: { quantity: "velocity", system: system.systemKind },
        ...(maxVelOverride !== null ? { maxOverride: { value: maxVelOverride, unit: "ft/s", label: `configured limit ${maxVelOverride} ft/s` } } : {}),
        ...withheld(report?.tooLow?.velocity),
      },
      {
        key: "friction_check",
        label: "Pressure loss",
        value: "friction",
        limit: { quantity: "pressure", system: system.systemKind },
        ...(maxFricOverride !== null ? { maxOverride: { value: maxFricOverride, unit: "psi", label: `configured limit ${maxFricOverride} psi` } } : {}),
        ...withheld(report?.tooLow?.friction),
      },
    ],
    citations,
    reads: [...reads],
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
