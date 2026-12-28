/**
 * Standalone curved viaduct demo for `@permitzip/bim-pack-bridge`.
 *
 * Builds a clean 3-span (120 m) curved viaduct baseline (zero lint findings),
 * reads QTO / schedules / Eurocode 2 calcs, then introduces one synthetic defect
 * at a time — verifying each of the seven `bridge.*` lint rules catches its exact
 * scenario cleanly. Synthetic values only; not for construction or permit use.
 */
import { PERMITZIP_DESIGN_CRITERIA } from "@permitzip/bim-calc";
import { exportIfc } from "@permitzip/bim-ifc";
import { commandSchema, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, runPackLint, type Finding } from "@permitzip/bim-pack";
import { withPackSet } from "@permitzip/bim-pack/runtime";
import {
  BRIDGE_CALCS,
  BRIDGE_COMMAND,
  BRIDGE_LINT,
  BRIDGE_PACK,
  bridgeShowcaseCommands,
  buildBearingSchedule,
  buildBridgeSummary,
  buildPileSchedule,
  type BearingScheduleRow,
  type BridgeSummary,
  type PileScheduleRow,
} from "../src";

export interface BridgeDemoScenario {
  /** Plain-English description of what goes wrong on the viaduct. */
  readonly what: string;
  /** The `bridge.*` lint rule that should catch it. */
  readonly rule: string;
  /** Element mark or name expected in the finding message. */
  readonly expectedToken: string;
  /** Commands applied on top of the clean baseline viaduct. */
  readonly change: readonly Record<string, unknown>[];
}

export interface BridgeDemoStepResult {
  readonly what: string;
  readonly expected: string;
  readonly expectedToken: string;
  readonly found: readonly Finding[];
}

export interface BridgeDemoReport {
  readonly baselineModel: ModelState;
  readonly baselineFindings: readonly Finding[];
  readonly summary: BridgeSummary;
  readonly pileSchedule: readonly PileScheduleRow[];
  readonly bearingSchedule: readonly BearingScheduleRow[];
  readonly steps: readonly BridgeDemoStepResult[];
  readonly ifcText: string;
}

const DEMO_LEVEL_ID = "L1";

export const BRIDGE_DEMO_SCENARIOS: readonly BridgeDemoScenario[] = [
  {
    what: "Pile P1-01 is driven short (only 1.5 m rock socket into -18 m rockhead vs 4.0 m required)",
    rule: BRIDGE_LINT.pileRockSocket,
    expectedToken: "P1-01",
    change: [
      {
        type: BRIDGE_COMMAND.updatePileAsBuilt,
        id: "brg-pile-p1-1",
        actualToeElevationMm: -19_500,
      },
    ],
  },
  {
    what: "Fixed bearing BRG-P1-W is given a +25 mm temperature preset offset",
    rule: BRIDGE_LINT.bearingSeatingLevel,
    expectedToken: "BRG-P1-W",
    change: [
      {
        type: BRIDGE_COMMAND.updateBearing,
        id: "brg-brg-p1-w",
        presetOffsetMm: 25,
      },
    ],
  },
  {
    what: "Tendon T-DEMO-01 has a 1800 mm bend fillet tighter than the 5000 mm minimum",
    rule: BRIDGE_LINT.tendonMinRadius,
    expectedToken: "T-DEMO-01",
    change: [
      {
        type: BRIDGE_COMMAND.placeTendon,
        id: "brg-pt-tight",
        levelId: DEMO_LEVEL_ID,
        mark: "T-DEMO-01",
        paths: [
          {
            radiusMm: 50,
            filletRadiusMm: 1800,
            pointsMm: [
              { x: 0, y: -3800, z: 9200 },
              { x: 20_000, y: -3800, z: 8300 },
              { x: 40_000, y: -3800, z: 9200 },
            ],
          },
        ],
        nominalDiameterMm: 15.7,
        ductDiameterMm: 100,
        strandCount: 19,
        minBendRadiusMm: 5000,
      },
    ],
  },
  {
    what: "Approach deck span has soffit headroom of 4500 mm below the 5500 mm clearance envelope",
    rule: BRIDGE_LINT.deckClearance,
    expectedToken: "Low-Clearance Approach Span",
    change: [
      {
        type: BRIDGE_COMMAND.createAlignment,
        id: "brg-al-low",
        levelId: DEMO_LEVEL_ID,
        name: "Low Approach Alignment",
        horizontal: [{ kind: "line", startPoint: { x: 130_000, y: 0 }, startDirectionRad: 0, lengthMm: 20_000 }],
        vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 20_000, startHeightMm: 7500, startGradient: 0 }],
      },
      {
        type: BRIDGE_COMMAND.createDeckSegment,
        id: "brg-deck-low",
        levelId: DEMO_LEVEL_ID,
        name: "Low-Clearance Approach Span",
        alignmentId: "brg-al-low",
        profileStations: [
          {
            distanceAlongMm: 0,
            outer: [{ x: -5000, y: -3000 }, { x: 5000, y: -3000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }],
          },
          {
            distanceAlongMm: 20_000,
            outer: [{ x: -5000, y: -3000 }, { x: 5000, y: -3000 }, { x: 5000, y: 0 }, { x: -5000, y: 0 }],
          },
        ],
        stepMm: 5000,
        minClearanceMm: 5500,
        groundReferenceElevationMm: 0,
      },
    ],
  },
  {
    what: "Composite approach span soffit deviates 350 mm from its design precamber (limit ±25 mm)",
    rule: BRIDGE_LINT.precamberSoffit,
    expectedToken: "Off-Camber Composite Span",
    change: [
      {
        type: BRIDGE_COMMAND.createAlignment,
        id: "brg-al-camber",
        levelId: DEMO_LEVEL_ID,
        name: "Approach Camber Alignment",
        horizontal: [{ kind: "line", startPoint: { x: 130_000, y: 0 }, startDirectionRad: 0, lengthMm: 20_000 }],
        vertical: [{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 20_000, startHeightMm: 10_000, startGradient: 0 }],
      },
      {
        type: BRIDGE_COMMAND.createCompositeGirder,
        id: "brg-deck-camber",
        levelId: DEMO_LEVEL_ID,
        name: "Off-Camber Composite Span",
        alignmentId: "brg-al-camber",
        startDistanceMm: 0,
        endDistanceMm: 20_000,
        deckWidthMm: 10_000,
        topSlabThicknessMm: 350,
        girderCount: 2,
        webDepthMm: 2200,
        flangeWidthMm: 800,
        doubleCompositeBottomSlabMm: 250,
        designSoffitElevationMm: 7550, // actual soffit is 10000 - 2800 = 7200 mm -> -350 mm deviation
        maxSoffitDeviationMm: 25,
      },
    ],
  },
  {
    what: "New substructure element requires ISO 19650 asset data but has a malformed Uniclass 2015 code",
    rule: BRIDGE_LINT.uniclassAssetData,
    expectedToken: "brg-pier-bad-meta",
    change: [
      {
        type: BRIDGE_COMMAND.placeSubstructure,
        id: "brg-pier-bad-meta",
        levelId: DEMO_LEVEL_ID,
        name: "Pier P-META",
        role: "pier",
        baseOutlineMm: [{ x: 130_000, y: -1500 }, { x: 132_000, y: -1500 }, { x: 132_000, y: 1500 }, { x: 130_000, y: 1500 }],
        baseZMm: 0,
        topZMm: 6000,
        meta: { assetId: "BRG-DEMO-PR-99", uniclassCode: "NOT_UNICLASS", requireAssetData: true },
      },
    ],
  },
  {
    what: "Tendon T-DEMO-02 has a 4250 mm estimated radius through three stations",
    rule: BRIDGE_LINT.tendonCurvature,
    expectedToken: "T-DEMO-02",
    change: [
      {
        type: BRIDGE_COMMAND.placeTendon,
        id: "brg-pt-estimate",
        levelId: DEMO_LEVEL_ID,
        mark: "T-DEMO-02",
        paths: [{
          radiusMm: 50,
          pointsMm: [
            { x: 0, y: -3800, z: 9200 },
            { x: 2000, y: -3800, z: 8700 },
            { x: 4000, y: -3800, z: 9200 },
          ],
        }],
        nominalDiameterMm: 15.7,
        minBendRadiusMm: 5000,
      },
    ],
  },
];

function applyCommands(model: ModelState, rawCommands: readonly Record<string, unknown>[]): ModelState {
  let current = model;
  for (const raw of rawCommands) {
    const parsed = commandSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid bridge demo command (${String(raw.type ?? "unknown")}): ${parsed.error.issues[0]?.message ?? "schema error"}`);
    }
    const res = executeCommand(current, parsed.data as Command);
    if (!res.ok) {
      throw new Error(`Bridge demo command ${parsed.data.type} failed: ${JSON.stringify(res)}`);
    }
    current = res.model;
  }
  return current;
}

/** Builds the clean 3-span curved viaduct baseline model (zero lint findings). */
export function buildDemoBridgeModel(modelId = "bridge-viaduct-demo"): ModelState {
  const packSet = PackSet.create([BRIDGE_PACK]);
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
      name: "Viaduct Datum",
      elevationMm: 0,
    };
    const showcaseCmds = bridgeShowcaseCommands({
      levelId: DEMO_LEVEL_ID,
      origin: { x: 0, y: 0 },
      idPrefix: "brg",
      includeCheckScenarios: false,
    });
    return applyCommands(empty, [levelCmd, ...showcaseCmds]);
  });
}

/** Runs the full baseline + one-mistake-at-a-time bridge demo and IFC 4.3 export. */
export function runBridgeDemo(): BridgeDemoReport {
  const packSet = PackSet.create([BRIDGE_PACK]);
  return withPackSet(packSet, () => {
    const baselineModel = buildDemoBridgeModel();
    const baselineFindings = runPackLint(baselineModel, packSet);
    const summary = buildBridgeSummary(baselineModel.elements);
    const pileSchedule = buildPileSchedule(baselineModel.elements);
    const bearingSchedule = buildBearingSchedule(baselineModel.elements);

    const steps: BridgeDemoStepResult[] = BRIDGE_DEMO_SCENARIOS.map((scenario) => {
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
      project: { id: "bridge-viaduct-demo", name: "Curved 3-Span Viaduct Demo" },
      facility: { kind: "bridge", predefinedType: "GIRDER" },
      timeStamp: "2026-12-13T18:00:00Z",
    });

    return {
      baselineModel,
      baselineFindings,
      summary,
      pileSchedule,
      bearingSchedule,
      steps,
      ifcText: exported.text,
    };
  });
}

/** Formats the bridge viaduct demo as a readable plain-text report. */
export function bridgeDemoText(report: BridgeDemoReport = runBridgeDemo()): string {
  const lines: string[] = [];
  const { summary, baselineFindings, steps } = report;

  lines.push("Curved 3-span viaduct demo (@permitzip/bim-pack-bridge)");
  lines.push("Synthetic drafting example only. Verify loads, bearing reactions and rock data for the project.");
  lines.push("");
  lines.push(
    `Baseline: ${summary.deckSegmentCount} deck spans, ${summary.substructureCount} piers/abutments, ` +
      `${summary.pileCount} piles (${summary.totalPileLengthM} m), ${summary.bearingCount} bearings, ` +
      `${summary.tendonCount} PT tendons (${summary.totalTendonSteelKg} kg steel).`,
  );
  lines.push(
    `Concrete QTO: ${summary.superstructureConcreteM3} m³ superstructure + ` +
      `${summary.substructureConcreteM3} m³ substructure + ${summary.pileConcreteM3} m³ piles = ${summary.totalConcreteM3} m³ total.`,
  );
  lines.push(
    baselineFindings.length === 0
      ? "Baseline lint: 0 findings (all 3 spans, 4 piles, 4 bearings, and 2 tendons pass)."
      : `Baseline lint: ${baselineFindings.length} unexpected finding(s).`,
  );

  const volCalc = BRIDGE_CALCS[0].execute(
    { spanLengthM: 40, endAreaM2: 16, midAreaM2: 11.7 },
    { code: null, criteria: PERMITZIP_DESIGN_CRITERIA, model: report.baselineModel },
  );
  if (volCalc.ok) {
    lines.push(`Sample Eurocode 2 prismoidal calc: ${volCalc.output.steps[0]?.detail ?? ""}`);
  }
  lines.push("");
  lines.push("Check scenarios (one defect at a time from the clean viaduct):");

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
  lines.push(`${caught} of ${steps.length} viaduct defects were each caught by their exact bridge check.`);
  return lines.join("\n");
}
