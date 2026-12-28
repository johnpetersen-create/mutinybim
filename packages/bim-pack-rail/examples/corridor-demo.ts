/**
 * Standalone curved electrified railway corridor demo for `@permitzip/bim-pack-rail`.
 *
 * Builds a clean 360 m curved 25 kV AC high-speed railway corridor baseline
 * (zero lint findings), prints QTO / schedules / EN 13803 equilibrium cant calc,
 * then introduces one synthetic defect at a time — including a cross-discipline
 * overbridge pier fouling the UIC GC kinematic structure gauge — verifying all
 * four `rail.*` lint rules catch their exact scenarios.
 *
 * Synthetic values only. Verify operating limits against the railway’s requirements.
 */
import { PERMITZIP_DESIGN_CRITERIA } from "@permitzip/bim-calc";
import { exportIfc } from "@permitzip/bim-ifc";
import { commandSchema, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, runPackLint, type Finding } from "@permitzip/bim-pack";
import { BRIDGE_COMMAND, BRIDGE_PACK } from "@permitzip/bim-pack-bridge";
import { withPackSet } from "@permitzip/bim-pack/runtime";
import {
  buildRailOleSchedule,
  buildRailSummary,
  buildRailTrackSchedule,
  RAIL_CALCS,
  RAIL_COMMAND,
  RAIL_LINT,
  RAIL_PACK,
  railShowcaseCommands,
  type RailOleScheduleRow,
  type RailSummary,
  type RailTrackScheduleRow,
} from "../src";

export interface RailDemoScenario {
  /** Plain-English description of what goes wrong on the railway corridor. */
  readonly what: string;
  /** The `rail.*` lint rule that should catch it. */
  readonly rule: string;
  /** Element mark or name expected in the finding message. */
  readonly expectedToken: string;
  /** Commands applied on top of the clean baseline corridor. */
  readonly change: readonly Record<string, unknown>[];
}

export interface RailDemoStepResult {
  readonly what: string;
  readonly expected: string;
  readonly expectedToken: string;
  readonly found: readonly Finding[];
}

export interface RailDemoReport {
  readonly baselineModel: ModelState;
  readonly baselineFindings: readonly Finding[];
  readonly summary: RailSummary;
  readonly trackSchedule: readonly RailTrackScheduleRow[];
  readonly oleSchedule: readonly RailOleScheduleRow[];
  readonly steps: readonly RailDemoStepResult[];
  readonly ifcText: string;
}

const DEMO_LEVEL_ID = "L1";

export const RAIL_DEMO_SCENARIOS: readonly RailDemoScenario[] = [
  {
    what: "An overbridge pier is placed 1.2 m from track centreline, fouling the UIC GC kinematic clearance envelope",
    rule: RAIL_LINT.kinematicClearance,
    expectedToken: "Fouling Overbridge Pier",
    change: [
      {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "rail-demo-pier-foul",
        levelId: DEMO_LEVEL_ID,
        name: "Fouling Overbridge Pier",
        role: "pier",
        baseOutlineMm: [
          { x: 59_000, y: 1100 },
          { x: 61_000, y: 1100 },
          { x: 61_000, y: 2300 },
          { x: 59_000, y: 2300 },
        ],
        baseZMm: -500,
        topZMm: 6500,
      },
    ],
  },
  {
    what: "A curved track corridor runs 280 km/h around the R=2500 m arc with 95 mm cant (cant deficiency 275 mm > 110 mm limit)",
    rule: RAIL_LINT.cantDeficiency,
    expectedToken: "Overspeed Curve Track",
    change: [
      {
        type: RAIL_COMMAND.createTrackCorridor,
        id: "rail-demo-trk-fast",
        levelId: DEMO_LEVEL_ID,
        name: "Overspeed Curve Track",
        alignmentId: "rail-al-up",
        startDistanceMm: 240_000,
        endDistanceMm: 360_000,
        designSpeedKmh: 280,
        maxCantDeficiencyMm: 110,
      },
    ],
  },
  {
    what: "A 25 kV OLE wire span has ±420 mm pantograph stagger exceeding the ±300 mm dewirement envelope",
    rule: RAIL_LINT.oleStaggerHeight,
    expectedToken: "Excessive Stagger OLE Span",
    change: [
      {
        type: RAIL_COMMAND.createOleWireSpan,
        id: "rail-demo-ole-stagger",
        levelId: DEMO_LEVEL_ID,
        name: "Excessive Stagger OLE Span",
        alignmentId: "rail-al-up",
        startDistanceMm: 0,
        endDistanceMm: 120_000,
        contactHeightMm: 5080,
        staggerMm: 420,
      },
    ],
  },
  {
    what: "A lineside ETCS balise requires ISO 19650 asset data but carries a malformed Uniclass 2015 code",
    rule: RAIL_LINT.uniclassAssetData,
    expectedToken: "rail-demo-sig-meta",
    change: [
      {
        type: RAIL_COMMAND.placeSignalingAsset,
        id: "rail-demo-sig-meta",
        levelId: DEMO_LEVEL_ID,
        mark: "BG-BAD-META",
        category: "etcs_balise",
        alignmentId: "rail-al-up",
        distanceAlongMm: 150_000,
        offsetLateralMm: 0,
        meta: { assetId: "RL-DEMO-SIG-999", uniclassCode: "NOT_UNICLASS", requireAssetData: true },
      },
    ],
  },
];

function applyCommands(model: ModelState, rawCommands: readonly Record<string, unknown>[]): ModelState {
  let current = model;
  for (const raw of rawCommands) {
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid rail demo command (${String(raw.type ?? "unknown")}): ${parsed.error.issues[0]?.message ?? "schema error"}`);
    }
    const res = executeCommand(current, parsed.data as Command);
    if (!res.ok) {
      throw new Error(`Rail demo command ${parsed.data.type} failed: ${JSON.stringify(res)}`);
    }
    current = res.model;
  }
  return current;
}

/** Builds the clean 360 m curved electrified railway corridor baseline model (zero lint findings). */
export function buildDemoRailModel(modelId = "rail-corridor-demo"): ModelState {
  const packSet = PackSet.create([BRIDGE_PACK, RAIL_PACK]);
  return withPackSet(packSet, () => {
    const empty: ModelState = {
      modelId,
      revision: 0 as Revision,
      elements: {},
      connections: [],
      settings: { ...DEFAULT_SETTINGS, unitSystem: "metric", packs: packSet.pins() },
    };
    const levelCmd: Record<string, unknown> = {
      type: "create_level",
      levelId: DEMO_LEVEL_ID,
      name: "Trackbed Datum",
      elevationMm: 0,
    };
    const showcaseCmds = railShowcaseCommands({
      levelId: DEMO_LEVEL_ID,
      origin: { x: 0, y: 0 },
      idPrefix: "rail",
      includeCheckScenarios: false,
    });
    return applyCommands(empty, [levelCmd, ...showcaseCmds]);
  });
}

/** Runs the full baseline + one-defect-at-a-time railway demo and IFC 4.3 export. */
export function runRailDemo(): RailDemoReport {
  const packSet = PackSet.create([BRIDGE_PACK, RAIL_PACK]);
  return withPackSet(packSet, () => {
    const baselineModel = buildDemoRailModel();
    const baselineFindings = runPackLint(baselineModel, packSet);
    const summary = buildRailSummary(baselineModel.elements);
    const trackSchedule = buildRailTrackSchedule(baselineModel.elements);
    const oleSchedule = buildRailOleSchedule(baselineModel.elements);

    const steps: RailDemoStepResult[] = RAIL_DEMO_SCENARIOS.map((scenario) => {
      const mutated = applyCommands(baselineModel, scenario.change);
      const found = runPackLint(mutated, packSet);
      return {
        what: scenario.what,
        expected: scenario.rule,
        expectedToken: scenario.expectedToken,
        found,
      };
    });

    const exported = exportIfc({
      model: baselineModel,
      project: { id: "rail-corridor-demo", name: "Curved Electrified High-Speed Railway Demo" },
      facility: { kind: "railway", predefinedType: "USERDEFINED", objectType: "TRACKSTRUCTURE" },
      timeStamp: "2026-12-13T18:00:00Z",
    });

    return {
      baselineModel,
      baselineFindings,
      summary,
      trackSchedule,
      oleSchedule,
      steps,
      ifcText: exported.text,
    };
  });
}

/** Formats the railway corridor demo as a readable plain-text report. */
export function railDemoText(report: RailDemoReport = runRailDemo()): string {
  const lines: string[] = [];
  const { summary, baselineFindings, steps } = report;

  lines.push("Curved electrified high-speed railway corridor demo (@permitzip/bim-pack-rail)");
  lines.push("Synthetic drafting example only. Verify speeds, cant and clearance limits for the project.");
  lines.push("");
  lines.push(
    `Baseline: ${summary.trackCorridorCount} track corridor (${summary.totalTrackKm} track-km, ${summary.totalRailSteelTonnes} t rail steel, ` +
      `${summary.totalSleepers} sleepers, ${summary.totalBallastM3} m³ ballast), ${summary.turnoutCount} turnout, ` +
      `${summary.oleStructureCount} OLE masts, ${summary.totalOleWireLengthM} m OLE wire, ${summary.signalingAssetCount} signaling assets.`,
  );
  lines.push(
    baselineFindings.length === 0
      ? "Baseline lint: 0 findings (360 m curved corridor, OLE, signaling, and UIC GC clearance pass)."
      : `Baseline lint: ${baselineFindings.length} unexpected finding(s).`,
  );

  const cantCalc = RAIL_CALCS[0].execute(
    { speedKmh: 200, radiusM: 2500, appliedCantMm: 95 },
    { code: null, criteria: PERMITZIP_DESIGN_CRITERIA, model: report.baselineModel },
  );
  if (cantCalc.ok) {
    lines.push(`Sample EN 13803 cant calc: ${cantCalc.output.steps.map((s) => s.detail).join("; ")}`);
  }
  lines.push("");
  lines.push("Check scenarios (one defect at a time from the clean corridor):");

  let caught = 0;
  for (const [idx, step] of steps.entries()) {
    lines.push(`${idx + 1}. ${step.what}.`);
    for (const f of step.found) {
      lines.push(`   [${f.severity}] ${f.rule}`);
      lines.push(`   ${f.message}`);
    }
    const ok =
      step.found.length === 1 &&
      step.found[0]!.rule === step.expected &&
      step.found[0]!.message.includes(step.expectedToken);
    if (ok) caught++;
    lines.push(ok ? `   OK: caught by ${step.expected}` : `   UNEXPECTED: expected 1 finding from ${step.expected}`);
  }

  lines.push("");
  lines.push(`${caught} of ${steps.length} railway defects were each caught by their exact rail check.`);
  return lines.join("\n");
}
