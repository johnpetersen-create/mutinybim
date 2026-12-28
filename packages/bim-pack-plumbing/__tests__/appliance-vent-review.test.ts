// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * One appliance's exhaust and combustion air pipes against made-up limits. Worked by hand: up 3 ft from the connector,
 * then 20 ft out with one 90° elbow. The elbow's body takes the same length off both legs, so the straight pipe is
 * 23 ft less twice that, and an elbow that counts for 5 ft makes it 5 ft more.
 */
import { asElementId, builtinPartType, DEFAULT_SETTINGS, fittingBody, planCommit, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type RunFitting } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { applianceVentSpec, reviewApplianceVent, type ApplianceVentReview } from "../src";

beforeAll(() => installFirstPartyAddOns());

const FT = 304.8;
const IN = 25.4;
const ft = (v: number) => measure("length", v, "ft");
const inch = (v: number) => measure("length", v, "in");
const TYPE = "builtin:plumbing-water-heater-gas-tankless@1";
/** Made up for these tests. No maker's limits are in the repository. */
const RULE = { source: "Example instructions, p. 10", maxLength: ft(40), diameter: inch(3), elbows: [{ angleDeg: 90, counts: ft(5) }] };
const LIMITS = { source: RULE.source, maxLengthFt: 40, diameterIn: 3, elbow90Ft: 5 };

class Room {
  head: ModelState = { modelId: "vent", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  readonly top: number;
  constructor() {
    this.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    const definition = builtinPartType(TYPE)!.definition;
    this.ok({ type: "place_part", partId: "WH-1", typeId: TYPE, partType: definition, levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 4 * FT, mark: "WH-1" });
    this.top = 4 * FT + (definition.typeValues.height as number) + 60;
  }
  ok(command: object): this {
    const d = withUpgradePolicy(() => true, () => planCommit(this.head, [], { idempotencyKey: `k-${this.head.revision}`, baseRevision: this.head.revision, actor: { id: "a", name: "A", kind: "human" }, command: command as Command }, () => "2026-12-27T00:00:00.000Z", []));
    if (!d.ok) throw new Error(d.error.message);
    this.head = d.model;
    return this;
  }
  /** Puts a second heater beside it whose collars take pipe, as PVC vented heaters do. */
  pvc(rise: number, outward = true): this {
    const definition: PartTypeDefinition = {
      familyName: "Heater", typeName: "Pipe collars", category: "mechanical_equipment", description: "Drawn for this test.",
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"],
      connectors: [{ id: "flue", label: "Exhaust", domain: "pipe", systemKind: "vent", position: [0, 0, 600], direction: [0, 0, 1], shape: "round", diameter: 3 * IN, flowDirection: "out" }],
      geometry: [{ kind: "box", center: [0, 0, 300], size: [400, 300, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [400, 300] }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    this.ok({ type: "place_part", partId: "WH-2", typeId: "test-pvc-heater", partType: definition, levelId: "L1", position: { x: 20 * FT, y: 0 }, mark: "WH-2" });
    return this.ok({
      type: "route_run", idPrefix: "pvc", levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 3 * IN, material: "pvc" }, elevationMm: 8 * FT,
      system: { id: "sys-pvc", kind: "vent", name: "Exhaust" }, from: { kind: "part", partId: "WH-2", connectorId: "flue" },
      points: [{ x: 20 * FT, y: 0, elevationMm: 8 * FT }, { x: 20 * FT, y: 20 * FT, elevationMm: 8 * FT }],
      ...(rise > 0 ? { slopeInPerFt: rise, flow: outward ? "against_points" : "with_points" } : {}),
    });
  }
  /** Up 3 ft and out along +y. */
  run(port: "flue" | "intake" | "oa", out: number): this {
    const x = port === "flue" ? -85 : 85;
    const z = this.top + 3 * FT;
    return this.ok({
      type: "route_run", idPrefix: port, levelId: "L1", domain: "duct", size: { shape: "round", diameter: 3 * IN }, elevationMm: z,
      system: port === "flue" ? { id: "sys-ex", kind: "exhaust_air", name: "Exhaust" } : { id: "sys-air", kind: "outside_air", name: "Air" },
      from: { kind: "part", partId: "WH-1", connectorId: port }, points: [{ x, y: 0, elevationMm: z }, { x, y: out * FT, elevationMm: z }],
    });
  }
}
const both = () => new Room().run("flue", 20).run("intake", 23);
function review(r: Room, more: Record<string, unknown> = {}): ApplianceVentReview {
  const out = reviewApplianceVent(r.head, { appliance: "WH-1", rule: RULE, ...more });
  if ("refused" in out) throw new Error(out.refused);
  return out;
}
const found = (r: Room, more?: Record<string, unknown>) => review(r, more).problems.map((x) => x.problem);
const feet = (m: ReturnType<typeof ft> | null) => (m ? measureIn(m, "ft") : null);

describe("plumbing.review_appliance_vent", () => {
  it("measures both pipes and counts each elbow once", () => {
    const r = both();
    const out = review(r);
    const elbow = Object.values(r.head.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow" && e.systemId === "sys-ex")!;
    const body = Object.values(fittingBody(r.head.elements, elbow).takeoffs).reduce((t, v) => t + v, 0) / FT;
    expect(body).toBeGreaterThan(0.2);
    const [exhaust, air] = out.runs;
    expect(exhaust).toMatchObject({ kind: "exhaust", connector: "flue", leastRise: 0, status: "within_limit", elbows: [{ angleDeg: 90, count: 1 }] });
    expect(feet(exhaust!.straight)).toBeCloseTo(23 - body, 2);
    expect(feet(exhaust!.equivalentLength)).toBeCloseTo(28 - body, 2);
    expect(air).toMatchObject({ kind: "air", connector: "intake", status: "within_limit" });
    expect(feet(air!.equivalentLength)).toBeCloseTo(31 - body, 2);
    // 170 mm between the connectors, and 3 ft further out.
    expect(measureIn(out.separation!, "mm")).toBeCloseTo(Math.hypot(170, 3 * FT), 0);
    expect(out.problems).toEqual([]);
  });

  it("finds a pipe that is too long, at the limit and just over", () => {
    const length = feet(review(both()).runs[0]!.equivalentLength)!;
    expect(found(both(), { rule: { ...RULE, maxLength: ft(length + 0.001) }, airRule: RULE })).toEqual([]);
    const over = review(both(), { rule: { ...RULE, maxLength: ft(length - 0.01) }, airRule: RULE });
    expect(over.runs[0]?.status).toBe("too_long");
    expect(over.problems[0]).toMatchObject({ problem: "too_long", elementIds: ["WH-1"] });
    // Without the elbow's allowance it is over already, so it can only be longer.
    const least = review(both(), { rule: { source: "x", maxLength: ft(10), diameter: inch(3) }, airRule: RULE });
    expect(least.problems.map((p) => p.problem)).toEqual(["elbow_missing", "too_long"]);
    expect(least.problems[1]?.message).toContain("at least");
  });

  it("never calls a length within when something is missing or doesn't apply", () => {
    const none = review(both(), { rule: { source: "Example" } });
    expect(none.runs.map((x) => x.status)).toEqual(["not_known", "not_known"]);
    expect(none.problems.map((p) => p.problem)).toEqual(["elbow_missing", "limit_missing", "elbow_missing", "limit_missing"]);
    const wrong = review(both(), { rule: { ...RULE, diameter: inch(2), maxLength: ft(5) }, airRule: RULE });
    expect(wrong.runs[0]?.status).toBe("not_known");
    expect(wrong.problems.map((p) => p.problem)).toEqual(["wrong_size"]);
    // Missing allowances and wrong diameters affect equivalent length, not a known open end.
    expect(none.separation).toEqual(review(both()).separation);
    expect(wrong.separation).toEqual(none.separation);
    expect(found(new Room())).toEqual(["not_connected", "not_connected"]);
  });

  it("requires an applicable diameter even for a lower-bound length failure", () => {
    const out = review(both(), { rule: { source: RULE.source, elbows: RULE.elbows, maxLength: ft(10) }, airRule: RULE });
    expect(out.runs[0]?.status).toBe("not_known");
    expect(out.problems.map((p) => p.problem)).toEqual(["limit_missing"]);
  });

  it("refuses conflicting maker rows in either order, a zero rise denominator and a reused port", () => {
    const r = both();
    const run = (more: object) => reviewApplianceVent(r.head, { appliance: "WH-1", rule: RULE, ...more });
    const rows = [5, 10].map((n) => ({ angleDeg: 90, counts: ft(n) }));
    for (const elbows of [rows, [...rows].reverse()]) {
      expect(run({ rule: { ...RULE, maxLength: ft(30), elbows } })).toMatchObject({ refused: expect.stringContaining("Conflicting") });
    }
    expect(run({ rule: { ...RULE, minRise: { rise: inch(0.25), per: ft(0) } } })).toMatchObject({ refused: expect.stringContaining("positive") });
    expect(run({ airConnector: "flue" })).toMatchObject({ refused: expect.stringContaining("different") });
  });

  it("keeps Outdoor Air in the separation check and asks when an intake cannot be identified", () => {
    const change = (label: string) => {
      const r = new Room();
      const type = r.head.elements[TYPE];
      if (type?.kind !== "part_type") throw new Error("expected the heater type");
      const connectors = type.definition.connectors.map((c) => c.id === "intake" ? { ...c, id: "oa", label, systemKind: "outside_air" as const } : c);
      r.head = { ...r.head, elements: { ...r.head.elements, [TYPE]: { ...type, definition: { ...type.definition, connectors } } } };
      return r.run("flue", 20).run("oa", 23);
    };
    const spec = { appliance: "WH-1", rule: RULE, minSeparation: ft(4) };
    const out = review(change("Outdoor Air"), spec);
    expect(out.runs.map((v) => v.connector)).toEqual(["flue", "oa"]);
    expect(out.separation).toEqual(review(both()).separation);
    expect(out.problems.map((p) => p.problem)).toContain("too_close");
    const model = change("Unspecified").head;
    expect(reviewApplianceVent(model, spec)).toMatchObject({ refused: expect.stringContaining("airConnector") });
    const sheet = (ports: Record<string, string>) => applianceVentSpec(model, {
      subjectId: asElementId("WH-1"), options: { ...LIMITS, minSeparationFt: 4, ...ports },
    });
    expect(sheet({})).toMatchObject({ refused: expect.stringContaining("airConnector") });
    const explicit = sheet({ airConnector: "oa" });
    if ("refused" in explicit) throw Error(explicit.refused);
    const issue = out.problems.find((p) => p.problem === "too_close");
    if (!issue) throw Error("expected a spacing problem");
    expect(explicit.sections?.some((section) => section.rows.some((row) => row.includes(issue.message)))).toBe(true);
    expect(sheet({ airConnector: "oa", exhaustConnector: "missing" })).toMatchObject({ refused: expect.stringContaining("missing") });
    expect(sheet({ airConnector: "oa", exhaustConnector: "oa" })).toMatchObject({ refused: expect.stringContaining("different") });
  });

  it("reads how a piped exhaust rises on its way out", () => {
    const more = { appliance: "WH-2", rule: { ...RULE, minRise: { rise: inch(0.25), per: ft(1) } } };
    const good = review(new Room().pvc(0.25), more);
    expect(good.problems).toEqual([]);
    expect(good.runs).toHaveLength(1);
    expect(good.runs[0]!.leastRise).toBeCloseTo(0.25 / 12, 4);
    expect(good.runs[0]).toMatchObject({ status: "within_limit", elbows: [{ angleDeg: 90, count: 1 }] });
    expect(found(new Room().pvc(0.125), more)).toEqual(["rise_too_small"]);
    expect(review(new Room().pvc(0), more).problems[0]?.message).toBe("Example instructions, p. 10 asks for a rise of 0'-0 1/4\" in 1'-0\", so what condenses runs back to the appliance. A leg of WH-2's exhaust is level.");
    // Going down is a problem whatever the rule says.
    expect(found(new Room().pvc(0.25, false), { appliance: "WH-2" })).toEqual(["falls_away"]);
  });

  it("says a duct's rise can't be checked, since duct is drawn level", () => {
    const out = review(both(), { rule: { ...RULE, minRise: { rise: inch(0.25), per: ft(1) } }, airRule: RULE });
    expect(out.problems).toMatchObject([{ problem: "rise_not_drawn", elementIds: ["flue-s2"] }]);
    expect(out.runs[0]?.status).toBe("within_limit");
  });

  it("continues along a connected exhaust even when its final segment has a different system ID", () => {
    const r = both();
    const system = r.head.elements["sys-ex"], leg = r.head.elements["flue-s2"];
    if (system?.kind !== "mep_system" || leg?.kind !== "run_segment") throw Error("Missing exhaust");
    const other = asElementId("sys-ex-final");
    r.head = { ...r.head, elements: { ...r.head.elements, [other]: { ...system, id: other, name: "Final exhaust" }, [leg.id]: { ...leg, systemId: other } } };
    const regular = review(both());
    const out = review(r);
    expect(out.separation).toEqual(regular.separation);
    expect(out.runs[0]?.equivalentLength).toEqual(regular.runs[0]?.equivalentLength);
    const block = applianceVentSpec(r.head, { subjectId: asElementId("WH-1"), options: LIMITS });
    if ("refused" in block) throw Error(block.refused);
    expect(block.reads).toContain(other);
  });

  it("compares only proven ends and omits the distance for a shared run", () => {
    const seg = "flue-s2";
    const shared = both().ok({ type: "route_run", idPrefix: "other", levelId: "L1", domain: "duct", size: { shape: "round", diameter: 2 * IN }, elevationMm: both().top + 3 * FT, system: { id: "sys-ex", kind: "exhaust_air", name: "Exhaust" }, from: { kind: "run_branch", segmentId: seg }, points: [{ x: -85, y: 10 * FT, elevationMm: both().top + 3 * FT }, { x: -85 - 6 * FT, y: 10 * FT, elevationMm: both().top + 3 * FT }] });
    const r = review(shared, { minSeparation: ft(4) });
    expect(r.runs[0]).toMatchObject({ equivalentLength: null, status: "not_known", endsAt: null });
    expect(r.separation).toBeNull();
    const block = applianceVentSpec(shared.head, { subjectId: asElementId("WH-1"), options: { ...LIMITS, minSeparationFt: 4 } });
    if ("refused" in block) throw Error(block.refused);
    expect(JSON.stringify(block.sections)).not.toContain("Between the two open ends");
    expect(r.problems.map((p) => p.problem)).toEqual(["shared"]);
    expect(found(both(), { minSeparation: ft(3) })).toEqual([]);
    expect(found(both(), { minSeparation: ft(4) })).toEqual(["too_close"]);
  });

  it("prints as a block, in either unit system, and refuses what it can't read", () => {
    const r = both();
    const block = (options: Record<string, string | number | boolean>, m = r.head) => applianceVentSpec(m, { subjectId: asElementId("WH-1"), options });
    const spec = block({ ...LIMITS, minRiseInPerFt: 0.25 });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.map((s) => s.title)).toEqual(["Pipes", "Elbows", "Ends and falls", "To sort out"]);
    expect(spec.sections?.[0]?.rows.map((x) => [x[0], x[6]])).toEqual([["Exhaust", "Within"], ["Combustion air", "Within"]]);
    expect(spec.reads).toEqual(expect.arrayContaining(["WH-1", TYPE, "sys-ex", "sys-air", "flue-s1", "flue-s2", "intake-s2"]));
    const metric = block(LIMITS, { ...r.head, settings: { ...r.head.settings, unitSystem: "metric" } as ModelState["settings"] });
    if ("refused" in metric) throw new Error(metric.refused);
    expect(JSON.stringify(metric.sections)).toContain("mm");
    expect(block({ maxLengthFt: 40 })).toMatchObject({ refused: expect.stringContaining("source") });
    expect(block({ ...LIMITS, elbows: "90" })).toMatchObject({ refused: expect.stringContaining("elbows is not an option") });
    expect(reviewApplianceVent(r.head, { appliance: "WH-1", rule: { maxLength: ft(3) } })).toMatchObject({ refused: expect.stringContaining("rule.source") });
    expect(reviewApplianceVent(r.head, { appliance: "flue-s1", rule: RULE })).toEqual({ refused: "flue-s1 is not a placed part in this read." });
    expect(reviewApplianceVent(r.head, { appliance: "WH-1", rule: RULE, airConnector: "nope" })).toMatchObject({ refused: expect.stringContaining("no pipe or duct connector nope") });
    expect(reviewApplianceVent(r.head, { appliance: "WH-1", rule: RULE }, { holdsAll: (k: string) => k !== "run_segment" } as never)).toMatchObject({ refused: expect.stringContaining("reads.kinds") });
  });
});
