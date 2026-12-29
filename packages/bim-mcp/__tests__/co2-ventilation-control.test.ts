/**
 * @jest-environment node
 *
 * CO2 and outdoor airflow control without EnergyPlus: what each unit's control
 * is read from, what the export writes, what it refuses, and what a saved run
 * reads back as. energyplus-ventilation.test.ts runs the real program.
 */
import { resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, SHOWCASE_CO2_RUN } from "@permitzip/bim-first-party/seed";
import { asElementId, builtinPartType, elementsOfKind, evaluateFigure, occupancyOf, type BimElement, type ModelState, type PartTypeElement, type Space } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  AnalyticalDesignDaySolver, compileModelToEpJson, savedVentilation, UNIT_VENTILATION_CHART_ID, readVentilationResult, validateEpJsonDocument, VENTILATION_NEED_NOTE, VentilationControlRefusal, ventilationCommands,
  type UnitVentilationControlInput, type VentilationRunOptions,
} from "@permitzip/bim-pack-thermal";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY, OCCUPANT_DIVERSITY_KEY, OCCUPANT_DIVERSITY_REASON_KEY } from "@permitzip/bim-pack-mechanical";
import { KIT_EXAMPLE_SOURCES, parts, RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { runExample } from "../src/examples";
import { createEnergyPlusAnalysisHandler } from "../src/scripts/analysis-runner";
import { withBothEz, withSecondUnit } from "./co2-control-models";

const REPO_ROOT = resolve(__dirname, "../../..");
type Doc = Record<string, Record<string, Record<string, unknown>>>;
const UNIT = "RTU-G1";
const CFM = 0.000471947;

describe("CO2 and outdoor airflow control", () => {
  let model: ModelState;
  beforeAll(async () => {
    installFirstPartyAddOns();
    const runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: RUNNER_CONTRACT });
    try {
      model = (await runExample(KIT_EXAMPLE_SOURCES["co2-outdoor-air-control"] ?? "", { repoRoot: REPO_ROOT, modelId: "co2-control", runner })).model;
    } finally {
      runner.dispose();
    }
  }, 120_000);

  const compile = (ventilation?: Partial<VentilationRunOptions>, from = model) => compileModelToEpJson(from, { hvacMode: "auto", ...(ventilation ? { ventilation: { outdoorCo2Ppm: 420, ...ventilation } } : {}) });
  const refusal = (ventilation: Partial<VentilationRunOptions>, from = model): string => {
    try {
      compile(ventilation, from);
    } catch (error) {
      if (error instanceof VentilationControlRefusal) return error.message;
      throw error;
    }
    throw new Error("the run was not refused");
  };
  const trial = (control: UnitVentilationControlInput): string => refusal({ units: { [UNIT]: control } });
  /** The model with its unit type changed. */
  const retyped = (change: (t: PartTypeElement) => PartTypeElement["definition"]): ModelState => {
    const type = Object.values(model.elements).find((e): e is PartTypeElement => e.kind === "part_type" && String(e.id).includes("rtu-co2-control"));
    if (!type) throw new Error("the example has no unit type");
    return { ...model, elements: { ...model.elements, [type.id]: { ...type, definition: change(type) } } };
  };
  const without = (...names: readonly string[]) => (t: PartTypeElement): PartTypeElement["definition"] => ({ ...t.definition, typeValues: Object.fromEntries(Object.entries(t.definition.typeValues ?? {}).filter(([k]) => !names.includes(k))), typeParams: (t.definition.typeParams ?? []).filter((p) => !names.includes(p.name)) });

  it("leaves an export that didn't ask for it as it was", () => {
    const doc = compile().epJson as Doc;
    expect(Object.keys(doc).filter((k) => /Contaminant|EnergyManagementSystem|MechanicalVentilation/.test(k))).toEqual([]);
    expect(Object.values(doc.People ?? {}).some((p) => "carbon_dioxide_generation_rate" in p)).toBe(false);
    // A fixed unit's controller is the same object with CO2 in the run.
    const fixed = compile({ units: { [UNIT]: { control: "fixed" } } });
    expect((fixed.epJson as Doc)["Controller:OutdoorAir"]).toEqual(doc["Controller:OutdoorAir"]);
    expect(fixed.ventilation?.units).toMatchObject([{ control: "fixed", response: "fixed", minimumM3PerS: null }]);
  });

  it("writes the unit's own return air reset, and people's CO2", () => {
    const { epJson, ventilation, jsonText } = compile();
    expect(ventilation).toBeUndefined();
    expect(jsonText).toBe(compile().jsonText);
    const run = compile({ co2LimitPpm: 1000 });
    const doc = run.epJson as Doc;
    expect(validateEpJsonDocument(run.epJson).errors).toEqual([]);
    expect(run.ventilation?.units).toMatchObject([{ equipmentMark: UNIT, control: "return_co2", response: "linear_reset", from: "RTU-G1's data", lowPpm: 100, highPpm: 600, notes: [] }]);
    const [unit] = run.ventilation!.units;
    expect(unit!.minimumM3PerS! / CFM).toBeCloseTo(380, 0);
    expect(unit!.maximumM3PerS! / CFM).toBeCloseTo(700, 0);
    // What the floor needs with nobody in: 0.18 cfm/ft² × 1,712 ft² of gym + 0.06 × 600 ft² of office = 308 + 36 cfm.
    expect(Math.round((unit!.areaFloorM3PerS ?? 0) / CFM)).toBe(344);
    expect(unit!.rooms.map((r) => Math.round(r.perPersonM3PerS / CFM))).toEqual([20, 5]);
    expect(Object.values(doc.People ?? {}).every((p) => p.carbon_dioxide_generation_rate === 3.82e-8)).toBe(true);
    const [control] = Object.entries(doc["EnergyManagementSystem:Program"] ?? {}).filter(([n]) => n.endsWith("_Control"));
    expect(JSON.stringify(control)).toMatch(/- 420 - 100\) \/ 500/);
    expect((epJson as Doc)["EnergyManagementSystem:Program"]).toBeUndefined();
  });

  it("raises a least airflow the floor area needs more than, and says so", () => {
    const run = compile({ units: { [UNIT]: { control: "return_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumM3PerS: 0.01, maximumM3PerS: 0.3 } } });
    const [unit] = run.ventilation!.units;
    expect(unit!.minimumM3PerS).toBeCloseTo(unit!.areaFloorM3PerS ?? 0, 9);
    expect(unit!.notes.join(" ")).toMatch(/under what the rooms' floor area needs/);
  });

  it("takes a room whose use has a floor area rate and no rate for each person", () => {
    // The office becomes a corridor: 0.06 cfm/ft² of its 600 ft², and nothing for people.
    const corridor: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).map(([id, e]) => [id, e.kind === "space" && e.use?.useId === "office_space" ? { ...e, use: { ...e.use, useId: "corridor", name: "Corridors" } } : e])) };
    const [unit] = compile({}, corridor).ventilation!.units;
    expect(unit!.rooms.map((r) => [Math.round(r.perPersonM3PerS / CFM), Math.round(r.areaM3PerS / CFM)])).toEqual([[20, 308], [0, 36]]);
    expect(Math.round((unit!.areaFloorM3PerS ?? 0) / CFM)).toBe(344);
    // EnergyPlus's own occupancy control takes the zero too.
    const scheduled = compile({ units: { [UNIT]: { control: "occupancy_schedule" } } }, corridor);
    expect(validateEpJsonDocument(scheduled.epJson).errors).toEqual([]);
    expect(Object.values((scheduled.epJson as Doc)["DesignSpecification:OutdoorAir"] ?? {}).map((d) => d.outdoor_air_flow_per_person)).toContain(0);
  });

  it("refuses a two-step control that cannot release or supply its heating minimum", () => {
    const base = { control: "return_co2", setpointPpm: 900, releasePpm: 750, minimumM3PerS: 0.18, maximumM3PerS: 0.3 } as const;
    expect(trial({ ...base, setpointPpm: 400, releasePpm: 350 })).toMatch(/must be above the outdoor level/);
    expect(trial({ ...base, releasePpm: 410 })).toMatch(/release .*below the outdoor level/);
    expect(trial({ ...base, heatingMinimumM3PerS: 0.4 })).toMatch(/heating minimum .*exceeds/);
    expect(compile({ units: { [UNIT]: base } }).ventilation?.units[0]?.response).toBe("two_position");
  });

  it("refuses a control with something missing, in words", () => {
    const flows = { minimumM3PerS: 0.18, maximumM3PerS: 0.3 };
    expect(trial({ control: "return_co2", ...flows })).toMatch(/has no CO2 settings/);
    expect(trial({ control: "return_co2", lowDifferencePpm: 100, ...flows })).toMatch(/needs both its low and its high point/);
    expect(trial({ control: "return_co2", lowDifferencePpm: 600, highDifferencePpm: 100, ...flows })).toMatch(/must be above its low point/);
    expect(trial({ control: "return_co2", setpointPpm: 900, ...flows })).toMatch(/needs the level that releases it/);
    expect(trial({ control: "return_co2", setpointPpm: 900, releasePpm: 750, maximumM3PerS: 0.3 })).toMatch(/give the least outdoor airflow/);
    expect(trial({ control: "room_co2", setpointPpm: 900, releasePpm: 750, ...flows })).toMatch(/none is placed in the rooms it serves/);
    expect(trial({ control: "return_co2", setpointPpm: 900, releasePpm: 750, minimumM3PerS: 0.18, maximumM3PerS: 5 })).toMatch(/over its supply airflow/);
    expect(trial({ control: "iaq_co2" })).toMatch(/needs a CO2 setpoint/);
    expect(trial({ control: "iaq_co2", setpointPpm: 400 })).toMatch(/must be above the outdoor level/);
    expect(trial({ control: "iaq_contaminant", contaminantSetpointPpm: 0.1 })).toMatch(/this run has none/);
    expect(refusal({ units: { "RTU-X": { control: "fixed" } } })).toMatch(/isn't a unit in this simulation/);
    expect(refusal({ outdoorCo2Ppm: Number.NaN })).toMatch(/outdoorCo2Ppm/);
    expect(refusal({ units: { [UNIT]: "return_co2" as never } })).toMatch(/a control for each unit's mark or id/);
    expect(refusal({ contaminant: { outdoorPpm: 0 } as never })).toMatch(/its name, outdoorPpm and rooms/);
    expect(refusal({ contaminant: { name: "Test", outdoorPpm: 0, rooms: [{ spaceId: "no-such-room", generationM3PerS: 1e-8 }] } })).toMatch(/isn't a room in this simulation/);
  });

  it("refuses a CO2 control on a unit that states no outdoor air, whose rooms need none by floor area", () => {
    // Exhausted rooms, with no outdoor air rate of their own.
    const dry = (minimum: number, maximum: number): ModelState => {
      const typed = retyped((t) => ({ ...t.definition, typeValues: { ...t.definition.typeValues, dcv_min_outdoor_cfm: minimum, dcv_max_outdoor_cfm: maximum } }));
      return { ...typed, elements: Object.fromEntries(Object.entries(typed.elements).map(([id, e]) => [id, e.kind === "space" && e.use ? { ...e, use: { ...e.use, useId: "toilet_public", name: "Toilet rooms (public)" } } : e])) };
    };
    const [unit] = compile({}, dry(0, 100)).ventilation!.units;
    expect(unit).toMatchObject({ areaFloorM3PerS: 0, minimumM3PerS: 0 });
    // Both zero: the minimum's share of the maximum would reach the schedule and the EMS program as NaN.
    expect(refusal({}, dry(0, 0))).toMatch(/RTU-G1's most outdoor airflow under return_co2 is 0 cfm, so there is nothing to control/);
  });

  it("refuses a unit whose type says it follows CO2 without a sensor or without saying how", () => {
    expect(refusal({}, retyped((t) => ({ ...t.definition, sections: (t.definition.sections ?? []).filter((s) => s.id !== "co2") })))).toMatch(/return air CO2 sensor, but it has none/);
    expect(refusal({}, retyped(without("co2_reset_low_difference_ppm", "co2_reset_high_difference_ppm")))).toMatch(/has no CO2 settings/);
    // A sensor alone moves nothing: the unit runs fixed, and the result says why.
    const run = compile({}, retyped(without("ventilation_control")));
    expect(run.ventilation?.units).toMatchObject([{ control: "fixed", from: "it has a CO2 sensor, but no CO2 settings" }]);
  });

  it("refuses on the analysis host before any run, and the quick estimate says it has no CO2", async () => {
    const handler = createEnergyPlusAnalysisHandler({ workerUrl: "https://thermal-worker.example.test", fetchImpl: () => Promise.reject(new Error("the worker was called")) });
    const result = await handler.execute({ extra: undefined, projectId: "p", model, dryRun: false, request: { engine: "energyplus_native", options: { hvacMode: "auto", ventilation: { outdoorCo2Ppm: 420, units: { [UNIT]: { control: "room_co2" } } } }, writeback: true } });
    expect(result).toMatchObject({ status: "failed", error: expect.stringMatching(/none is placed in the rooms it serves/) });
    const quick = await new AnalyticalDesignDaySolver().solve({ model, compileOptions: { ventilation: { outdoorCo2Ppm: 420 } } });
    expect(quick.warnings.join(" ")).toMatch(/quick estimate does not simulate CO2/);
    expect(quick.ventilation).toBeUndefined();
  });

  /** The example with one of the unit's rooms changed, and what the run has for that room. */
  const withRoom = (change: Partial<Space>) => {
    const { spaceId } = compile({}).ventilation!.units[0]!.rooms[0]!;
    const from: ModelState = { ...model, elements: { ...model.elements, [spaceId]: { ...(model.elements[spaceId] as Space), ...change } } };
    const run = () => {
      const { epJson, ventilation } = compile({}, from);
      const room = ventilation!.units[0]!.rooms.find((r) => r.spaceId === spaceId)!;
      return { room, people: (epJson as Doc).People?.[`People_${room.zoneName}`]?.number_of_people };
    };
    return { spaceId, from, run };
  };

  /** An output file of four one-hour steps for what a run was asked to report. A null value leaves the series out. */
  const esoOf = (run: ReturnType<typeof compile>, value: (key: string, variable: string, step: number) => string | null): string => {
    const asked = Object.values((run.epJson as Doc)["Output:Variable"] ?? {}).map((o) => [String(o.key_value), String(o.variable_name)] as const);
    const series = asked.filter(([key, name]) => value(key, name, 0) !== null);
    return [
      ...series.map(([key, name], n) => `${n + 7},1,${key},${name} [] !TimeStep`), "End of Data Dictionary", "1,SUMMER-0.4-DB,40.00,-75.00,-5.00,10.00",
      ...[1, 2, 3, 4].flatMap((h) => [`2,1,7,21,0,${h},0.00,60.00,SummerDesignDay`, ...series.map(([key, name], n) => `${n + 7},${value(key, name, h) ?? ""}`)]),
      "End of Data", "",
    ].join("\n");
  };
  /** A run with 10 people in each room and one steady outdoor airflow, cfm. `call`: what the thermostats ask for, W, above zero for heat. */
  const steady = (from: ModelState, outdoorCfm: number, call: number | null = -1000) => {
    const run = compile({}, from);
    const result = readVentilationResult(run.ventilation, esoOf(run, (_key, name) => (/Occupant/.test(name) ? "10" : /CO2/.test(name) ? "700" : /Limiting/.test(name) ? "1" : /Predicted/.test(name) ? (call === null ? null : String(call)) : String(outdoorCfm * CFM))));
    if (!result) throw new Error("no result");
    const unit = (mark: string) => {
      const found = result.units.find((u) => u.equipmentMark === mark);
      if (!found) throw new Error(`no result for ${mark}`);
      return found;
    };
    return { run, result, unit };
  };
  const needCfm = (unit: { readonly required: { readonly mostM3PerS: number } | null }): number => Math.round((unit.required?.mostM3PerS ?? Number.NaN) / CFM);

  it("holds a room to the Ez of the air it is supplied then, not to the worse of the two", () => {
    // 10 people in each room: gym 20 × 10 + 308, office 5 × 10 + 36, together 594 cfm at Ez 1.0. At Ez 0.8 that is 594.2 / 0.8 = 743 cfm.
    expect(needCfm(steady(model, 650).unit(UNIT))).toBe(594);
    const both = withBothEz(model, 1, 0.8);
    // Cool air, or no call at all: 650 cfm is enough. It was reported short for all four hours, against 743.
    for (const call of [-1000, 0]) {
      const cooling = steady(both, 650, call).unit(UNIT);
      expect(needCfm(cooling)).toBe(594);
      expect(cooling.required).toMatchObject({ hoursShort: 0, worst: null });
    }
    const heating = steady(both, 650, 1000).unit(UNIT);
    expect(needCfm(heating)).toBe(743);
    expect(heating.required?.hoursShort).toBe(4);
    // The other way round the cooling case is the larger one, and it is not used for warm air.
    expect([-1000, 1000].map((call) => needCfm(steady(withBothEz(model, 0.8, 1), 650, call).unit(UNIT)))).toEqual([743, 594]);
    // A thermostat that isn't reported leaves the need unknown.
    const unknown = steady(both, 650, null).unit(UNIT);
    expect(unknown).toMatchObject({ required: null, reason: expect.stringMatching(/Predicted Sensible Load/) });
    expect(steady(both, 650).result.notes.join(" ")).toMatch(/one Ez for cool supply air and another for warm/);
  });

  it("checks the least airflow against the floor area at the Ez of the air supplied then", () => {
    const run = compile({}, withBothEz(model, 1, 0.8));
    const [unit] = run.ventilation!.units;
    // 344 cfm with cool air, 344 / 0.8 = 430 with warm. The stated least, 380 cfm, stands with cool air.
    expect([unit!.areaFloorM3PerS, unit!.areaFloorWarmM3PerS, unit!.minimumM3PerS].map((v) => Math.round((v ?? 0) / CFM))).toEqual([344, 430, 380]);
    const lines = JSON.stringify((run.epJson as Doc)["EnergyManagementSystem:Program"]);
    expect(lines).toMatch(/IF OA1_Call1 > 0/);
    expect(lines).toMatch(/SET OA1_Least = @Max OA1_Least OA1_Floor/);
    expect(validateEpJsonDocument(run.epJson).errors).toEqual([]);
    // Nothing is added for rooms with one Ez.
    expect(JSON.stringify(compile({}).epJson)).not.toMatch(/OA1_Call1|Predicted Sensible Load/);
    expect(refusal({ units: { [UNIT]: { control: "return_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumM3PerS: 0.17, maximumM3PerS: 0.19 } } }, withBothEz(model, 1, 0.8))).toMatch(/most outdoor airflow \(403 cfm\) is under what the rooms' floor area needs with warm supply air \(430 cfm\)/);
  });

  describe("rooms with opposite Ez on one air loop", () => {
    // By floor area the gym needs 308.16 cfm and the office 36, before Ez. Cool/warm Ez: gym 1 / 0.8, office 0.8 / 1.
    // All cool: 308.16 + 45 = 353.16. All warm: 385.20 + 36 = 421.20. Gym warm and office cool: 385.20 + 45 = 430.20.
    const opposite = (from: ModelState): ModelState => {
      const [gym, office] = [withBothEz(from, 1, 0.8), withBothEz(from, 0.8, 1)];
      return { ...from, elements: Object.fromEntries(Object.entries(from.elements).map(([id, e]) => [id, e.kind === "space" ? ((e.number === "G101" ? gym : office).elements[id] ?? e) : e])) };
    };
    // A VAV unit's rooms each have a terminal and a thermostat of their own.
    const separate = (): ModelState => opposite(retyped((t) => ({ ...t.definition, typeName: "VAV air handler (synthetic)" })));
    const reset = (cfm: number, extra: Partial<UnitVentilationControlInput> = {}): Partial<VentilationRunOptions> => ({ units: { [UNIT]: { control: "return_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumM3PerS: 0.17, maximumM3PerS: cfm * CFM, ...extra } } });
    const unitOf = (ventilation: Partial<VentilationRunOptions>, from: ModelState) => {
      const run = compile(ventilation, from);
      expect(validateEpJsonDocument(run.epJson).errors).toEqual([]);
      const [unit] = run.ventilation!.units;
      return { unit: unit!, doc: run.epJson as Doc };
    };

    it("takes 425 cfm when one thermostat decides for both, and refuses it when each has its own", () => {
      const shared = unitOf(reset(425), opposite(model)).unit;
      expect(new Set(shared.rooms.map((r) => r.thermostatZoneName)).size).toBe(1);
      expect([shared.areaFloorM3PerS, shared.areaFloorWarmM3PerS].map((v) => Math.round((v ?? 0) / CFM))).toEqual([353, 421]);
      const own = unitOf(reset(431), separate()).unit;
      expect(new Set(own.rooms.map((r) => r.thermostatZoneName)).size).toBe(2);
      expect([own.areaFloorM3PerS, own.areaFloorWarmM3PerS]).toEqual([shared.areaFloorM3PerS, shared.areaFloorWarmM3PerS]);
      expect(refusal(reset(425), separate())).toMatch(/most outdoor airflow \(425 cfm\) is under what the rooms' floor area can need when some thermostats call for heat and others don't \(430 cfm\)/);
      expect(refusal({ units: { [UNIT]: { control: "occupancy_schedule", maximumM3PerS: 425 * CFM } } }, separate())).toMatch(/can need .*\(430 cfm\)/);
      expect(refusal(reset(420), opposite(model))).toMatch(/needs with warm supply air \(421 cfm\)/);
    });

    it("gives the indoor air quality procedure one least airflow that covers every mix of calls", () => {
      const iaq: Partial<VentilationRunOptions> = { units: { [UNIT]: { control: "iaq_co2", setpointPpm: 1000 } } };
      expect((unitOf(iaq, opposite(model)).unit.minimumM3PerS ?? 0) / CFM).toBeCloseTo(421.2, 0);
      expect((unitOf(iaq, separate()).unit.minimumM3PerS ?? 0) / CFM).toBeCloseTo(430.2, 0);
    });

    it("doesn't take a unit that heats for warm air in every room, and starts each occupancy rate in its thermostat's larger case", () => {
      const heating = { heatingMinimumM3PerS: 0.17 };
      expect(unitOf(reset(431, heating), opposite(model)).unit.notes.join(" ")).toMatch(/The heating minimum \(360 cfm\) is under .* 421 cfm/);
      expect(unitOf(reset(431, heating), separate()).unit.notes.join(" ")).not.toMatch(/The heating minimum/);
      // Rate × schedule, by floor area: one thermostat starts all warm, 385 + 36. Two start at each one's larger case, 385 + 45.
      const start = (from: ModelState): number => {
        const { doc } = unitOf({ units: { [UNIT]: { control: "occupancy_schedule" } } }, from);
        return Object.entries(doc["DesignSpecification:OutdoorAir"] ?? {}).filter(([n]) => n.startsWith("Ventilation_DSOA")).reduce((a, [, d]) => a + Number(d.outdoor_air_flow_per_zone) * Number(doc["Schedule:Constant"]?.[String(d.outdoor_air_schedule_name)]?.hourly_value ?? 1), 0) / CFM;
      };
      expect(start(opposite(model))).toBeCloseTo(421.2, 0);
      expect(start(separate())).toBeCloseTo(430.2, 0);
    });
  });

  it("refuses conflicting IAQ setpoints for one room and accepts matching ones", () => {
    const shared = withSecondUnit(model, 550);
    const co2 = { control: "iaq_co2", setpointPpm: 900 } as const;
    const both = compile({ units: { [UNIT]: co2, "RTU-G2": co2 } }, shared);
    expect(Object.keys((both.epJson as Doc)["ZoneControl:ContaminantController"] ?? {})).toHaveLength(2);
    const conflict = refusal({ units: { [UNIT]: co2, "RTU-G2": { ...co2, setpointPpm: 800 } } }, shared);
    expect(conflict).toContain("G101 Gym");
    expect(conflict).toContain("RTU-G1");
    expect(conflict).toContain("900 ppm");
    expect(conflict).toContain("RTU-G2");
    expect(conflict).toContain("800 ppm");
  });

  it("keeps both kinds of IAQ control in a shared room whichever unit is first", () => {
    const shared = withSecondUnit(model, 550);
    const gym = elementsOfKind(shared.elements, "space").find((s) => s.number === "G101");
    if (!gym) throw new Error("the shared gym isn't there");
    const contaminant = { name: "Tracer", outdoorPpm: 0, rooms: [{ spaceId: gym.id, generationM3PerS: 1e-8 }] };
    const co2 = { control: "iaq_co2", setpointPpm: 900 } as const;
    const other = { control: "iaq_contaminant", contaminantSetpointPpm: 0.15 } as const;
    for (const units of [{ [UNIT]: co2, "RTU-G2": other }, { [UNIT]: other, "RTU-G2": co2 }]) {
      const run = compile({ contaminant, units }, shared);
      expect(validateEpJsonDocument(run.epJson).errors).toEqual([]);
      const doc = run.epJson as Doc;
      const controller = Object.values(doc["ZoneControl:ContaminantController"] ?? {}).find((c) => String(c.zone_name).includes("G101"));
      expect(controller).toMatchObject({ carbon_dioxide_control_availability_schedule_name: "AlwaysOn", generic_contaminant_control_availability_schedule_name: "AlwaysOn" });
      const value = (key: string) => doc["Schedule:Constant"]?.[String(controller?.[key])]?.hourly_value;
      expect(value("carbon_dioxide_setpoint_schedule_name")).toBe(900);
      expect(value("generic_contaminant_setpoint_schedule_name")).toBe(0.15);
      // Only G1 serves the office. The unused controller there must be disabled.
      const office = Object.values(doc["ZoneControl:ContaminantController"] ?? {}).find((c) => String(c.zone_name).includes("G102"));
      const unused = units[UNIT]?.control === "iaq_co2" ? "generic_contaminant" : "carbon_dioxide";
      expect(doc["Schedule:Constant"]?.[String(office?.[`${unused}_control_availability_schedule_name`])]?.hourly_value).toBe(0);
      expect(doc["Schedule:Constant"]?.[String(office?.[`${unused}_setpoint_schedule_name`])]).toBeDefined();
    }
    expect(refusal({ contaminant, units: { [UNIT]: other, "RTU-G2": { ...other, contaminantSetpointPpm: 0.2 } } }, shared)).toMatch(/G101 Gym.*Tracer/);
  });

  it("counts a room two units supply once, by the supply air each brings", () => {
    // RTU-G1's gym diffusers are 3 × 550 = 1,650 cfm. RTU-G2 brings 550 more: 75% and 25% of the gym's 20 × 10 + 308 = 508 cfm.
    const shared = steady(withSecondUnit(model, 550), 480);
    const [first, second] = [shared.unit(UNIT), shared.unit("RTU-G2")];
    // 0.75 × 508 + the office's 86 = 467, and 0.25 × 508 = 127: together the same 594 cfm. Each unit was held to the whole 508.
    expect([needCfm(first), needCfm(second)]).toEqual([467, 127]);
    expect(first.required?.hoursShort).toBe(0);
    const compiled = shared.run.ventilation!.units.map((u) => [u.equipmentMark, Math.round((u.areaFloorM3PerS ?? 0) / CFM)] as const);
    // The least airflow by floor area is split too: 0.75 × 308 + 36 = 267 and 0.25 × 308 = 77.
    expect(Object.fromEntries(compiled)).toEqual({ [UNIT]: 267, "RTU-G2": 77 });
    expect(shared.result.notes.join(" ")).toMatch(/RTU-G1: G101 Gym is shared with RTU-G2\. This unit supplies 1,650 cfm of its 2,200 cfm, so 75% of the room's outdoor air is counted for it/);
    // Both units' occupancy controls take their own part.
    const scheduled = compile({ units: { [UNIT]: { control: "occupancy_schedule" }, "RTU-G2": { control: "occupancy_schedule" } } }, withSecondUnit(model, 550));
    expect(validateEpJsonDocument(scheduled.epJson).errors).toEqual([]);
    const gymRates = Object.entries((scheduled.epJson as Doc)["DesignSpecification:OutdoorAir"] ?? {}).filter(([name]) => name.startsWith("Ventilation_DSOA") && name.includes("G101")).map(([, d]) => Math.round(Number(d.outdoor_air_flow_per_zone) / CFM));
    expect(gymRates.sort((a, b) => a - b)).toEqual([77, 231]);
  });

  it("a ceiling return linked from a unit's supply port leaves the shares and the energy model as they were", () => {
    const shared = withSecondUnit(model, 550);
    const type = builtinPartType("builtin:return-grille-24@1");
    const units = elementsOfKind(shared.elements, "part").filter((p) => p.mark === UNIT || p.mark === "RTU-G2");
    const gymDiffuser = elementsOfKind(shared.elements, "part").find((p) => p.mark === "SG-1");
    if (!type || !gymDiffuser || units.length !== 2) throw new Error("the shared gym isn't there");
    const typeId = asElementId("t-return-type");
    const base = { version: 1, authoredRev: {} } as const;
    const returns = units.flatMap((unit): BimElement[] => {
      const id = asElementId(`t-rg-${unit.mark}`);
      return [
        { ...base, id, kind: "part", typeId, levelId: gymDiffuser.levelId, position: { x: gymDiffuser.position.x, y: gymDiffuser.position.y + 1500 }, offsetMm: gymDiffuser.offsetMm, rotationDeg: 0, mark: `RG ${unit.mark}`, values: {} },
        { ...base, id: asElementId(`t-ret-${unit.mark}`), kind: "service_link", trade: "mechanical", role: "branch", source: { elementId: unit.id, port: "sa", positions: [] }, members: [{ elementId: id, connector: "neck" }], description: "" },
      ];
    });
    const linked: ModelState = { ...shared, elements: { ...shared.elements, [typeId]: { ...base, id: typeId, kind: "part_type", definition: type.definition }, ...Object.fromEntries(returns.map((el) => [el.id, el])) } };
    const options: Partial<VentilationRunOptions> = { units: { [UNIT]: { control: "occupancy_schedule" }, "RTU-G2": { control: "occupancy_schedule" } } };
    const [before, after] = [compile(options, shared), compile(options, linked)];
    expect(after.ventilation?.units.map((u) => u.areaFloorM3PerS)).toEqual(before.ventilation?.units.map((u) => u.areaFloorM3PerS));
    expect(after.epJson).toEqual(before.epJson);
  });

  it("keeps a shared room's whole need, and says so, when the units' shares aren't known", () => {
    // One network of ducts from both units: a diffuser on it is neither one's alone.
    const { unit, result } = steady(withSecondUnit(model, 550, { onFirstUnitsDuct: true }), 480);
    expect([UNIT, "RTU-G2"].map((mark) => needCfm(unit(mark)))).toEqual([594, 594]);
    expect(result.notes.join(" ")).toMatch(/RTU-G1: G101 Gym gets outdoor air from another unit too\. Its whole need is counted for this unit, because the model doesn't say how much of the supply air there each one brings/);
    // A unit whose one room has no stated diffuser airflow brings its whole rating there: 1,650 of 1,650 + 2,000 cfm is 45.2%.
    expect(steady(withSecondUnit(model, null), 480).result.notes.join(" ")).toMatch(/RTU-G1: G101 Gym is shared with RTU-G2\. This unit supplies 1,650 cfm of its 3,650 cfm, so 45\.2%/);
  });

  it("counts the people in the run without the unit's occupant diversity, and says which", () => {
    const [unit] = elementsOfKind(model.elements, "part").filter((p) => p.mark === UNIT);
    const diverse: ModelState = { ...model, elements: { ...model.elements, [unit!.id]: { ...unit!, values: { ...unit!.values, [OCCUPANT_DIVERSITY_KEY]: 0.8, [OCCUPANT_DIVERSITY_REASON_KEY]: "The gym classes come from the office" } } } };
    // The code's Vou would be 0.8 × (200 + 50) + 344 = 544 cfm. The run holds all 20 people at once, who need 594.
    const { result, unit: at } = steady(diverse, 560);
    expect(needCfm(at(UNIT))).toBe(594);
    expect(at(UNIT).required?.hoursShort).toBe(4);
    expect(result.notes.join(" ")).toMatch(/RTU-G1: An occupant diversity of 0\.8 is stored on this unit \(The gym classes come from the office\)\. The outdoor air its rooms need in this run doesn't use it/);
    expect(result.notes).toContain(VENTILATION_NEED_NOTE);
    expect(VENTILATION_NEED_NOTE).toMatch(/no occupant diversity.*no system ventilation efficiency.*are not a finding under the code/);
    // The words reach the saved record of the unit.
    const saved = ventilationCommands(diverse, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds: [], ventilation: result }, { ranAt: "2026-01-01T00:00:00.000Z" }).flatMap((c) => (c.type === "save_analysis_result" && c.subjectId === unit!.id ? c.notes : []));
    expect(saved).toContain(VENTILATION_NEED_NOTE);
    expect(saved.join(" ")).toMatch(/occupant diversity of 0\.8 is stored/);
  });

  it("reads each of a room's stored Ez, and refuses one without its reason", () => {
    const { room: plain } = withRoom({}).run();
    const stored = { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8 };
    const { room } = withRoom({ values: { ...stored, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air, ceiling return" } }).run();
    // The rates are with cool air, over 1. Warm air takes 1 / 0.8 = 1.25 times as much.
    expect(room).toMatchObject({ perPersonM3PerS: plain.perPersonM3PerS, areaM3PerS: plain.areaM3PerS, warmSupplyFactor: 1.25 });
    expect(plain).not.toHaveProperty("warmSupplyFactor");
    // An Ez with no reason is a missing input, so the least airflow can't be checked.
    expect(refusal({}, withRoom({ values: stored }).from)).toMatch(/least outdoor airflow can't be checked .*has no reason/);
  });

  it("puts the design count in the room, also when it is entered below the table's", () => {
    const entered = withRoom({ occupants: 7, occupantsBasis: { source: "owner_count", justification: "Classes are limited to 7 people" } });
    expect(occupancyOf(entered.from.elements, entered.spaceId)).toMatchObject({ relation: "below", designPeople: 7 });
    expect(entered.run().people).toBe(7);
  });

  it("doesn't count hours short of a need it can't know", () => {
    const run = compile({ co2LimitPpm: 1000 });
    const compiled = run.ventilation;
    if (!compiled) throw new Error("no ventilation");
    const peopled = compiled.rooms.filter((r) => r.hasPeople);
    const [first] = peopled;
    if (!first) throw new Error("no room has people");
    /** Each room has 10 people and the unit brings in almost nothing. */
    const eso = (people: (zone: string, step: number) => string | null): string => esoOf(run, (key, name, step) => (/Occupant/.test(name) ? people(key, step) : /CO2/.test(name) ? "700" : /Limiting/.test(name) ? "1" : "0.001"));
    const read = (people: Parameters<typeof eso>[0]) => {
      const result = readVentilationResult(compiled, eso(people));
      if (!result) throw new Error("no result");
      return { result, unit: result.units[0], room: result.rooms.find((r) => r.spaceId === first.spaceId) };
    };
    const whole = read(() => "10");
    expect(whole.unit?.required).toMatchObject({ hoursShort: 4 });
    expect(whole.room?.mostPeople).toBe(10);
    // One step without a number, then no count at all: neither is a room with nobody in it.
    for (const people of [(zone: string, h: number) => (zone === first.zoneName && h === 3 ? "" : "10"), (zone: string) => (zone === first.zoneName ? null : "10")]) {
      const { result, unit, room } = read(people);
      expect(unit?.required).toBeNull();
      expect(unit?.reason).toContain(`no whole occupant count for ${first.label}`);
      expect(unit?.hours.every((h) => h.requiredM3PerS === null)).toBe(true);
      expect(room).toMatchObject({ mostPeople: null, co2: { peakPpm: 700 }, reason: expect.stringMatching(/Occupant Count/) });
      const saved = ventilationCommands(model, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds: [], ventilation: result }, { ranAt: "2026-01-01T00:00:00.000Z" });
      const values = saved.flatMap((c) => (c.type === "save_analysis_result" ? c.values : []));
      expect(values.find((v) => v.quantity === "hours_short")).toMatchObject({ value: null, reason: expect.stringMatching(/occupant count/) });
      expect(values.filter((v) => v.quantity === "people_most" && v.value === null)).toHaveLength(1);
    }
    // A room the run puts nobody in reports no count, and has none.
    const empty = { ...compiled, rooms: compiled.rooms.map((r) => ({ ...r, hasPeople: false })) };
    expect(readVentilationResult(empty, eso(() => null))?.rooms.every((r) => r.mostPeople === 0)).toBe(true);
  });

  it("checks what a script puts on a unit type", () => {
    const part = parts.part("Test unit", { type: "Test", category: "mechanical_equipment" });
    expect(() => part.ventilationControl({ control: "co2" as "fixed" })).toThrow(/control is one of fixed, occupancy_schedule/);
    expect(() => part.ventilationControl({ control: "return_co2", setpointPpm: 9000 })).toThrow(/setpointPpm is a number from 0 to 2,000/);
    expect(() => part.ventilationControl({ control: "fixed", minCfm: 100 } as never)).toThrow(/minCfm/);
  });

  it("reads the Showcase units' control from their sequences, and its recorded run back", () => {
    const showcase = createShowcaseDemoModel("co2-showcase");
    const run = compile(SHOWCASE_CO2_RUN, showcase);
    const at = (mark: string) => run.ventilation?.units.find((u) => u.equipmentMark === mark);
    expect(at("RTU-1")).toMatchObject({ control: "room_co2", response: "two_position", from: "RTU-1's sequence of operation" });
    expect(at("RTU-81")).toMatchObject({ control: "return_co2", response: "two_position", from: "RTU-81's sequence of operation" });
    const saved = savedVentilation(showcase, asElementId("rtu-1"));
    expect(saved).toMatchObject({ status: "current", days: [{ designDay: "SUMMER-0.4-DB" }] });
    expect(saved.days[0]?.hours).toHaveLength(24);
    expect(saved.days[0]?.values.gap_worst_room).toBeGreaterThan((saved.days[0]?.values.gap_sensor ?? 0) + 300);
    expect(savedVentilation(showcase, asElementId("sp-201")).days[0]?.values.co2_hours_above_limit).toBeGreaterThan(5);
    const chart = (from: ModelState, params: Record<string, string>) => withModelStatePacks(from, () => evaluateFigure(from, { kind: "chart", chart: UNIT_VENTILATION_CHART_ID, params }));
    expect(chart(showcase, { unit: "rtu-1", show: "outdoor_air" })).toMatchObject({ title: "RTU-1: OUTDOOR AIR, SUMMER-0.4-DB", y: { label: "Outdoor air (cfm)" }, series: [{ id: "outdoor_air" }, { id: "required" }, { id: "control_minimum" }] });
    expect(chart(showcase, { unit: "rtu-1", show: "co2", designDay: "NO-DAY" })).toMatchObject({ reason: expect.stringMatching(/no design day NO-DAY/) });
    const unit = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === UNIT)!;
    expect(chart(model, { unit: unit.id, show: "co2" })).toMatchObject({ reason: expect.stringMatching(/No CO2 run is saved for RTU-G1/) });
    // A setpoint changed after the run puts it out of date.
    const room = showcase.elements[asElementId("sp-201")]!;
    const changed: ModelState = { ...showcase, elements: { ...showcase.elements, [room.id]: { ...room, occupants: 40 } as typeof room } };
    expect(savedVentilation(changed, asElementId("rtu-1")).status).toBe("out_of_date");
  }, 200_000);
});
