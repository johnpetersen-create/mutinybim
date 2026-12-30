/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  SAFETY_ZONE_KIND_KEY,
  SAFETY_ZONE_RULES_KEY,
  SAFETY_ZONE_TRIGGER_KEY,
  SITE_ZONE_FROM_KEY,
  SITE_ZONE_STAGE_KEY,
  SITE_ZONE_TO_KEY,
  asRevision,
  circleOutline,
  executeCommand,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import { checkSafetyZoneMove } from "../src";

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

function baseSite(extra: readonly Command[] = []): ModelState {
  const empty: ModelState = { modelId: "safety-moves", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    ...extra,
  ]);
}

describe("site-safety zones checked against moves (#1541)", () => {
  it("flags a worker inside a 22 t excavator's 2.83 m tail-swing circle during a dig, permits a signaller, and clears outside window/trigger/radius", () => {
    const m = baseSite([
      { type: "add_construction_stage", stageId: "st-dig", name: "Utility trench dig", order: 1, plannedStart: "2027-04-01", plannedFinish: "2027-04-05" } as Command,
      {
        type: "create_zone",
        zoneId: "zone-excavator-tail-swing",
        name: "22t excavator tail-swing circle",
        purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: circleOutline({ x: 10_000, y: 10_000 }, 2830), bottomMm: 0, topMm: 3200 },
      } as Command,
      {
        type: "set_element_values",
        elementIds: ["zone-excavator-tail-swing"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "swing_sector",
          [SAFETY_ZONE_RULES_KEY]: "people:exclude; signaller:permit",
          [SAFETY_ZONE_TRIGGER_KEY]: "slewing",
          [SITE_ZONE_STAGE_KEY]: "st-dig",
        },
      } as Command,
    ]);

    const broken = run(m, [{
      type: "set_element_values",
      elementIds: ["zone-excavator-tail-swing"],
      values: { [SITE_ZONE_STAGE_KEY]: "missing-stage" },
    } as Command]);
    const missingStage = checkSafetyZoneMove(broken, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      activeTriggers: ["slewing"],
    });
    expect(missingStage.state).toBe("not-proven");
    expect(missingStage.skipped[0]).toContain("missing-stage");

    // 1. General worker at 2.10 m from slew centre during the dig while slewing -> BREACHED
    const breach = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-03T10:00Z" },
      activeTriggers: ["slewing"],
    });
    expect(breach.state).toBe("breached");
    expect(breach.breaches).toHaveLength(1);
    expect(breach.breaches[0]).toMatchObject({
      zoneId: "zone-excavator-tail-swing",
      zoneKind: "swing_sector",
      severity: "error",
      policy: "exclude",
      matchedRule: { subject: "people", policy: "exclude" },
      trigger: "slewing",
      window: { from: "2027-04-01", to: "2027-04-05", stage: { id: "st-dig", name: "Utility trench dig" } },
      subject: { category: "people" },
      witness: { zoneId: "zone-excavator-tail-swing", atMm: { x: 12_100, y: 10_000, z: 0 } },
    });
    expect(breach.breaches[0]!.summary).toContain("zone-excavator-tail-swing");
    expect(breach.breaches[0]!.summary).toContain("Utility trench dig");

    // 2. Named role "signaller" at exact same spot -> PERMITTED (not a breach)
    const signaller = checkSafetyZoneMove(m, {
      subject: { category: "people", role: "signaller" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-03T10:00Z" },
      activeTriggers: ["slewing"],
    });
    expect(signaller.state).toBe("clear");
    expect(signaller.breaches).toHaveLength(0);
    expect(signaller.permitted).toEqual([
      expect.objectContaining({ zoneId: "zone-excavator-tail-swing", matchedRule: { subject: "signaller", policy: "permit" } }),
    ]);

    // 3. Excavator not slewing (stationary) -> CLEAR
    const idle = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-03T10:00Z" },
    });
    expect(idle.state).toBe("clear");

    // 4. After the dig stage finishes -> CLEAR
    const after = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-06T10:00Z" },
      activeTriggers: ["slewing"],
    });
    expect(after.state).toBe("clear");

    // 5. Worker safely outside 2.83 m + 0.30 m body radius -> CLEAR
    const outside = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 13_500, y: 10_000 } },
      when: { at: "2027-04-03T10:00Z" },
      activeTriggers: ["slewing"],
    });
    expect(outside.state).toBe("clear");

    // 6. Moving the 4D stage shifts the active window automatically
    const shifted = run(m, [
      { type: "edit_construction_stage", stageId: "st-dig", plannedStart: "2027-04-10", plannedFinish: "2027-04-15" } as Command,
    ]);
    expect(checkSafetyZoneMove(shifted, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-03T10:00Z" },
      activeTriggers: ["slewing"],
    }).state).toBe("clear");
    expect(checkSafetyZoneMove(shifted, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 12_100, y: 10_000 } },
      when: { at: "2027-04-12T10:00Z" },
      activeTriggers: ["slewing"],
    }).state).toBe("breached");
  });

  it("flags a reversing vehicle crossing a pedestrian route during site hours and clears outside the window", () => {
    const m = baseSite([
      {
        type: "create_zone",
        zoneId: "zone-walkway",
        name: "North yard pedestrian route",
        purpose: "firm:site_safety",
        outline: {
          levelId: "L1",
          outline: [{ x: 20_000, y: 6_000 }, { x: 23_000, y: 6_000 }, { x: 23_000, y: 16_000 }, { x: 20_000, y: 16_000 }],
          bottomMm: 0,
          topMm: 2500,
        },
      } as Command,
      {
        type: "set_element_values",
        elementIds: ["zone-walkway"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "pedestrian_route",
          [SAFETY_ZONE_RULES_KEY]: "machines:exclude",
          [SAFETY_ZONE_TRIGGER_KEY]: "reversing",
          [SITE_ZONE_FROM_KEY]: "2027-04-01T07:00Z",
          [SITE_ZONE_TO_KEY]: "2027-04-01T17:00Z",
        },
      } as Command,
    ]);

    const vehicle = {
      wheelbaseMm: 3800,
      maxSteerDeg: 35,
      pieces: [{ id: "body", x: [-1200, 4600] as const, y: [-1250, 1250] as const, z: [300, 3000] as const }],
    };

    const impossible = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: {
        kind: "vehicle", levelId: "L1", vehicle,
        start: { x: 27_000, y: 11_000, headingDeg: 0 },
        segments: [{ kind: "arc", side: "left", radiusMm: 1, deg: -90 }],
      },
    });
    expect(impossible.state).toBe("not-proven");

    // Reversing from x = 27 m back 8 m: rear bumper starts at 25.8 m and hits x = 23 m at 2800 mm travel
    const reversing = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: {
        kind: "vehicle",
        levelId: "L1",
        vehicle,
        start: { x: 27_000, y: 11_000, headingDeg: 0 },
        segments: [{ kind: "straight", lengthMm: -8_000 }],
      },
      when: { at: "2027-04-01T10:30Z" },
    });
    expect(reversing.state).toBe("breached");
    expect(reversing.breaches[0]).toMatchObject({
      zoneId: "zone-walkway",
      zoneKind: "pedestrian_route",
      witness: { zoneId: "zone-walkway", piece: "body" },
    });
    expect(reversing.breaches[0]!.witness.enterMm).toBeCloseTo(2800, 0);

    // Driving forward away from the walkway (not reversing) -> CLEAR
    const forward = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: {
        kind: "vehicle",
        levelId: "L1",
        vehicle,
        start: { x: 14_000, y: 11_000, headingDeg: 0 },
        segments: [{ kind: "straight", lengthMm: 10_000 }],
      },
      when: { at: "2027-04-01T10:30Z" },
    });
    expect(forward.state).toBe("clear");

    // Reversing after shift -> CLEAR
    const night = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: {
        kind: "vehicle",
        levelId: "L1",
        vehicle,
        start: { x: 27_000, y: 11_000, headingDeg: 0 },
        segments: [{ kind: "straight", lengthMm: -8_000 }],
      },
      when: { at: "2027-04-01T21:00Z" },
    });
    expect(night.state).toBe("clear");
  });

  it("flags a walking worker entering a reversing path, reports warn policy as warning, and respects concave notches and floor heights", () => {
    // Concave L-shaped reversing path on L1 (0..2500 mm)
    const lShape = [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 2000 },
      { x: 2000, y: 2000 },
      { x: 2000, y: 6000 },
      { x: 0, y: 6000 },
    ];
    const m = baseSite([
      {
        type: "create_zone",
        zoneId: "zone-rev-l",
        name: "Delivery bay reversing path",
        purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: lShape, bottomMm: 0, topMm: 2500 },
      } as Command,
      {
        type: "set_element_values",
        elementIds: ["zone-rev-l"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "reversing_path",
          [SAFETY_ZONE_RULES_KEY]: "people:exclude; signaller:permit",
          [SAFETY_ZONE_TRIGGER_KEY]: "reversing",
        },
      } as Command,
      {
        type: "create_zone",
        zoneId: "zone-fall-warn",
        name: "Scaffold drop advisory",
        purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: [{ x: 15_000, y: 0 }, { x: 18_000, y: 0 }, { x: 18_000, y: 3000 }, { x: 15_000, y: 3000 }], bottomMm: 0, topMm: 3000 },
      } as Command,
      {
        type: "set_element_values",
        elementIds: ["zone-fall-warn"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "fall_zone",
          [SAFETY_ZONE_RULES_KEY]: "people:warn",
          [SAFETY_ZONE_TRIGGER_KEY]: "always",
        },
      } as Command,
    ]);

    // Worker standing in the concave notch (4500, 4500) -> CLEAR
    expect(checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 4500, y: 4500 } },
      activeTriggers: ["reversing"],
    }).state).toBe("clear");

    for (const points of [
      [{ x: 4500, y: 500 }, { x: 4500, y: 500 }],
      [{ x: 0, y: 0 }, { x: NaN, y: 500 }],
    ]) {
      const invalid = checkSafetyZoneMove(m, {
        subject: { category: "people" },
        motion: { kind: "path", levelId: "L1", points },
      });
      expect(invalid.state).toBe("not-proven");
    }

    // Worker walking from (4500, 4500) straight down into the bottom arm (4500, 500) -> BREACHED at y = 2300 mm (2200 mm travel with 300 mm body radius)
    const walk = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "path", levelId: "L1", points: [{ x: 4500, y: 4500 }, { x: 4500, y: 500 }], radiusMm: 300 },
      activeTriggers: ["reversing"],
    });
    expect(walk.state).toBe("breached");
    expect(walk.breaches[0]!.zoneId).toBe("zone-rev-l");
    expect(walk.breaches[0]!.witness.enterMm).toBeCloseTo(2200, 0);

    // Worker on Level 2 (z = 4000..5800 mm) directly above the Level 1 reversing path (0..2500 mm) -> CLEAR
    expect(checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L2", at: { x: 1000, y: 1000 } },
      activeTriggers: ["reversing"],
    }).state).toBe("clear");

    // Worker inside fall_zone with policy "warn" -> state "warn", warnings = 1, breaches = 0
    const warn = checkSafetyZoneMove(m, {
      subject: { category: "people" },
      motion: { kind: "standing", levelId: "L1", at: { x: 16_500, y: 1500 } },
    });
    expect(warn.state).toBe("warn");
    expect(warn.breaches).toHaveLength(0);
    expect(warn.warnings).toHaveLength(1);
    expect(warn.warnings[0]).toMatchObject({ zoneId: "zone-fall-warn", severity: "warning", policy: "warn" });
  });

  it("flags a slewing part (TurnMove) swinging its counterweight into a machine exclusion zone", () => {
    const base = baseSite([
      {
        type: "create_zone",
        zoneId: "zone-wall-pinch",
        name: "Fixed wall pinch exclusion",
        purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: [{ x: -1000, y: 2000 }, { x: 1000, y: 2000 }, { x: 1000, y: 4000 }, { x: -1000, y: 4000 }], bottomMm: 0, topMm: 3000 },
      } as Command,
      {
        type: "set_element_values",
        elementIds: ["zone-wall-pinch"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "exclusion",
          [SAFETY_ZONE_RULES_KEY]: "machines:exclude",
          [SAFETY_ZONE_TRIGGER_KEY]: "slewing",
        },
      } as Command,
    ]);
    const row = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, ...data } as BimElement);
    const m: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "pt-slew-arm": row("pt-slew-arm", "part_type", {
          definition: {
            familyName: "Excavator",
            typeName: "Counterweight boom",
            category: "generic",
            typeParams: [],
            typeValues: {},
            instanceParams: [],
            geometry: [{ kind: "box", center: [1500, 0, 1200], size: [3000, 800, 600] }],
            symbol: [],
            connectors: [],
            tagFields: [],
            source: { kind: "builtin", libraryVersion: "1" },
          },
        }),
        "part-excavator": row("part-excavator", "part", {
          typeId: "pt-slew-arm",
          levelId: "L1",
          position: { x: 0, y: 0 },
          offsetMm: 0,
          rotationDeg: 0,
          values: {},
          mark: "EX-1",
        }),
      },
    };

    const slew = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: { kind: "turn", partId: "part-excavator", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 90 },
    });
    expect(slew.state).toBe("breached");
    expect(slew.breaches[0]!.zoneId).toBe("zone-wall-pinch");
    expect(slew.breaches[0]!.witness.enterDeg).toBeGreaterThan(20);
    expect(slew.breaches[0]!.witness.enterDeg).toBeLessThan(70);
    // At 90° the arm is still inside. The end of the first contact bracket is not its exit.
    expect(slew.breaches[0]!.witness.exitDeg).toBeCloseTo(90, 3);
    const unresolved = checkSafetyZoneMove(m, {
      subject: { category: "machines" },
      motion: { kind: "turn", partId: "part-excavator", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 500_000 },
    });
    expect(unresolved.state).toBe("not-proven");
    expect(unresolved.skipped).toHaveLength(1);
  });
});
