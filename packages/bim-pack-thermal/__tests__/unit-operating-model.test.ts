// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * How a packaged unit runs, worked out once: its modes with their airflows and
 * capacity, the settings that move it between them, where each came from, and
 * what is missing, unusable or in dispute. Then the same answer in the energy
 * export: before this change the export read only the unit, so a setpoint its
 * sequence of operation stated was left out of the run. The unit, its table
 * and its sequence are made up; the sequence is answered by a test pack at the
 * public extension point, the way the Mechanical pack answers it.
 */
import { asElementId, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { contribute, definePack, PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { measure, measureIn, type Quantity } from "@permitzip/bim-units";
import {
  buildCoolingCapacityTables, compileModelToEpJson, SEQUENCE_VENTILATION_POINT, unitAirPath, unitControl, unitOperatingModel,
  type EpJsonObjects, type SequenceControlSetting, type SequenceVentilationReader, type UnitAirPathSpec, type UnitControlId, type UnitOperatingModel,
} from "../src";
import { partTypeWith, syntheticSpec } from "./synthetic-unit-table";

const core = { version: 1, authoredRev: {} };
const outline = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 7000 }, { x: 0, y: 7000 }];
const REHEAT: UnitAirPathSpec = { fan: "blow_through", economizer: true, reheat: "hot_gas", heat: "electric", coolingStages: 2 };

/** One room and one two-stage unit (1,400 and 2,000 cfm) with subcooling and hot gas reheat. A null value leaves that one out. */
function modelWith(values: Record<string, unknown> = {}, spec: UnitAirPathSpec = REHEAT, tables = true, links = true): ModelState {
  const built = buildCoolingCapacityTables(syntheticSpec(true));
  const table = tables ? partTypeWith(built.curves, built.stageAirflowCfm) : partTypeWith({}, []);
  const definition = {
    familyName: "Packaged rooftop unit", typeName: "Made up", category: "mechanical_equipment", geometry: [], symbol: [], tagFields: [],
    connectors: [["sa", "supply_air"], ["ra", "return_air"], ["oa", "outdoor_air"]].map(([id, systemKind]) => ({ id, label: id, domain: "duct", systemKind, shape: "round", diameter: 300, position: [0, 0, 0], direction: "+z" })),
    ...table,
    typeValues: Object.fromEntries(Object.entries({ ...table.typeValues, heating_type: "electric_resistance", heating_capacity_btuh: 51200, supply_airflow_cfm: 2000, outdoor_cfm: 250, eer2: 11, ...values }).filter(([, v]) => v !== null)),
    ...unitAirPath(spec),
    ...(links ? {} : { sectionLinks: [] }),
  };
  const elements = [
    { ...core, id: "L1", kind: "level", name: "L1", elevationMm: 0, buildingStory: true },
    { ...core, id: "A", kind: "space", number: "A", name: "Room", levelId: "L1", bounds: { kind: "outline", outline }, origin: { kind: "drawn" }, ceilingHeightMm: 2700, values: {} },
    { ...core, id: "pt", kind: "part_type", definition },
    { ...core, id: "rtu", kind: "part", typeId: "pt", levelId: "L1", mark: "RTU-1", values: {}, position: { x: 1000, y: 1000 }, rotation: 0 },
  ];
  return { modelId: "unit", revision: 1, connections: [], settings: {}, elements: Object.fromEntries(elements.map((e) => [asElementId(e.id), e as unknown as BimElement])) } as unknown as ModelState;
}

const setting = (id: UnitControlId, value: SequenceControlSetting["value"], problem?: string): SequenceControlSetting => ({ id, value, recordId: asElementId(`pt.${id}`), ...(problem ? { problem } : {}) });
const F = (n: number) => measure("temperature", n, "degF");
const dF = (n: number) => measure("temperature_delta", n, "delta_degF");
const s = (n: number) => measure("time", n, "s");
const BTU_LB = (n: number) => measure("specific_enthalpy", n, "Btu/lb");
const rh = (n: number) => measure("ratio", n, "%");
/** Every setting the unit needs beyond its own data. */
const FULL_SEQUENCE: readonly SequenceControlSetting[] = [
  setting("cooling.differential", dF(1)), setting("cooling.stage_2_differential", dF(2)), setting("cooling.stage_2_delay", s(300)),
  setting("cooling.minimum_on", s(180)), setting("cooling.minimum_off", s(240)), setting("heating.differential", dF(1)),
  setting("space.humidity_setpoint", rh(58)), setting("space.humidity_release", rh(52)), setting("economizer.high_limit", F(66)), setting("economizer.compressor_delay", s(120)),
  setting("unit.unoccupied_heating_setpoint", F(62)), setting("unit.unoccupied_cooling_setpoint", F(84)),
];
/** Runs `fn` with a pack whose sequence reader answers these settings. Null: a reader written before settings were added. */
function withSequence<R>(settings: readonly SequenceControlSetting[] | null, fn: () => R): R {
  const reader: SequenceVentilationReader = { id: "test.sequence", read: () => null, ...(settings ? { controls: () => settings } : {}) };
  const pack = definePack({ id: "test", name: "Test sequence", version: "1.0.0", kernel: "^1.0.0" }, [contribute(SEQUENCE_VENTILATION_POINT, [reader])]);
  return withPackSet(PackSet.create([pack]), fn);
}
const operating = (model: ModelState, sequence: readonly SequenceControlSetting[] | null = [], run?: Parameters<typeof unitOperatingModel>[2]): UnitOperatingModel =>
  withSequence(sequence, () => unitOperatingModel(model.elements, "rtu", run))!;
const cfm = (m: UnitOperatingModel, id: string): [number | null, string | null] => {
  const { supplyAirflow: v } = m.modes.find((x) => x.id === id)!;
  return [v.value && Math.round(measureIn(v.value, "cfm")), v.source];
};
const read = (m: UnitOperatingModel, id: UnitControlId): [string | null, string | null] => [unitControl(m, id)?.text ?? null, unitControl(m, id)?.source ?? null];
const gapIds = (m: UnitOperatingModel) => m.gaps.map((g) => `${g.status} ${g.id}`);

describe("a unit's operating model", () => {
  it("lists each mode with its own airflow and published table, and says which airflow is assumed", () => {
    const m = operating(modelWith());
    expect(m.modes.map((x) => x.id)).toEqual(["fan_only", "cooling_stage_1", "cooling_stage_2", "subcooling_stage_1", "subcooling_stage_2", "hot_gas_reheat_stage_1", "hot_gas_reheat_stage_2", "heating"]);
    expect(cfm(m, "cooling_stage_1")).toEqual([1400, "unit"]);
    expect(cfm(m, "hot_gas_reheat_stage_2")).toEqual([2000, "unit"]);
    // Nobody states these two, so they are marked as assumptions with the reason.
    expect(cfm(m, "fan_only")).toEqual([1400, "assumed"]);
    expect(cfm(m, "heating")).toEqual([2000, "assumed"]);
    expect(m.modes[0]!.supplyAirflow.from).toContain("states no fan-only airflow");
    expect(m.modes.every((x) => Math.round(measureIn(x.outdoorAirflow.value!, "cfm")) === 250)).toBe(true);
    const table = m.modes.find((x) => x.id === "cooling_stage_2")!.capacity!;
    expect(table).toMatchObject({ kind: "table", basis: "gross" });
    // 60,000 Btu/h at 80/67/95 °F and 2,000 cfm, by the made-up table's own formula.
    expect(table.kind === "table" && measureIn(table.atRating!, "Btu/h")).toBeCloseTo(60_000, 3);
    const curves = m.modes.flatMap((x) => (x.capacity?.kind === "table" ? [x.capacity.curves.total] : []));
    expect(new Set(curves).size).toBe(6);
  });

  it("names what nobody states, with the way to set it, and fills in nothing", () => {
    const m = operating(modelWith());
    expect(gapIds(m)).toEqual([
      "missing heating.stages", "missing cooling.differential", "missing cooling.stage_2_differential", "missing cooling.stage_2_delay", "missing cooling.minimum_on", "missing cooling.minimum_off",
      "missing heating.differential", "missing space.humidity_setpoint", "missing space.humidity_release", "missing economizer.high_limit", "missing economizer.compressor_delay",
      "missing unit.unoccupied_heating_setpoint", "missing unit.unoccupied_cooling_setpoint",
    ]);
    expect(m.controls.every((c) => c.value === null && c.source === null && c.text === null)).toBe(true);
    expect(m.gaps.find((g) => g.id === "cooling.minimum_off")!.message).toBe("Compressor minimum off is not set. Give the unit's sequence of operation a control point with the purpose cooling.minimum_off.");
    expect(m.gaps.find((g) => g.id === "space.humidity_setpoint")!.message).toContain("dehumidification_setpoint_rh_pct");
  });

  it("with no table, gives the rating to the top stage and names the lower stage's airflow and capacity as missing", () => {
    const m = operating(modelWith({ cooling_capacity_btuh: 60_000 }, REHEAT, false));
    expect(m.modes.find((x) => x.id === "cooling_stage_2")!.capacity).toMatchObject({ kind: "rating" });
    expect(cfm(m, "cooling_stage_1")).toEqual([null, null]);
    expect(gapIds(m)).toEqual(expect.arrayContaining(["missing cooling_stage_1.supply_airflow", "missing cooling_stage_1.capacity", "missing hot_gas_reheat_stage_2.capacity"]));
  });

  it("reads overnight drying and outdoor lockout from a sequence or the unit, without assuming either", () => {
    const overnight = "space.unoccupied_humidity_setpoint";
    const limit = "dehumidification.outdoor_low_limit";
    const sequence = [...FULL_SEQUENCE, setting(overnight, rh(65)), setting(limit, F(40))];
    const base = operating(modelWith(), FULL_SEQUENCE);
    expect([unitControl(base, overnight), unitControl(base, limit)]).toEqual([undefined, undefined]);
    const m = operating(modelWith(), sequence);
    expect(read(m, overnight)).toEqual(["65% RH", "sequence"]);
    expect(read(m, limit)).toEqual(["40 °F", "sequence"]);
    const own = operating(modelWith({ unoccupied_dehumidification_setpoint_rh_pct: 72, dehumidification_outdoor_low_limit_f: 0 }), sequence);
    expect(read(own, overnight)).toEqual(["72% RH", "unit"]);
    expect(read(own, limit)).toEqual(["0 °F", "unit"]);
    expect(own.conflicts.map((c) => c.id)).toEqual([overnight, limit]);
    expect(gapIds(operating(modelWith({ unoccupied_dehumidification_setpoint_rh_pct: 0 }), sequence))).toContain("unusable " + overnight);
  });

  it("reads the unit first, then its sequence, then the run, and says which", () => {
    const m = operating(modelWith({ dehumidification_setpoint_rh_pct: 58 }), FULL_SEQUENCE, { indoorRelativeHumidity: 0.5 as Quantity<"ratio"> });
    expect(read(m, "space.humidity_setpoint")).toEqual(["58% RH", "unit"]);
    expect(read(m, "economizer.high_limit")).toEqual(["66 °F", "sequence"]);
    expect(read(m, "cooling.stage_2_delay")).toEqual(["300 s", "sequence"]);
    expect(unitControl(m, "cooling.stage_2_delay")!.recordIds).toEqual(["pt.cooling.stage_2_delay"]);
    // The unit and its sequence say the same humidity.
    expect(m.conflicts).toEqual([]);
    expect(gapIds(m)).toEqual(["missing heating.stages"]);
    expect(read(operating(modelWith(), [], { indoorRelativeHumidity: 0.5 as Quantity<"ratio"> }), "space.humidity_setpoint")).toEqual(["50% RH", "run"]);
  });

  it("keeps the unit's value where its sequence says otherwise, and says so once", () => {
    const m = operating(modelWith({ dehumidification_setpoint_rh_pct: 55, economizer_high_limit_f: 70 }), FULL_SEQUENCE);
    expect(read(m, "space.humidity_setpoint")).toEqual(["55% RH", "unit"]);
    expect(m.conflicts.map((c) => [c.id, c.message])).toEqual([
      ["space.humidity_setpoint", "RTU-1 dehumidifies at 58% RH in its sequence and at 55% RH in its EnergyPlus run"],
      ["economizer.high_limit", "RTU-1 closes free cooling above 66 °F in its sequence, and at 70 °F in its EnergyPlus run"],
    ]);
  });

  it("reports a value it can't use, and doesn't use it", () => {
    const m = operating(modelWith(), [
      setting("cooling.minimum_off", null, `is "soon", which can't be read as a duration`), setting("cooling.minimum_on", null), setting("cooling.stage_2_delay", s(-5)),
      setting("space.humidity_setpoint", rh(55)), setting("space.humidity_release", rh(60)),
    ]);
    expect(m.gaps.find((g) => g.id === "cooling.minimum_off")).toMatchObject({ status: "unusable", source: "sequence", message: `Compressor minimum off in the unit's sequence of operation is "soon", which can't be read as a duration.` });
    expect(m.gaps.find((g) => g.id === "cooling.minimum_on")!.message).toContain("lists it with no value");
    expect(m.gaps.find((g) => g.id === "cooling.stage_2_delay")!.status).toBe("unusable");
    // Drying that stops above the humidity that starts it.
    expect(m.gaps.find((g) => g.id === "space.humidity_release")!.message).toContain("(60% RH) must be below dehumidification on (55% RH)");
    for (const id of ["cooling.minimum_off", "cooling.minimum_on", "cooling.stage_2_delay", "space.humidity_release"] as const) expect(read(m, id)).toEqual([null, null]);
    expect(gapIds(operating(modelWith({ dehumidification_setpoint_rh_pct: 140 }), FULL_SEQUENCE))).toContain("unusable space.humidity_setpoint");
  });

  it("a unit without an economizer or reheat isn't asked for their settings", () => {
    const m = operating(modelWith({}, { fan: "blow_through", economizer: false, heat: "electric" }, false));
    expect(m.economizer.present).toBe(false);
    expect(m.controls.map((c) => c.id).filter((id) => /economizer|humidity/.test(id))).toEqual([]);
    const sequence = [setting("economizer.high_limit", F(72))];
    expect(operating(modelWith({}, { fan: "blow_through", economizer: false }, false), sequence).conflicts[0]!.message).toBe("RTU-1 closes free cooling above 72 °F in its sequence, and its data says it has no economizer, so its EnergyPlus run has no free cooling");
    // A limit that can't be used is no disagreement: a reader may pass one on unchecked.
    const unusable = (written: SequenceControlSetting) => operating(modelWith({}, { fan: "blow_through", economizer: false }, false), [written]).conflicts;
    expect(unusable(setting("economizer.high_limit", F(720)))).toEqual([]);
    expect(unusable(setting("economizer.high_limit", F(72), "is out of date"))).toEqual([]);
  });

  it("reads the economizer from its damper when the type lists its sections without linking them", () => {
    const m = operating(modelWith({ economizer_high_limit_f: 70 }, REHEAT, true, false));
    expect(m.economizer.present).toBe(true);
    expect(read(m, "economizer.high_limit")).toEqual(["70 °F", "unit"]);
  });

  const caution = (m: UnitOperatingModel) => (m.cautions ?? []).map((c) => [c.id, c.message]);

  it("says a unit that dries its room with a dry bulb limit alone can bring in damp air, until an enthalpy limit is stated", () => {
    expect(caution(operating(modelWith(), FULL_SEQUENCE))).toEqual([["economizer.high_limit_enthalpy", expect.stringMatching(/^Free cooling closes on outdoor dry bulb alone \(66 °F\).*can be wetter than the room.*economizer\.high_limit_enthalpy.*economizer_high_limit_btu_lb/)]]);
    const both = operating(modelWith(), [...FULL_SEQUENCE, setting("economizer.high_limit_enthalpy", BTU_LB(28))]);
    expect(caution(both)).toEqual([]);
    expect(read(both, "economizer.high_limit_enthalpy")).toEqual(["28 Btu/lb", "sequence"]);
    expect(caution(operating(modelWith({ economizer_high_limit_btu_lb: 28 }), FULL_SEQUENCE))).toEqual([]);
    // Listed with no value: still cautioned, and a gap.
    const blank = operating(modelWith(), [...FULL_SEQUENCE, setting("economizer.high_limit_enthalpy", null)]);
    expect(caution(blank)).toHaveLength(1);
    expect(gapIds(blank)).toContain("missing economizer.high_limit_enthalpy");
    // One limit is enough, wherever it is stated.
    const alone = operating(modelWith(), [setting("economizer.high_limit_enthalpy", BTU_LB(28))]);
    expect(gapIds(alone).filter((g) => g.includes("high_limit"))).toEqual([]);
    expect(caution(alone)).toEqual([]);
    // Nothing to say of a unit that holds no humidity, or has no limit at all: that is a gap.
    expect(caution(operating(modelWith(), [setting("economizer.high_limit", F(66))]))).toEqual([]);
    expect(caution(operating(modelWith({ dehumidification_setpoint_rh_pct: 55 }), []))).toEqual([]);
  });

  it("a sequence reader written before settings were added still works", () => {
    const m = operating(modelWith({ dehumidification_setpoint_rh_pct: 55 }), null);
    expect(read(m, "space.humidity_setpoint")).toEqual(["55% RH", "unit"]);
    expect(m.conflicts).toEqual([]);
  });

  it("answers nothing for an id that isn't a placed unit", () => {
    expect(unitOperatingModel(modelWith().elements, "A")).toBeNull();
    expect(unitOperatingModel(modelWith().elements, "no-such-unit")).toBeNull();
  });
});

describe("an outdoor airflow of its own for heating", () => {
  const outdoor = (m: UnitOperatingModel) => m.modes.map((x) => [x.kind, x.outdoorAirflow.value && Math.round(measureIn(x.outdoorAirflow.value, "cfm")), x.outdoorAirflow.from] as const);
  const compile = (values: Record<string, unknown>) => withSequence([], () => compileModelToEpJson(modelWith(values), { hvacMode: "auto" }));

  it("keeps fan-only and low-stage intake separate from rated, heating and DCV airflow", () => {
    const values = { low_fan_outdoor_cfm: 280, heating_outdoor_cfm: 310, dcv_min_outdoor_low_fan_cfm: 80 };
    const modes = operating(modelWith(values)).modes;
    expect(Object.fromEntries(modes.map((x) => [x.id, x.outdoorAirflow.value && Math.round(measureIn(x.outdoorAirflow.value, "cfm"))]))).toEqual({
      fan_only: 280, cooling_stage_1: 280, cooling_stage_2: 250, subcooling_stage_1: 280, subcooling_stage_2: 250,
      hot_gas_reheat_stage_1: 280, hot_gas_reheat_stage_2: 250, heating: 310,
    });
    expect(modes[0]?.outdoorAirflow.from).toBe("low_fan_outdoor_cfm");
    const ordinary = compile(values);
    expect(JSON.stringify(ordinary.epJson)).toBe(JSON.stringify(compile({}).epJson));
    expect(ordinary.warnings.join(" ")).toMatch(/low_fan_outdoor_cfm/);
    expect(compile({ low_fan_outdoor_cfm: 250 }).warnings.join(" ")).not.toMatch(/low_fan_outdoor_cfm/);
  });

  it("keeps the only cooling stage at its normal intake and honors zero during fan-only operation", () => {
    const single = operating(modelWith({ low_fan_outdoor_cfm: 0 }, { ...REHEAT, coolingStages: 1 }, false));
    expect(outdoor(single).slice(0, 2)).toEqual([["fan_only", 0, "low_fan_outdoor_cfm"], ["cooling", 250, "outdoor_cfm"]]);
  });

  it("takes heating supply from the unit without changing the published compressor speeds or outdoor air", () => {
    const values = { heating_supply_cfm: 1900, heating_outdoor_cfm: 310 };
    const m = operating(modelWith(values));
    expect(cfm(m, "heating")).toEqual([1900, "unit"]);
    expect(m.modes.at(-1)?.supplyAirflow.from).toBe("heating_supply_cfm");
    expect(outdoor(m).at(-1)).toEqual(["heating", 310, "heating_outdoor_cfm"]);
    expect(m.modes.slice(0, -1)).toEqual(operating(modelWith()).modes.slice(0, -1));
    const ordinary = compile(values);
    expect(ordinary.epJson).toEqual(compile({}).epJson);
    expect(ordinary.warnings.join(" ")).toMatch(/heating_supply_cfm/);
    expect(compile({ heating_supply_cfm: 2000 }).warnings.join(" ")).not.toMatch(/heating_supply_cfm/);
  });

  it.each([0, -5, "1800", 2100])("flags an invalid heating supply of %p instead of assuming the full rating", (value) => {
    const m = operating(modelWith({ heating_supply_cfm: value }));
    expect(cfm(m, "heating")).toEqual([null, null]);
    expect(gapIds(m)).toContain("unusable heating.supply_airflow");
  });

  it("does not add a mixed-air path to a recirculating unit when its low-fan intake is zero", () => {
    const recirculating = (low: number | null) => {
      const model = modelWith({ outdoor_cfm: null, low_fan_outdoor_cfm: low }, { ...REHEAT, economizer: false });
      const pt = model.elements.pt;
      if (pt?.kind !== "part_type") throw new Error("Missing rooftop unit type");
      const definition = { ...pt.definition, connectors: pt.definition.connectors.filter((c) => c.id !== "oa"), sections: [], sectionLinks: [] };
      const elements = { ...model.elements, pt: { ...pt, definition } };
      return withSequence([], () => compileModelToEpJson({ ...model, elements }, { hvacMode: "auto" }));
    };
    const result = recirculating(0);
    const closed = result.epJson as EpJsonObjects;
    expect(Object.keys(closed["AirLoopHVAC"] ?? {})).toHaveLength(1);
    expect(Object.keys(closed["Controller:OutdoorAir"] ?? {})).toHaveLength(0);
    expect(JSON.stringify(closed)).toBe(JSON.stringify(recirculating(null).epJson));
    expect(result.warnings.join(" ")).not.toMatch(/low_fan_outdoor_cfm/);
    const intake = recirculating(100);
    expect(Object.values((intake.epJson as EpJsonObjects)["Controller:OutdoorAir"] ?? {})).toEqual([
      expect.objectContaining({ economizer_control_type: "NoEconomizer" }),
    ]);
    expect(intake.warnings.join(" ")).toMatch(/low_fan_outdoor_cfm/);
    expect(compile({ low_fan_outdoor_cfm: 0 }).warnings.join(" ")).toMatch(/low_fan_outdoor_cfm/);
  });

  it("holds in the heating modes only", () => {
    const rows = outdoor(operating(modelWith({ heating_outdoor_cfm: 310 })));
    expect(rows.filter(([kind]) => kind === "heating").every(([, cfm, from]) => cfm === 310 && from === "heating_outdoor_cfm")).toBe(true);
    expect(rows.filter(([kind]) => kind !== "heating").every(([, cfm, from]) => cfm === 250 && from === "outdoor_cfm")).toBe(true);
    // One airflow stated: it holds in every mode.
    expect(outdoor(operating(modelWith())).every(([, cfm]) => cfm === 250)).toBe(true);
  });

  it("EnergyPlus's outdoor air controller has no input for it, so the run is unchanged and says so", () => {
    const [plain, stated] = [compile({}), compile({ heating_outdoor_cfm: 310 })];
    expect(JSON.stringify(stated.epJson)).toBe(JSON.stringify(plain.epJson));
    const said = (r: typeof plain) => r.warnings.filter((w) => /outdoor airflow for heating/.test(w));
    expect(said(plain)).toEqual([]);
    expect(said(stated)).toEqual(["RTU-1: its outdoor airflow for heating (310 cfm, heating_outdoor_cfm) isn't in the simulation. EnergyPlus takes one minimum outdoor airflow for this unit, so 250 cfm is used in heating too. The heating loads and energy are for that airflow."]);
    expect(said(compile({ heating_outdoor_cfm: 250 }))).toEqual([]);
  });
});

describe("the energy export reads the operating model", () => {
  const compile = (values: Record<string, unknown>, sequence: readonly SequenceControlSetting[]) => {
    const out = withSequence(sequence, () => compileModelToEpJson(modelWith(values), { hvacMode: "auto" }));
    const objects = out.epJson as EpJsonObjects;
    const only = (type: string): Record<string, unknown> | undefined => Object.values(objects[type] ?? {})[0];
    return { out, only, equipment: out.hvacTopology!.equipment[0]! };
  };

  it("runs the reheat coil at the humidity the sequence states, when the unit states none", () => {
    const without = compile({}, []);
    expect(without.only("ZoneControl:Humidistat")).toBeUndefined();
    expect(without.out.warnings.join(" ")).toContain("no humidity setpoint is stated");
    const { out, only, equipment } = compile({}, FULL_SEQUENCE);
    expect(only("ZoneControl:Humidistat")).toBeDefined();
    expect(equipment.coolingTable!.dehumidification).toMatchObject({ simulated: true, setpointRhPct: 58, setpointFrom: "its sequence of operation (space.humidity_setpoint)" });
    expect(out.warnings.join(" ")).not.toContain("no humidity setpoint is stated");
  });

  it("closes the economizer at the limit the sequence states, when the unit states none", () => {
    const { out, only } = compile({}, FULL_SEQUENCE);
    // 66 °F.
    expect(only("Controller:OutdoorAir")!.economizer_maximum_limit_dry_bulb_temperature).toBeCloseTo(18.889, 3);
    expect(out.warnings.join(" ")).not.toContain("no economizer high limit is stated");
    expect(compile({}, []).only("Controller:OutdoorAir")!.economizer_maximum_limit_dry_bulb_temperature).toBeUndefined();
  });

  it("closes the economizer at the enthalpy the sequence states too, and warns while there is none", () => {
    const damp = /^RTU-1: Free cooling closes on outdoor dry bulb alone/;
    expect(compile({}, FULL_SEQUENCE).out.warnings.filter((w) => damp.test(w))).toHaveLength(1);
    const { out, only } = compile({}, [...FULL_SEQUENCE, setting("economizer.high_limit_enthalpy", BTU_LB(28))]);
    // 28 Btu/lb counts from 0 °F. EnergyPlus counts from 0 °C: (28 - 7.687) x 2.326 = 47.25 kJ/kg.
    expect(only("Controller:OutdoorAir")).toMatchObject({ economizer_maximum_limit_dry_bulb_temperature: expect.closeTo(18.889, 3), economizer_maximum_limit_enthalpy: expect.closeTo(47_264, -2) });
    expect(out.warnings.filter((w) => damp.test(w))).toEqual([]);
  });

  it("runs the unit's own values where the two disagree, and warns", () => {
    const { out, only, equipment } = compile({ dehumidification_setpoint_rh_pct: 55, economizer_high_limit_f: 70 }, FULL_SEQUENCE);
    expect(equipment.coolingTable!.dehumidification!.setpointRhPct).toBe(55);
    expect(only("Controller:OutdoorAir")!.economizer_maximum_limit_dry_bulb_temperature).toBeCloseTo(21.111, 3);
    expect(out.warnings).toEqual(expect.arrayContaining([
      "RTU-1 dehumidifies at 58% RH in its sequence and at 55% RH in its EnergyPlus run. Make them agree.",
      "RTU-1 closes free cooling above 66 °F in its sequence, and at 70 °F in its EnergyPlus run. Make them agree.",
    ]));
  });
});
