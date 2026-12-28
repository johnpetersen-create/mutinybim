/**
 * @jest-environment node
 *
 * Dryer exhaust length against sums worked by hand. The limits and allowances
 * are made up for these tests: the calc has none of its own.
 */
import { DEFAULT_SETTINGS, asElementId, executeCommand, shortestRunPath, type Command, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { CalcRegistry } from "@permitzip/bim-calc";
import { dryerExhaust, dryerExhaustCalc, dryerExhaustInput } from "../src/calc/dryer-exhaust";

const FT = 304.8;
const IN = 25.4;
const round4 = { shape: "round" as const, diameter: 4 * IN };
const EA = { id: "ea-dryer", kind: "exhaust_air" as const, name: "Dryer exhaust" };

const port = (id: string, position: [number, number, number], direction: [number, number, number], flowDirection: "in" | "out"): PartTypeDefinition["connectors"][number] =>
  ({ id, label: id, domain: "duct", systemKind: "exhaust_air", position, direction, shape: "round", diameter: 4 * IN, flowDirection });
const partType = (familyName: string, category: PartTypeDefinition["category"], connectors: PartTypeDefinition["connectors"]): PartTypeDefinition => ({
  familyName, typeName: "Test", category, description: familyName, typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors,
  geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 300, 300] }], symbol: [{ kind: "rect", center: [0, 0], size: [300, 300] }], source: { kind: "builtin", libraryVersion: "test" },
});
const DRYER = partType("Clothes dryer", "mechanical_equipment", [port("exhaust", [0, 0, 0], [0, 0, 1], "out")]);
const CAP = partType("Wall cap", "air_terminal", [port("inlet", [0, 0, 0], [-1, 0, 0], "in")]);
const FAN = partType("Exhaust booster", "duct_accessory", [port("in", [-0.5 * FT, 0, 0], [-1, 0, 0], "in"), port("out", [0.5 * FT, 0, 0], [1, 0, 0], "out")]);

const EMPTY: ModelState = { modelId: "dryer", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = (model: ModelState, commands: readonly Command[]): ModelState =>
  commands.reduce((m, c) => {
    const r = executeCommand(m, c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    return r.model;
  }, model);
const place = (partId: string, partTypeDef: PartTypeDefinition, xFt: number, heightFt: number): Command =>
  ({ type: "place_part", partId, typeId: `test:${partId}@1`, partType: partTypeDef, levelId: "L1", position: { x: xFt * FT, y: 0 }, offsetMm: heightFt * FT, mark: partId.toUpperCase() });

/** Up 8 ft from the dryer, then 12 ft over to the cap: one 90° gored elbow, the default for round duct. */
const base = run(EMPTY, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, place("dryer", DRYER, 0, 1), place("cap", CAP, 12, 9)]);
const model = run(base, [{
    type: "route_run", idPrefix: "dx", levelId: "L1", domain: "duct", size: round4, elevationMm: 9 * FT, system: EA, insulation: null,
    points: [], from: { kind: "part", partId: "dryer", connectorId: "exhaust" }, to: { kind: "part", partId: "cap", connectorId: "inlet" },
  }]);

const basis = {
  kind: "dryer_manufacturer" as const, source: "test instructions", max_length_ft: 30, duct_diameter_in: 4, fitting_source: "test table",
  fittings: [{ angle_deg: 90, construction: "gored" as const, allowance_ft: 4 }],
};
const route = { start_id: "dryer", terminal_id: "cap", terminal_duct_ft: 0.5 };
const ask = (over: Record<string, unknown> = {}, m: ModelState | null = model) => dryerExhaust(dryerExhaustInput.parse({ basis, route, transition_duct_ft: 0, ...over }), m);
/** The default round elbow is gored with r/D 1.5: 6 in from its corner to each face, off both legs. */
const STRAIGHT = 8 - 0.5 + (12 - 0.5) + 0.5;

describe("a route read from the model", () => {
  it("keeps the actual connected ports on both ends of the run", () => {
    expect(shortestRunPath(model.elements, "dryer", "cap")).toEqual(["dryer#exhaust", "dx-s1", expect.any(String), "dx-s2", "cap#inlet"]);
    expect(shortestRunPath(base.elements, "dryer", "cap")).toBeNull();
  });

  it("measures straight duct between fitting faces and adds the elbow's allowance once", () => {
    const r = ask();
    expect(r).toMatchObject({ status: "within_limit", straightFt: expect.closeTo(STRAIGHT, 4), fittingAllowanceFt: 4, developedFt: expect.closeTo(STRAIGHT + 4, 4), allowableFt: 30, missing: [], unsupported: [] });
    const elbows = r.pieces.filter((p) => p.kind === "elbow");
    expect(elbows).toEqual([expect.objectContaining({ construction: "gored", angleDeg: expect.closeTo(90, 6), radiusIn: expect.closeTo(6, 6), countedFt: 4, lengthFt: expect.closeTo((0.5 * Math.PI) / 2, 6) })]);
  });

  it("passes at the limit and fails just past it, before rounding", () => {
    const developed = ask().countedFt;
    expect(ask({ basis: { ...basis, max_length_ft: developed } }).status).toBe("within_limit");
    expect(ask({ basis: { ...basis, max_length_ft: developed - 0.00001 } }).status).toBe("over_limit");
  });

  it("uses the allowance for the elbow's own radius before one for any radius, and never one for another radius", () => {
    const withRadius = (radius_in: number) => ({ angle_deg: 90, construction: "gored", radius_in, allowance_ft: 1.75 });
    expect(ask({ basis: { ...basis, fittings: [...basis.fittings, withRadius(6)] } }).fittingAllowanceFt).toBe(1.75);
    const other = ask({ basis: { ...basis, fittings: [withRadius(8)] } });
    expect(other).toMatchObject({ status: "unverified", developedFt: null, missing: [expect.stringContaining("90° gored elbow of 6 in radius")] });
  });

  it.each([
    ["the elbow has no allowance", { basis: { ...basis, fittings: [] } }, /an allowance in basis.fittings/],
    ["only a smooth elbow has one", { basis: { ...basis, fittings: [{ angle_deg: 90, construction: "smooth", allowance_ft: 5 }] } }, /an allowance in basis.fittings/],
    ["two allowances disagree", { basis: { ...basis, fittings: [...basis.fittings, { angle_deg: 90, construction: "gored", allowance_ft: 5 }] } }, /more than one/],
    ["the allowances have no source", { basis: { ...basis, fitting_source: undefined } }, /fitting_source/],
    ["no length is given", { basis: { ...basis, max_length_ft: undefined } }, /max_length_ft/],
    ["the length's diameter isn't given", { basis: { ...basis, duct_diameter_in: undefined } }, /duct_diameter_in/],
    ["nobody said if there is a transition duct", { transition_duct_ft: undefined }, /transition_duct_ft/],
    ["the basis doesn't say if a transition duct counts", { transition_duct_ft: 5 }, /transition_counts/],
    ["the cap's sleeve isn't given", { route: { ...route, terminal_duct_ft: undefined } }, /terminal_duct_ft/],
    ["the terminal isn't in the model", { route: { ...route, terminal_id: "nope" } }, /no outlet terminal/],
    ["nothing is given to measure", { route: undefined }, /a route in the model, or pieces/],
  ])("is not verified when %s", (_why, over, words) => {
    const r = ask(over);
    expect(r.status).toBe("unverified");
    expect(r.missing.join("\n")).toMatch(words);
  });

  it("is not verified when the duct isn't joined to the terminal", () => {
    expect(ask({}, base)).toMatchObject({ status: "unverified", developedFt: null, missing: [expect.stringContaining("a connected duct from dryer to cap")] });
  });

  it("still says over when the part it can measure is already too long", () => {
    expect(ask({ basis: { ...basis, max_length_ft: 15, fittings: [] } })).toMatchObject({ status: "over_limit", developedFt: null });
  });

  it("leaves a branch out of the length and doesn't pass the duct", () => {
    const branched = run(model, [{
      type: "route_run", idPrefix: "br", levelId: "L1", domain: "duct", size: { ...round4, diameter: 3 * IN }, elevationMm: 9 * FT, system: EA, insulation: null,
      points: [{ x: 6 * FT, y: 0 }, { x: 6 * FT, y: 10 * FT }], from: { kind: "run_branch", segmentId: "dx-s2" },
    }]);
    const r = ask({}, branched);
    expect(r).toMatchObject({ status: "unverified", developedFt: null, countedFt: expect.closeTo(STRAIGHT + 4, 4), unsupported: [expect.stringContaining("also joins this duct")] });
    const trunk = branched.elements["dx-s2"];
    if (trunk?.kind !== "run_segment") throw new Error("Missing trunk");
    const tap = branched.elements[trunk.branches[0] ?? ""];
    if (tap?.kind !== "run_fitting") throw new Error("Missing takeoff");
    const elements = { ...branched.elements, [tap.id]: { ...tap, systemId: asElementId("ea-other") } };
    expect(shortestRunPath(elements, "dryer", tap.id)).toBeNull();
    expect(shortestRunPath(elements, "dryer", tap.id, { acrossSystems: true })).toContain(tap.id);
    expect(ask({}, { ...branched, elements })).toMatchObject({ status: "unverified", developedFt: null, unsupported: [expect.stringContaining("also joins this duct")] });
  });

  it("doesn't measure from partway along", () => {
    expect(ask({ route: { ...route, start_id: "dx-s2" } })).toMatchObject({ status: "unverified", unsupported: [expect.stringContaining("goes on past the start")] });
  });

  it("doesn't apply a length for one diameter to another, or call it over", () => {
    expect(ask({ basis: { ...basis, duct_diameter_in: 5, max_length_ft: 10 } })).toMatchObject({ status: "unverified", unsupported: [expect.stringContaining("5 in round duct and this duct is 4 in")] });
  });
});

describe("the transition duct", () => {
  it("compares the size of a modeled transition with the selected basis", () => {
    const riser = model.elements["dx-s1"];
    if (riser?.kind !== "run_segment") throw new Error("Missing riser");
    const flex = { ...riser, flex: { path: [] }, size: { ...round4, diameter: 3 * IN } };
    const m = { ...model, elements: { ...model.elements, [riser.id]: flex } };
    expect(ask({ transition_duct_ft: undefined, basis: { ...basis, transition_counts: false } }, m)).toMatchObject({
      status: "unverified", developedFt: null, unsupported: [expect.stringContaining("3 in")],
    });
  });

  it("counts only when the basis says so, and has its own limit", () => {
    const at = (transition_counts: boolean, max_transition_ft = 8) => ask({ transition_duct_ft: 6, basis: { ...basis, transition_counts, max_transition_ft } });
    expect(at(false)).toMatchObject({ status: "within_limit", transitionFt: 6, developedFt: expect.closeTo(STRAIGHT + 4, 4) });
    expect(at(true)).toMatchObject({ status: "within_limit", developedFt: expect.closeTo(STRAIGHT + 10, 4) });
    expect(at(false, 5).status).toBe("over_limit");
  });
});

describe("a fan in the duct", () => {
  const boosted = run(run(EMPTY, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, place("dryer", { ...DRYER, connectors: [port("exhaust", [0, 0, 0], [1, 0, 0], "out")] }, 0, 9), place("fan", FAN, 6, 9), place("cap", CAP, 12, 9)]), [
    ["a", "dryer", "exhaust", "fan", "in"], ["b", "fan", "out", "cap", "inlet"],
  ].map(([idPrefix = "", from = "", fromPort = "", to = "", toPort = ""]): Command => ({
    type: "route_run", idPrefix, levelId: "L1", domain: "duct", size: round4, system: EA, insulation: null, points: [],
    from: { kind: "part", partId: from, connectorId: fromPort }, to: { kind: "part", partId: to, connectorId: toPort },
  })));
  const power = { ...basis, kind: "power_ventilator_manufacturer" as const };

  it.each(["start_id", "terminal_id"])("doesn't let an inline fan shorten the route via %s", (key) => {
    expect(ask({ route: { ...route, [key]: "fan" } }, boosted)).toMatchObject({
      status: "unverified", developedFt: null, unsupported: [expect.stringContaining("in line with more duct")],
    });
  });

  it("does not use dryer limits when an unnamed inline part could require its own instructions", () => {
    const short = { ...basis, max_length_ft: 5, max_transition_ft: 1 };
    const result = ask({ basis: short, transition_duct_ft: 2 }, boosted);
    expect(result.straightFt).toBeGreaterThan(5);
    expect(result).toMatchObject({ status: "unverified", allowableFt: null, developedFt: null });
    expect(ask({ basis: short, route: { ...route, start_id: "fan" } }, boosted).status).toBe("unverified");
    expect(ask({ basis: short }).status).toBe("over_limit");
  });

  it("withholds the dryer limit when the route starts on the far side of the fan", () => {
    const partial = ask({ route: { ...route, start_id: "b-s1" }, basis: { ...basis, max_length_ft: 5 } }, boosted);
    expect(partial.countedFt).toBeCloseTo(6, 4);
    expect(partial.unsupported).toContainEqual(expect.stringContaining("goes on past the start"));
    expect(partial).toMatchObject({ status: "unverified", allowableFt: null, developedFt: null });
  });

  it("only prescribes a shorter transition when its limit applies", () => {
    const registry = new CalcRegistry();
    registry.register(dryerExhaustCalc);
    const instructions = (m: ModelState) => {
      const inputs = { route, basis: { ...basis, max_transition_ft: 1, transition_counts: false }, transition_duct_ft: 2 };
      const r = registry.run({ calc: "mech.dryer_exhaust_length", inputs, model: m });
      if (!r.ok) throw new Error(r.reason);
      return r.run.issues.map((issue) => issue.message);
    };
    expect(instructions(boosted)).not.toContainEqual(expect.stringContaining("Move the dryer"));
    expect(instructions(model)).toContainEqual(expect.stringContaining("Move the dryer"));
  });

  it("needs its maker's basis and its name, and then counts the distance through it", () => {
    expect(ask({}, boosted)).toMatchObject({ status: "unverified", unsupported: [expect.stringContaining("power_ventilator_id")] });
    expect(ask({ route: { ...route, power_ventilator_id: "fan" } }, boosted)).toMatchObject({ status: "unverified", unsupported: [expect.stringContaining("ventilator maker's instructions")] });
    expect(ask({ basis: power, route: { ...route, power_ventilator_id: "fan" } }, boosted)).toMatchObject({ status: "within_limit", developedFt: expect.closeTo(12.5, 4) });
    expect(ask({ basis: power }).status).toBe("unverified");
  });
});

describe("mech.dryer_exhaust_length", () => {
  const registry = new CalcRegistry();
  registry.register(dryerExhaustCalc);

  it("works from pieces alone and gives each part with its source", () => {
    const r = registry.run({ calc: "mech.dryer_exhaust_length", inputs: dryerExhaustCalc.info.example, model });
    if (!r.ok) throw new Error(r.reason);
    // Hand: 8 + 14 straight + 6 for the elbow = 28 of 40.
    expect(Object.fromEntries(r.run.values.map((v) => [v.key, v.value]))).toEqual({ straight_ft: 22, elbows: 1, fitting_allowance_ft: 6, transition_duct_ft: 0, developed_ft: 28, allowable_ft: 40, utilization_pct: 70, result: "Within the limit" });
    expect(r.run.citations.map((c) => c.text).join("\n")).toContain("installation instructions, exhaust length table");
  });

  it.each([{ basis: { ...basis, max_length_ft: 0 } }, { basis: { ...basis, max_length_ft: -5 } }, { basis: { ...basis, source: " " } }, { transition_duct_ft: -1 }, { surprise: 1 }])("refuses %j", (over) => {
    expect(registry.run({ calc: "mech.dryer_exhaust_length", inputs: { basis, route, ...over }, model }).ok).toBe(false);
  });
});
