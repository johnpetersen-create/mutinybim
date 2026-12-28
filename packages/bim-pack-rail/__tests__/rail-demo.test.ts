/** @jest-environment node */
import { evaluateHorizontalSegment, type HorizontalAlignmentSegment } from "@permitzip/bim-pack/runtime";
import { readStep } from "@permitzip/bim-ifc";
import { RAIL_DEMO_SCENARIOS, railDemoText, runRailDemo } from "../examples/corridor-demo";
import { railKit, railShowcaseCommands, RAIL_COMMAND, RAIL_LINT } from "../src";

describe("curved electrified railway corridor CLI demo", () => {
  const report = runRailDemo();

  it("starts from a clean 360 m curved electrified corridor baseline with zero lint findings", () => {
    expect(report.baselineFindings).toEqual([]);
    expect(report.summary.trackCorridorCount).toBe(1);
    expect(report.summary.totalTrackKm).toBeCloseTo(0.36, 3);
    expect(report.summary.turnoutCount).toBe(1);
    expect(report.summary.oleStructureCount).toBe(4);
    expect(report.summary.signalingAssetCount).toBe(3);
    expect(report.trackSchedule).toHaveLength(1);
    expect(report.oleSchedule).toHaveLength(4);
  });

  it("has one defect scenario covering every rail.* lint rule", () => {
    expect(RAIL_DEMO_SCENARIOS.map((s) => s.rule).sort()).toEqual(Object.values(RAIL_LINT).sort());
  });

  it.each(report.steps.map((s) => [s.expected, s]))("%s: catches the exact defect scenario", (rule, step) => {
    const s = step as (typeof report.steps)[number];
    expect(s.found.map((f) => f.rule)).toEqual([rule]);
    expect(s.found[0]!.message).toContain(s.expectedToken);
  });

  it("exports valid IFC 4.3 IfcRailway STEP text and formats the plain-text summary", () => {
    const step = readStep(report.ifcText);
    const types = new Set([...step.entities.values()].map((e) => e.type));
    expect(types.has("IFCRAILWAY")).toBe(true);
    expect(types.has("IFCALIGNMENT")).toBe(true);
    expect(types.has("IFCRAIL")).toBe(true);
    expect(types.has("IFCCABLESEGMENT")).toBe(true);
    expect(types.has("IFCSENSOR")).toBe(true);

    const text = railDemoText(report);
    expect(text).toContain(`${report.steps.length} of ${report.steps.length} railway defects were each caught by their exact rail check.`);
  });
});

it.each([{ x: 0, y: -140000 }, { x: 1234567.89, y: 7654321.125 }])(
  "joins the mainline arc to the transition without rounding at origin %j", (origin) => {
    const [command] = railShowcaseCommands({ levelId: "L1", origin });
    const [, transition, arc] = command?.horizontal as readonly HorizontalAlignmentSegment[];
    if (!transition || !arc) throw new Error("Missing mainline transition or arc");
    const end = evaluateHorizontalSegment(transition, transition.lengthMm);
    expect(arc.startPoint).toEqual({ x: end.x, y: end.y });
    expect(arc.startDirectionRad).toBe(end.directionRad);
    expect(arc.startRadiusMm).toBe(transition.endRadiusMm);
  },
);

it("dispatches every rail helper through its own registered command even on reused inputs", () => {
  const commands = [...railShowcaseCommands({ levelId: "L1", includeCheckScenarios: false }), { type: RAIL_COMMAND.moveSignalingAsset, id: "rail-sig-main-1", distanceAlongMm: 250000 }];
  for (const [key, build] of Object.entries(railKit)) {
    const type = RAIL_COMMAND[key as keyof typeof RAIL_COMMAND];
    const raw = commands.find(c => c.type === type);
    expect(raw).toBeDefined();
    const reused = { ...raw, type: "stale.type" };
    expect(build(reused as never)).toEqual(raw);
    expect(reused.type).toBe("stale.type");
  }
  expect(Object.keys(railKit).sort()).toEqual(Object.keys(RAIL_COMMAND).sort());
});
