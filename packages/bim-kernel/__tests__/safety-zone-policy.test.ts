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
  containsPoint,
  executeCommand,
  formatSafetyZoneRules,
  parseSafetyZoneRules,
  readSafetyZones,
  resolveSafetyZonePolicy,
  safetyZoneTriggerMatches,
  safetyZoneWindowSpan,
  safetyZoneWindowsOverlap,
  withUpgradePolicy,
  type Command,
  type ModelState,
} from "../src";

function run(model: ModelState, cmds: readonly Command[]): ModelState {
  let m = model;
  for (const c of cmds) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, c));
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    m = r.model;
  }
  return m;
}

describe("safety-zone-policy (kernel)", () => {
  it("formats, parses, and resolves rules with named roles overriding broad categories", () => {
    const encoded = formatSafetyZoneRules([
      { subject: "people", policy: "exclude" },
      { subject: "signaller", policy: "permit" },
    ]);
    expect(encoded).toBe("people:exclude; signaller:permit");
    const parsed = parseSafetyZoneRules(encoded);
    if ("problem" in parsed) throw new Error(parsed.problem);
    expect(parsed.rules).toEqual([
      { subject: "people", policy: "exclude" },
      { subject: "signaller", policy: "permit" },
    ]);

    // General worker -> excluded by "people"
    expect(resolveSafetyZonePolicy(parsed.rules, { category: "people" })?.policy).toBe("exclude");
    expect(resolveSafetyZonePolicy(parsed.rules, { category: "people", role: "labourer" })?.policy).toBe("exclude");
    // Named role "signaller" -> explicitly permitted, overriding "people"
    expect(resolveSafetyZonePolicy(parsed.rules, { category: "people", role: "signaller" })).toEqual({
      policy: "permit",
      matchedRule: { subject: "signaller", policy: "permit" },
    });
    // Unrelated category -> null (not governed by this zone)
    expect(resolveSafetyZonePolicy(parsed.rules, { category: "machines" })).toBeNull();
  });

  it("rejects malformed or duplicate rules without silently dropping them", () => {
    expect(() => formatSafetyZoneRules([])).toThrow(/at least one/);
    expect(() => formatSafetyZoneRules([
      { subject: "people", policy: "exclude" },
      { subject: "People", policy: "warn" },
    ])).toThrow(/more than once/);
    expect("problem" in parseSafetyZoneRules("people:block")).toBe(true);
    expect("problem" in parseSafetyZoneRules("bad-entry")).toBe(true);
  });

  it("computes exact time window overlap across date-only, timestamps, open ends, and adjacent shifts", () => {
    const morning = safetyZoneWindowSpan({ from: "2027-04-01T07:00Z", to: "2027-04-01T12:00Z" });
    const afternoon = safetyZoneWindowSpan({ from: "2027-04-01T12:00Z", to: "2027-04-01T17:00Z" });
    const midday = safetyZoneWindowSpan({ from: "2027-04-01T10:00Z", to: "2027-04-01T14:00Z" });
    const wholeDay = safetyZoneWindowSpan({ from: "2027-04-01", to: "2027-04-01" });
    const nextDay = safetyZoneWindowSpan({ from: "2027-04-02", to: "2027-04-02" });
    const instantIn = { startMs: Date.parse("2027-04-01T10:00Z"), endMs: Date.parse("2027-04-01T10:00Z") };
    const instantAfter = { startMs: Date.parse("2027-04-01T18:00Z"), endMs: Date.parse("2027-04-01T18:00Z") };

    expect(safetyZoneWindowsOverlap(morning, afternoon)).toBe(false);
    expect(safetyZoneWindowsOverlap(morning, midday)).toBe(true);
    expect(safetyZoneWindowsOverlap(wholeDay, afternoon)).toBe(true);
    expect(safetyZoneWindowsOverlap(wholeDay, nextDay)).toBe(false);
    expect(safetyZoneWindowsOverlap(morning, instantIn)).toBe(true);
    expect(safetyZoneWindowsOverlap(morning, instantAfter)).toBe(false);
  });

  it("matches motion triggers accurately", () => {
    expect(safetyZoneTriggerMatches("always", ["stationary"])).toBe(true);
    expect(safetyZoneTriggerMatches("moving", ["stationary"])).toBe(false);
    expect(safetyZoneTriggerMatches("moving", ["moving"])).toBe(true);
    expect(safetyZoneTriggerMatches("moving", ["slewing"])).toBe(true);
    expect(safetyZoneTriggerMatches("moving", ["reversing"])).toBe(true);
    expect(safetyZoneTriggerMatches("slewing", ["moving"])).toBe(false);
    expect(safetyZoneTriggerMatches("slewing", ["slewing"])).toBe(true);
    expect(safetyZoneTriggerMatches("reversing", ["moving"])).toBe(false);
    expect(safetyZoneTriggerMatches("reversing", ["reversing"])).toBe(true);
  });

  it("circumscribes circleOutline so points at exact 2.83 m radius stay inside", () => {
    const ring = circleOutline({ x: 10_000, y: 10_000 }, 2830, 32);
    expect(ring).toHaveLength(32);
    // Point at exact radius along midpoint between two vertices (angle = pi/32)
    const midAngle = Math.PI / 32;
    expect(containsPoint(ring, { x: 10_000 + 2829 * Math.cos(midAngle), y: 10_000 + 2829 * Math.sin(midAngle) })).toBe(true);
    // Point clearly outside radius
    expect(containsPoint(ring, { x: 10_000 + 2900, y: 10_000 })).toBe(false);
  });

  it("reads operational safety zones from the model, follows 4D stage windows, and reports malformed zones in skipped", () => {
    const empty: ModelState = { modelId: "sz-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const m = run(empty, [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "add_construction_stage", stageId: "st-dig", name: "Trench excavation", order: 1, plannedStart: "2027-04-01", plannedFinish: "2027-04-10" } as Command,
      {
        type: "create_zone", zoneId: "z-swing", name: "Excavator tail-swing", purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: circleOutline({ x: 10_000, y: 10_000 }, 2830), bottomMm: 0, topMm: 3200 },
      } as Command,
      {
        type: "set_element_values", elementIds: ["z-swing"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "swing_sector",
          [SAFETY_ZONE_RULES_KEY]: "people:exclude; signaller:permit",
          [SAFETY_ZONE_TRIGGER_KEY]: "slewing",
          [SITE_ZONE_STAGE_KEY]: "st-dig",
        },
      } as Command,
      {
        type: "create_zone", zoneId: "z-bad", name: "Broken zone", purpose: "firm:site_safety",
        outline: { levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }] },
      } as Command,
      {
        type: "set_element_values", elementIds: ["z-bad"],
        values: {
          [SAFETY_ZONE_KIND_KEY]: "exclusion",
          [SITE_ZONE_FROM_KEY]: "2027-05-01",
          [SITE_ZONE_TO_KEY]: "2027-04-01",
        },
      } as Command,
    ]);

    const read = readSafetyZones(m);
    expect(read.zones).toHaveLength(1);
    expect(read.zones[0]).toMatchObject({
      id: "z-swing",
      kind: "swing_sector",
      trigger: "slewing",
      bottomMm: 0,
      topMm: 3200,
      window: { from: "2027-04-01", to: "2027-04-10", stage: { id: "st-dig", name: "Trench excavation" } },
    });
    expect(read.skipped).toHaveLength(1);
    expect(read.skipped[0]).toContain("z-bad");
  });
});
