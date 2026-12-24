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
import { asElementId, evaluateFigure, occupancyOf, type ModelState, type PartTypeElement, type Space } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  AnalyticalDesignDaySolver, compileModelToEpJson, savedVentilation, UNIT_VENTILATION_CHART_ID, readVentilationResult, validateEpJsonDocument, VentilationControlRefusal, ventilationCommands,
  type UnitVentilationControlInput, type VentilationRunOptions,
} from "@permitzip/bim-pack-thermal";
import { EZ_COOLING_KEY, EZ_COOLING_REASON_KEY, EZ_HEATING_KEY, EZ_HEATING_REASON_KEY } from "@permitzip/bim-pack-mechanical";
import { KIT_EXAMPLE_SOURCES, parts, RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { runExample } from "../src/examples";
import { createEnergyPlusAnalysisHandler } from "../src/scripts/analysis-runner";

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

  it("takes a room's stored Ez, for the case that needs more outdoor air", () => {
    const { room: plain } = withRoom({}).run();
    const stored = { [EZ_COOLING_KEY]: 1, [EZ_COOLING_REASON_KEY]: "Ceiling supply of cool air", [EZ_HEATING_KEY]: 0.8 };
    const { room } = withRoom({ values: { ...stored, [EZ_HEATING_REASON_KEY]: "Ceiling supply of warm air, ceiling return" } }).run();
    // Heating governs: both of the room's rates are over 0.8, not over 1.
    expect(room.perPersonM3PerS).toBeCloseTo(plain.perPersonM3PerS / 0.8, 9);
    expect(room.areaM3PerS).toBeCloseTo(plain.areaM3PerS / 0.8, 9);
    // An Ez with no reason is a missing input, so the least airflow can't be checked.
    expect(refusal({}, withRoom({ values: stored }).from)).toMatch(/least outdoor airflow can't be checked .*has no reason/);
  });

  it("puts the design count in the room, also when it is entered below the table's", () => {
    const entered = withRoom({ occupants: 7, occupantsBasis: { source: "owner_count", justification: "Classes are limited to 7 people" } });
    expect(occupancyOf(entered.from.elements, entered.spaceId)).toMatchObject({ relation: "below", designPeople: 7 });
    expect(entered.run().people).toBe(7);
  });

  it("doesn't count hours short of a need it can't know", () => {
    const { ventilation: compiled, epJson } = compile({ co2LimitPpm: 1000 });
    if (!compiled) throw new Error("no ventilation");
    const asked = Object.values((epJson as Doc)["Output:Variable"] ?? {}).map((o) => [String(o.key_value), String(o.variable_name)] as const);
    const peopled = compiled.rooms.filter((r) => r.hasPeople);
    const [first] = peopled;
    if (!first) throw new Error("no room has people");
    /** An output file of four one-hour steps. Each room has 10 people and the unit brings in almost nothing. */
    const eso = (people: (zone: string, step: number) => string | null): string => {
      const series = asked.filter(([key, name]) => name !== "Zone People Occupant Count" || people(key, 0) !== null);
      const value = (key: string, name: string, step: number): string => (/Occupant/.test(name) ? (people(key, step) ?? "") : /CO2/.test(name) ? "700" : /Limiting/.test(name) ? "1" : "0.001");
      return [
        ...series.map(([key, name], n) => `${n + 7},1,${key},${name} [] !TimeStep`), "End of Data Dictionary", "1,SUMMER-0.4-DB,40.00,-75.00,-5.00,10.00",
        ...[1, 2, 3, 4].flatMap((h) => [`2,1,7,21,0,${h},0.00,60.00,SummerDesignDay`, ...series.map(([key, name], n) => `${n + 7},${value(key, name, h)}`)]),
        "End of Data", "",
      ].join("\n");
    };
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
