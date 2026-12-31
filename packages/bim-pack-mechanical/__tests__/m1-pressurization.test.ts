/**
 * @jest-environment node
 *
 * The pressurization and makeup-air calcs on the plugin interface (ROADMAP M1
 * on F9). Before this change bim-calc had no `mechanical/pressurization.ts` or
 * `mechanical/makeup-air.ts`, the registry listed neither id, and the
 * space-use library carried no design pressure, so every test here fails on
 * the old tree (imports missing; `builtinCalcRegistry().run` answered
 * `No calc "mech.pressurization"`).
 */
import { asElementId, DEFAULT_SETTINGS, renderFieldBlock, type PartTypeDefinition, type Space } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { spaceUseCatalog, spaceUsePressureTarget } from "@permitzip/bim-library";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { makeupAirHeatCalc, netCfm, pressurizationCalc, pressurizationOf, signedContributorCfm } from "../src";
import { PRESSURIZATION_FIELDS } from "../src/fields/pressurization";
import { balanceRules } from "../src/lint/balance";
import { KITCHEN_EXHAUST_FAN, MAKEUP_AIR_UNIT, PressurizationBuilding, sampleGrill, withTargets } from "../../bim-kernel/__tests__/m1-fixtures";

const catalog = spaceUseCatalog().catalog;
const fromLibrary = (space: Space) => (space.use && space.use.libraryId === catalog.libraryId ? spaceUsePressureTarget(catalog, space.use.useId) : null);


describe("mech.makeup_air_heat", () => {
  it("7303's hand calc: 2,400 × 1.08 × (92 − 80) = 31,104 Btu/h (31.104 MBH) heating, cited", () => {
    const r = builtinCalcRegistry().run({ calc: "mech.makeup_air_heat", inputs: { cfm: 2400, from_f: 80, to_f: 92 } });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.values.find((v) => v.key === "load_mbh")).toMatchObject({ value: 31.104, unit: "mbh" });
    expect(r.run.values.find((v) => v.key === "direction")?.value).toBe("heating");
    expect(r.run.steps[0]?.detail).toBe("2,400 × 1.08 × (92 − 80) = 31,104 Btu/h");
    expect(r.run.citations.map((c) => c.text)).toEqual([expect.stringContaining("Q = 1.08 × cfm × ΔT")]);
    expect(makeupAirHeatCalc.info.id).toBe("mech.makeup_air_heat");
  });

  it("air brought down to the room is a cooling load; equal temperatures add none and say so", () => {
    const cool = builtinCalcRegistry().run({ calc: "mech.makeup_air_heat", inputs: { cfm: 1000, from_f: 95, to_f: 75 } });
    if (!cool.ok) throw new Error(cool.reason);
    expect(cool.run.values.find((v) => v.key === "load_mbh")?.value).toBe(21.6);
    expect(cool.run.values.find((v) => v.key === "direction")?.value).toBe("cooling");
    const none = builtinCalcRegistry().run({ calc: "mech.makeup_air_heat", inputs: { cfm: 1000, from_f: 72, to_f: 72 } });
    if (!none.ok) throw new Error(none.reason);
    expect(none.run.issues.map((i) => i.message)).toEqual(["The air arrives at the temperature it must be brought to, so it adds no load."]);
  });
});

describe("mech.pressurization", () => {
  it("drops an exhaust fan from the balance while its type is soft-deleted", () => {
    const b = new PressurizationBuilding();
    b.place("fan", "fan-type", KITCHEN_EXHAUST_FAN, "KEF-1", { exhaust_cfm: 200 });
    const elements = b.head.elements;
    const type = b.el("fan-type");
    const deleted = { ...type, deleted: true };
    expect(netCfm(pressurizationOf(elements).building)).toBeCloseTo(-200);
    expect(netCfm(pressurizationOf({ ...elements, "fan-type": deleted }).building)).toBe(0);
    expect(netCfm(pressurizationOf({ ...elements, "fan-type": type }).building)).toBeCloseTo(-200);
  });

  it("does not report a model-wide empty warning for the selected empty zone", () => {
    const b = new PressurizationBuilding();
    b.ok({ type: "create_zone", zoneId: "dining", name: "Dining", purpose: "thermal" });
    const messages = () => {
      const result = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: { scope: "zone", zone_id: "dining" }, model: b.head });
      if (!result.ok) throw new Error(result.reason);
      return result.run.issues.map((i) => i.message);
    };
    const before = messages();
    b.place("fan", "fan-type", KITCHEN_EXHAUST_FAN, "KEF-1", { exhaust_cfm: 3000 });
    expect(messages()).toEqual(before);
    expect(before).toEqual(["This zone has nothing that moves air in or out yet."]);
  });

  it("limits makeup load detail to the contributors shown in the selected zone or level", () => {
    const b = sampleGrill();
    b.ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 });
    const run = (inputs: Record<string, string>) => {
      const r = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs, model: b.head });
      if (!r.ok) throw new Error(r.reason);
      return r.run;
    };
    const dining = run({ scope: "zone", zone_id: "z-dining" });
    expect(dining.steps.map((s) => s.label)).toEqual(["RTU-1", "Zone 1 Dining"]);
    expect(dining.detail).toMatchObject({ building: null, heat: [] });
    expect(run({ scope: "level", level_id: "L2" }).detail).toMatchObject({ contributors: [], heat: [] });
    for (const result of [run({ scope: "zone", zone_id: "z-kitchen" }), run({ scope: "level", level_id: "L1" }), run({ scope: "model" })]) {
      expect(result.detail).toMatchObject({ heat: [{ partId: "mua1", heat: { cfm: 2400 } }] });
      expect(result.steps.map((s) => s.label)).toContain("MUA-1 makeup air load");
    }
  });

  it("7303 balances from the model: building +100 cfm positive, kitchen −220 negative against the library's kitchen target", () =>
    withTargets(fromLibrary, () => {
      const model = sampleGrill().head;
      const r = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: { scope: "model" }, model });
      if (!r.ok) throw new Error(r.reason);
      const value = (key: string) => r.run.values.find((v) => v.key === key)?.value;
      expect(value("building_net_cfm")).toBe(100);
      expect(value("building_exhaust_cfm")).toBe(3000);
      expect(value("building_makeup_cfm")).toBe(2400);
      expect(value("building_outdoor_cfm")).toBe(700);
      expect(value("building_state")).toBe("positive");
      expect(value("zone:z-kitchen:net_cfm")).toBe(-220);
      expect(value("zone:z-kitchen:state")).toBe("negative");
      expect(r.run.steps.map((s) => s.detail)).toEqual(expect.arrayContaining(["Exhaust −3,000 cfm (from exhaust_cfm)", "2,400 × 1.08 × (92 − 80) = 31,104 Btu/h heating, carried by RTU-2"]));
      expect(r.run.issues).toEqual([]);
    }));

  it("the library says why kitchens are negative, and a positive kitchen is flagged in those words", () => {
    expect(spaceUsePressureTarget(catalog, "kitchen_cooking")).toEqual({ target: "negative", why: expect.stringMatching(/^kitchens are kept negative to the dining room .*\(ASHRAE Handbook—HVAC Applications 2019 Ch\. 34, Kitchen Ventilation, not verified\)$/) });
    expect(spaceUsePressureTarget(catalog, "office_space")).toBeNull();
    const b = sampleGrill();
    b.ok({ type: "set_parameters", id: "mua1", scope: "instance", values: { makeup_air_cfm: 3200 } });
    const run = withTargets(fromLibrary, () => builtinCalcRegistry().run({ calc: pressurizationCalc.info.id, inputs: { scope: "zone", zone_id: "z-kitchen" }, model: b.head }));
    if (!run.ok) throw new Error(run.reason);
    const r = run.run;
    expect(r.values.find((v) => v.key === "zone:z-kitchen:net_cfm")?.value).toBe(580);
    expect(r.issues.map((i) => i.message)).toEqual([expect.stringMatching(/^Zone 2 Kitchen is positive \(\+580 cfm\); 102 Kitchen: kitchens are kept negative/)]);
    expect(r.values.some((v) => v.key.startsWith("building_"))).toBe(false);
  });

  it("an exhaust fan with no airflow: no building net, the issue names it", () => {
    const r = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: {}, model: sampleGrill({ kefCfm: null }).head });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.values.find((v) => v.key === "building_net_cfm")?.value).toBeNull();
    expect(r.run.issues.map((i) => i.message)).toContain("KEF-1 has no exhaust airflow (exhaust_cfm). Type it in Properties.");
  });

  it("needs a model", () => {
    const r = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: {} });
    expect(r.ok).toBe(false);
  });
});

/**
 * A heat-recovery unit moves two streams: outdoor air in and exhaust out. Each
 * test here fails when a part counts for one stream only (730 in and 910 out
 * read −910).
 */
describe("a unit with two air streams", () => {
  type Duct = "outside_air" | "exhaust_air" | "supply_air" | "return_air";
  const cfm = (name: string): PartTypeDefinition["instanceParams"][number] => ({ name, label: name, kind: "number", unit: "cfm" });
  const duct = (systemKind: Duct, i: number): PartTypeDefinition["connectors"][number] => ({ id: systemKind, label: systemKind, domain: "duct", systemKind, position: [i * 300, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 250 });
  const unit = (params: readonly string[], ducts: readonly Duct[]): PartTypeDefinition => ({
    ...KITCHEN_EXHAUST_FAN,
    familyName: "Heat-recovery unit",
    typeName: `${params.join(" ")} / ${ducts.join(" ")}`,
    instanceParams: [...params.map(cfm), { name: "serves_zone", label: "Serves zone", kind: "text" }],
    connectors: ducts.map(duct),
  });
  const HRU = unit(["outdoor_air_cfm", "exhaust_cfm"], ["outside_air", "exhaust_air", "supply_air"]);
  const FAN = unit(["exhaust_cfm"], ["exhaust_air"]);
  const INTAKE = unit(["outdoor_air_cfm"], ["return_air", "supply_air"]);
  const one = (definition: PartTypeDefinition, values: Record<string, number | string>) => {
    const b = new PressurizationBuilding();
    b.place("hru", "hru-type", definition, "HRU-1", values);
    return b;
  };
  const streams = (b: PressurizationBuilding) => pressurizationOf(b.head.elements).contributors.map((c) => [c.label, c.role, c.side, c.value === null ? null : Math.round(signedContributorCfm(c) ?? 0)]);
  const net = (b: PressurizationBuilding) => netCfm(pressurizationOf(b.head.elements).building);

  it("730 cfm in and 910 cfm out is −180, the same as two separate units moving that air", () => {
    const both = one(HRU, { outdoor_air_cfm: 730, exhaust_cfm: 910 });
    expect(streams(both)).toEqual([["HRU-1", "outdoor_air", "in", 730], ["HRU-1", "exhaust", "out", -910]]);
    expect(net(both)).toBeCloseTo(-180);

    const two = new PressurizationBuilding();
    two.place("oa", "oa-type", INTAKE, "OA-1", { outdoor_air_cfm: 730 });
    two.place("ef", "ef-type", FAN, "EF-1", { exhaust_cfm: 910 });
    expect(net(two)).toBeCloseTo(-180);
  });

  it.each<readonly [string, readonly Duct[]]>([
    ["no ducts drawn", []],
    ["exhaust ducts only", ["exhaust_air"]],
    ["return, outdoor, supply and exhaust ducts", ["return_air", "outside_air", "supply_air", "exhaust_air"]],
  ])("counts both whatever is drawn: %s", (_, ducts) => {
    expect(net(one(unit(["outdoor_air_cfm", "exhaust_cfm"], ducts), { outdoor_air_cfm: 730, exhaust_cfm: 910 }))).toBeCloseTo(-180);
  });

  it("counts an exhaust airflow stated on the unit's exhaust collars beside its outdoor air", () => {
    const definition: PartTypeDefinition = { ...unit(["outdoor_air_cfm"], []), connectors: [{ ...duct("exhaust_air", 0), flow: 910 }] };
    expect(streams(one(definition, { outdoor_air_cfm: 730 }))).toEqual([["HRU-1", "outdoor_air", "in", 730], ["HRU-1", "exhaust", "out", -910]]);
  });

  it("reads both physical streams even when neither has a parameter on the unit", () => {
    const paired = unit([], ["outside_air", "supply_air", "return_air", "exhaust_air"]);
    const withRatings = (intake?: number): PartTypeDefinition => ({
      ...paired,
      connectors: paired.connectors.map((c) => ({
        ...c, flow: c.systemKind === "outside_air" ? intake : c.systemKind === "exhaust_air" ? 910 : 2000,
      })),
    });
    expect(net(one(withRatings(730), {}))).toBeCloseTo(-180);
    expect(net(one(withRatings(0), {}))).toBeCloseTo(-910);
    expect(net(one(withRatings(), {}))).toBeNull();
    const override = { ...withRatings(730), instanceParams: [cfm("outdoor_cfm"), cfm("exhaust_cfm")] };
    expect(net(one(override, { outdoor_cfm: 0, exhaust_cfm: 150 }))).toBeCloseTo(-150);
  });

  it("reads the rated exhaust collar of a unit with all four ducts, and no other collar", () => {
    const four = (flows: Partial<Record<Duct, number>>, ducts: readonly Duct[] = ["outside_air", "return_air", "supply_air", "exhaust_air"]): PartTypeDefinition => {
      const definition = unit(["outdoor_air_cfm"], ducts);
      return { ...definition, connectors: definition.connectors.map((c) => ({ ...c, ...(flows[c.systemKind as Duct] !== undefined ? { flow: flows[c.systemKind as Duct] } : {}) })) };
    };
    const rated = one(four({ exhaust_air: 910 }), { outdoor_air_cfm: 730 });
    expect(streams(rated)).toEqual([["HRU-1", "outdoor_air", "in", 730], ["HRU-1", "exhaust", "out", -910]]);
    expect(net(rated)).toBeCloseTo(-180);
    // A rated 0 is an answer. A flow on the return or supply collar isn't exhaust, and doesn't say that none leaves at the exhaust collar.
    expect(net(one(four({ exhaust_air: 0 }), { outdoor_air_cfm: 730 }))).toBeCloseTo(730);
    const unrated = one(four({ return_air: 910, supply_air: 730 }), { outdoor_air_cfm: 730 });
    expect(streams(unrated)).toEqual([["HRU-1", "outdoor_air", "in", 730], ["HRU-1", "exhaust", "out", null]]);
    expect(net(unrated)).toBeNull();
    expect(pressurizationOf(unrated.head.elements).building.text).toMatch(/don't say how much air leaves.*exhaust_cfm, 0 if none leaves/);
    // With no exhaust collar there is one stream, and a typed 0 settles it.
    expect(net(one(four({}, ["outside_air", "return_air", "supply_air"]), { outdoor_air_cfm: 730 }))).toBeCloseTo(730);
    expect(net(one(unit(["outdoor_air_cfm", "exhaust_cfm"], ["outside_air", "return_air", "supply_air", "exhaust_air"]), { outdoor_air_cfm: 730, exhaust_cfm: 0 }))).toBeCloseTo(730);
    // The same air in at one exhaust collar and out at the other counts once.
    const both = four({ exhaust_air: 910 }, ["outside_air", "exhaust_air", "supply_air", "exhaust_air"]);
    const collars = (more: (i: number) => Partial<PartTypeDefinition["connectors"][number]>) => one({ ...both, connectors: both.connectors.map((c, i) => ({ ...c, id: `${c.id}-${i}`, ...(c.systemKind === "exhaust_air" ? more(i) : {}) })) }, { outdoor_air_cfm: 730 });
    const inFrom = 1, outTo = 3;
    expect(net(collars((i) => ({ flowDirection: i === inFrom ? "in" : "out" })))).toBeCloseTo(-180);
    // Rated only where the air comes in.
    expect(net(collars((i) => ({ flowDirection: i === inFrom ? "in" : "out", ...(i === outTo ? { flow: undefined } : {}) })))).toBeCloseTo(-180);
    // Two that leave add up: 730 − (500 + 410).
    expect(net(collars((i) => ({ flowDirection: "out", flow: i === inFrom ? 500 : 410 })))).toBeCloseTo(-180);
    // Two that don't say which way they flow could be one stream or two, rated or not, and one that leaves with no rating leaves a gap: no net, and it says what to give.
    for (const open of [collars(() => ({})), collars((i) => (i === outTo ? { flow: undefined } : {})), collars((i) => ({ flowDirection: "out", ...(i === outTo ? { flow: undefined } : {}) }))]) {
      expect(net(open)).toBeNull();
      expect(pressurizationOf(open.head.elements).contributors.find((c) => c.role === "exhaust")?.missing).toMatch(/don't say how much air leaves.*exhaust_cfm/);
    }
    // A box with no outside air collar keeps a zone's share, whatever is rated on it.
    expect(streams(one(four({ exhaust_air: 910 }, ["supply_air", "exhaust_air"]), { outdoor_air_cfm: 730 }))).toEqual([]);
  });

  it("gives no net when another exhaust collar doesn't say which way it flows", () => {
    const rated = (more: Partial<PartTypeDefinition["connectors"][number]>): PartTypeDefinition => ({
      ...unit(["outdoor_air_cfm"], []),
      connectors: [duct("outside_air", 0), { ...duct("exhaust_air", 1), id: "ea-a", flow: 500, flowDirection: "out" }, { ...duct("exhaust_air", 2), id: "ea-b", ...more }],
    });
    expect(net(one(rated({}), { outdoor_air_cfm: 730 }))).toBeNull();
    expect(net(one(rated({ flowDirection: "in" }), { outdoor_air_cfm: 730 }))).toBeCloseTo(230);
  });
  it("controls: one stated stream counts once, and a box with only a zone's share of outdoor air counts for nothing", () => {
    expect(streams(one(FAN, { exhaust_cfm: 910 }))).toEqual([["HRU-1", "exhaust", "out", -910]]);
    expect(streams(one(INTAKE, { outdoor_air_cfm: 730 }))).toEqual([["HRU-1", "outdoor_air", "in", 730]]);
    expect(streams(one(unit(["outdoor_air_cfm"], ["supply_air"]), { outdoor_air_cfm: 730 }))).toEqual([]);
  });

  it("doesn't count a box's share of outdoor air because its exhaust is typed as 0", () => {
    const box = unit(["outdoor_air_cfm", "exhaust_cfm"], ["supply_air"]);
    expect(net(one(box, { outdoor_air_cfm: 730, exhaust_cfm: 0 }))).toBeCloseTo(0);
    // With outdoor ducts of its own, or real exhaust, that air does come from outside.
    expect(net(one(HRU, { outdoor_air_cfm: 730, exhaust_cfm: 0 }))).toBeCloseTo(730);
    expect(net(one(box, { outdoor_air_cfm: 730, exhaust_cfm: 910 }))).toBeCloseTo(-180);
  });

  it("gives no net while either stream is blank, and names the blank one", () => {
    const text = (values: Record<string, number>) => pressurizationOf(one(HRU, values).head.elements).building.text;
    expect(text({ exhaust_cfm: 910 })).toBe("No net yet: HRU-1 has no outdoor airflow (outdoor_air_cfm). Type it in Properties.");
    expect(text({ outdoor_air_cfm: 730 })).toBe("No net yet: HRU-1 has no exhaust airflow (exhaust_cfm). Type it in Properties.");
  });

  it("counts makeup air and exhaust on one unit, and its makeup air load once", () => {
    const definition: PartTypeDefinition = { ...MAKEUP_AIR_UNIT, instanceParams: [...MAKEUP_AIR_UNIT.instanceParams, cfm("exhaust_cfm")] };
    const b = one(definition, { makeup_air_cfm: 730, exhaust_cfm: 910, makeup_air_tempering: "untempered", tempering_from_temp: 40, tempering_to_temp: 70 });
    expect(streams(b)).toEqual([["HRU-1", "makeup_air", "in", 730], ["HRU-1", "exhaust", "out", -910]]);
    expect(pressurizationOf(b.head.elements).heat.map((h) => h.mark)).toEqual(["HRU-1"]);
  });

  it("the zone, calculation, sheet table and equipment field show both streams", () => {
    const b = new PressurizationBuilding();
    b.ok({ type: "create_zone", zoneId: "z", name: "Office", purpose: "thermal" });
    b.place("hru", "hru-type", HRU, "HRU-1", { outdoor_air_cfm: 730, exhaust_cfm: 910, serves_zone: "Office" });
    const zone = pressurizationOf(b.head.elements).zones[0];
    expect(zone && netCfm(zone)).toBeCloseTo(-180);
    const r = builtinCalcRegistry().run({ calc: "mech.pressurization", inputs: {}, model: b.head });
    if (!r.ok) throw new Error(r.reason);
    const value = (key: string) => r.run.values.find((v) => v.key === key)?.value;
    expect([value("building_net_cfm"), value("building_exhaust_cfm"), value("building_outdoor_cfm")]).toEqual([-180, 910, 730]);
    const table = renderFieldBlock({ ...b.head, settings: DEFAULT_SETTINGS }, { template: "", table: { kind: "pressurization", scope: { kind: "zone", zoneId: asElementId("z") } } });
    expect(table.text.split("\n").slice(1, 3)).toEqual(["HRU-1 | Outdoor air | Office | +730", "HRU-1 | Exhaust | Office | −910"]);
    const field = PRESSURIZATION_FIELDS.find((f) => f.path === "pressurization.role");
    expect(field?.read?.(b.el("hru"), { elements: b.head.elements })).toBe("Outdoor air, exhaust");
  });

  it("the model checks name the unit once and every airflow it lacks", () => {
    const findings = (values: Record<string, number>) => {
      const e = new LintEngine(balanceRules);
      e.build(one(HRU, values).head, []);
      return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "default" } });
    };
    expect(findings({ outdoor_air_cfm: 730, exhaust_cfm: 910 })).toMatchObject([
      { rule: "building-pressure-off-target", elementIds: ["hru"], message: "Building is negative by 180 cfm (target positive): HRU-1 +730; HRU-1 −910" },
    ]);
    expect(findings({ exhaust_cfm: 910 })).toMatchObject([{ rule: "pressurization-airflow-missing", elementIds: ["hru"], fix: { hint: "set outdoor_air_cfm on HRU-1" } }]);
    expect(findings({})).toMatchObject([{ rule: "pressurization-airflow-missing", elementIds: ["hru"], fix: { hint: "set outdoor_air_cfm and exhaust_cfm on HRU-1" } }]);
  });
});
