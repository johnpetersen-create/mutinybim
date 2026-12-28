/** @jest-environment node */
import { importIfc, readStep } from "@permitzip/bim-ifc";
import { BRIDGE_DEMO_SCENARIOS, bridgeDemoText, runBridgeDemo } from "../examples/viaduct-demo";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { bridgeKit, bridgeShowcaseCommands, BRIDGE_COMMAND, BRIDGE_LINT, BRIDGE_PACK, buildBridgeSummary } from "../src";

describe("curved viaduct CLI demo", () => {
  const report = runBridgeDemo();

  it("starts from a clean 3-span curved viaduct baseline with zero lint findings", () => {
    expect(report.baselineFindings).toEqual([]);
    expect(report.summary.deckSegmentCount).toBe(3);
    expect(report.summary.substructureCount).toBe(4);
    expect(report.summary.pileCount).toBe(4);
    expect(report.summary.bearingCount).toBe(4);
    expect(report.summary.tendonCount).toBe(2);
    expect(report.pileSchedule).toHaveLength(4);
    expect(report.bearingSchedule).toHaveLength(4);
  });

  it("has one defect scenario covering every bridge.* lint rule", () => {
    expect(BRIDGE_DEMO_SCENARIOS.map((s) => s.rule).sort()).toEqual(Object.values(BRIDGE_LINT).sort());
  });

  it.each(report.steps.map((s) => [s.expected, s]))("%s: catches the exact defect scenario", (rule, step) => {
    const s = step as (typeof report.steps)[number];
    expect(s.found.map((f) => f.rule)).toEqual([rule]);
    expect(s.found[0]!.message).toContain(s.expectedToken);
  });

  it("retains the concrete subtotal of the composite deck and both extruded abutments on IFC read-back", () => {
    withPackSet(PackSet.create([BRIDGE_PACK]), () => {
      const base = report.baselineModel;
      const levels = Object.fromEntries(Object.entries(base.elements).filter(([, el]) => el.kind === "level"));
      const read = (text: string) => {
        const plan = importIfc(text, {
          model: { ...base, elements: levels, connections: [] }, sourceId: "demo", label: "demo",
          referenceId: "ref-demo", sourceKey: "demo", disciplines: ["structural", "civil"],
        });
        return buildBridgeSummary(Object.fromEntries(plan.records.map((r) => [r.id, r])));
      };
      expect(read(report.ifcText)).toMatchObject({
        deckSegmentCount: 3, substructureCount: 4,
        superstructureConcreteM3: report.summary.superstructureConcreteM3,
        substructureConcreteM3: report.summary.substructureConcreteM3,
        totalConcreteM3: report.summary.totalConcreteM3,
      });
      // Invalid subtotals fall back to the same geometry-only result as an absent property.
      const replaceSubtotal = (value: string) => report.ifcText.replace("IFCREAL(240.)", value);
      const gross = read(replaceSubtotal("$")).superstructureConcreteM3;
      expect(gross).toBeGreaterThan(report.summary.superstructureConcreteM3);
      for (const bad of ["IFCREAL(-1.)", "IFCREAL(0.)", "IFCREAL(9999.)", "IFCLABEL('240')"]) {
        expect(read(replaceSubtotal(bad)).superstructureConcreteM3).toBe(gross);
      }
    });
  });

  it("exports valid IFC 4.3 IfcBridge STEP text and formats the plain-text summary", () => {
    const step = readStep(report.ifcText);
    const types = new Set([...step.entities.values()].map((e) => e.type));
    expect(types.has("IFCBRIDGE")).toBe(true);
    expect(types.has("IFCALIGNMENT")).toBe(true);
    expect(types.has("IFCPILE")).toBe(true);
    expect(types.has("IFCBEARING")).toBe(true);
    expect(types.has("IFCTENDON")).toBe(true);

    const text = bridgeDemoText(report);
    expect(text).toContain(`${report.steps.length} of ${report.steps.length} viaduct defects were each caught by their exact bridge check.`);
  });
});

it("dispatches every bridge helper through its own registered command even on reused inputs", () => {
  const commands = [...bridgeShowcaseCommands({ levelId: "L1", includeCheckScenarios: false }), ...BRIDGE_DEMO_SCENARIOS.flatMap(s => s.change)];
  for (const [key, build] of Object.entries(bridgeKit)) {
    const type = BRIDGE_COMMAND[key as keyof typeof BRIDGE_COMMAND];
    const raw = commands.find(c => c.type === type);
    expect(raw).toBeDefined();
    const reused = { ...raw, type: "stale.type" };
    expect(build(reused as never)).toEqual(raw);
    expect(reused.type).toBe("stale.type");
  }
  expect(Object.keys(bridgeKit).sort()).toEqual(Object.keys(BRIDGE_COMMAND).sort());
});
