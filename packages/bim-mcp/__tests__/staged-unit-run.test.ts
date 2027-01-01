/**
 * @jest-environment node
 *
 * A unit run in whole stages, without EnergyPlus: what the run takes from the
 * unit, what it refuses, what it writes, and how a run reads back.
 * energyplus-staged-units.test.ts runs the real program.
 */
import { resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, elementsOfKind, evaluateFigure, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  AnalyticalDesignDaySolver, compileModelToEpJson, readStagedState, readStagedUnitsResult, RoomCapacitanceRefusal, savedStagedRun, STAGED_NODE_VARIABLES, STAGED_ROOM_VARIABLES, STAGED_UNIT_CHART_ID, StagedUnitRefusal, stagedUnitCommands, standardAirDensity, unitAirStatesCommands, validateEpJsonDocument, ventilationCommands,
  type EpJsonCompileOptions, type EsoSeries, type ThermalSolveResult, type UnitControlId,
} from "@permitzip/bim-pack-thermal";
import { KIT_EXAMPLE_SOURCES, RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { runExample } from "../src/examples";
import { createEnergyPlusAnalysisHandler } from "../src/scripts/analysis-runner";
import { change, dayOf, driesAtStage2, STAGED_UNIT, withRoomSensor, withSettings, withType } from "./staged-unit-models";

const REPO_ROOT = resolve(__dirname, "../../..");
type Doc = Record<string, Record<string, Record<string, unknown>>>;

describe("A unit run in whole stages", () => {
  let model: ModelState;
  beforeAll(async () => {
    installFirstPartyAddOns();
    const runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: RUNNER_CONTRACT });
    try {
      model = (await runExample(KIT_EXAMPLE_SOURCES["staged-unit-run"] ?? "", { repoRoot: REPO_ROOT, modelId: "staged", runner })).model;
    } finally {
      runner.dispose();
    }
  }, 120_000);

  const compile = (from = model, options: Partial<EpJsonCompileOptions> = {}) => compileModelToEpJson(from, { hvacMode: "auto", stagedUnits: [STAGED_UNIT], ...options });
  const staged = (from = model) => {
    const [unit] = compile(from).stagedUnits?.units ?? [];
    if (!unit) throw new Error("the unit isn't staged");
    return unit;
  };
  const refusal = (from = model, options: Partial<EpJsonCompileOptions> = {}): readonly string[] => {
    try {
      compile(from, options);
    } catch (error) {
      if (error instanceof StagedUnitRefusal) return error.problems;
      throw error;
    }
    throw new Error("the run was not refused");
  };

  it("leaves a run that names no unit as it was", () => {
    const [plain, asked] = [compileModelToEpJson(model, { hvacMode: "auto" }), compile()];
    const doc = plain.epJson as unknown as Doc;
    expect(plain.stagedUnits).toBeUndefined();
    expect(Object.keys(doc).filter((k) => k.startsWith("EnergyManagementSystem") || k === "Coil:UserDefined")).toEqual([]);
    expect(Object.keys(doc["AirLoopHVAC:UnitarySystem"] ?? {})).toHaveLength(1);
    expect(plain.jsonText).not.toBe(asked.jsonText);
    expect(compileModelToEpJson(model, { hvacMode: "auto" }).jsonText).toBe(plain.jsonText);
  });

  it("writes the unit's own fan, coil, tables and control in place of its unitary system", () => {
    const out = compile();
    const doc = out.epJson as unknown as Doc;
    expect(validateEpJsonDocument(out.epJson).errors).toEqual([]);
    expect(doc["AirLoopHVAC:UnitarySystem"]).toBeUndefined();
    expect(doc["Coil:Cooling:DX"]).toBeUndefined();
    expect(Object.keys(doc["Coil:UserDefined"] ?? {})).toEqual(["Staged1_Coil"]);
    // Two stages in three modes, total and sensible.
    expect(Object.keys(doc["Table:Lookup"] ?? {})).toHaveLength(12);
    expect(Object.values(doc.Timestep ?? {})).toEqual([{ number_of_timesteps_per_hour: 60 }]);
    const written = (Object.values(doc["EnergyManagementSystem:Program"]?.Staged1_Control ?? {})[0] as { program_line: string }[]).map((l) => l.program_line).join("\n");
    // 1,300 and 1,900 cfm of standard air at the site's elevation, 160 ft.
    for (const cfm of [1300, 1900]) expect(written).toContain(`Flow = ${Number((cfm * 0.0004719474432 * standardAirDensity(160 * 0.3048)).toFixed(8))}`);
    expect(written).toContain("Staged1_Age1 >= 4)");
    expect(written).toContain("Staged1_Age1 >= 5)");
    // The hosted worker runs EMS programs only.
    expect(Object.keys(doc).filter((k) => /Python/i.test(k))).toEqual([]);
  });

  it("says what it used, what isn't stated and what it leaves out", () => {
    const unit = staged();
    expect(unit).toMatchObject({ stages: 2, minimumOnMinutes: 4, minimumOffMinutes: 5, humiditySetpointPct: 55, gaps: [] });
    expect(unit.controls.map((c) => [c.id, c.text])).toEqual([
      ["cooling.differential", "1 °F"], ["cooling.minimum_on", "240 s"], ["cooling.minimum_off", "300 s"], ["cooling.stage_2_delay", "300 s"], ["cooling.stage_2_differential", "2 °F"], ["heating.differential", "1 °F"],
      ["space.humidity_setpoint", "55% RH"], ["space.humidity_release", "50% RH"], ["economizer.high_limit", "65 °F"], ["economizer.high_limit_enthalpy", "28 Btu/lb"], ["economizer.compressor_delay", "300 s"],
    ]);
    expect(unit.limits.join(" ")).toMatch(/no start-up loss.*Compressor power isn't in EnergyPlus's electricity totals/s);
    const heatless = staged(withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, heating_capacity_btuh: undefined } })));
    expect(heatless.gaps).toEqual([expect.stringMatching(/^No heating capacity is stated\. EnergyPlus sizes the heating coil/)]);
    // 100 s is kept as 2 of the run's minutes.
    const uneven = staged(withSettings(model, { "cooling.minimum_on": "100" }));
    expect(uneven.minimumOnMinutes).toBe(2);
    expect(uneven.limits).toContainEqual("The run keeps times in whole minutes, so compressor minimum run (100 s) is rounded up.");
  });

  it("applies dehumidification priority only to staged runs and rejects an unknown choice", () => {
    const choice = (priority: string | undefined) => withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, dehumidification_priority: priority } }));
    const legacy = choice(undefined);
    const drying = choice("humidity");
    expect(staged(legacy).dehumidificationPriority).toBe("economizer");
    expect(staged(legacy).limits.join(" ")).toMatch(/Free cooling takes priority by default/);
    expect(compile(legacy).jsonText).toBe(compile(choice("economizer")).jsonText);
    expect(staged(drying).dehumidificationPriority).toBe("humidity");
    expect(compile(drying).jsonText).not.toBe(compile(legacy).jsonText);
    const ordinary = (from: ModelState) => compileModelToEpJson(from, { hvacMode: "auto" }).jsonText;
    expect(ordinary(drying)).toBe(ordinary(legacy));
    expect(refusal(choice("unknown")).join(" ")).toMatch(/RTU-S1.*dehumidification_priority.*humidity.*economizer/);
  });

  it("says a unit with no stage 1 subcooling table dries with both stages", () => {
    const says = /^Its subcooling table starts at stage 2, so a cooling call in a humid room runs that stage/;
    expect(staged(driesAtStage2(model)).limits).toContainEqual(expect.stringMatching(says));
    expect(staged().limits.filter((l) => says.test(l))).toEqual([]);
  });

  // S103 has no supply, but its contents still store heat and moisture.
  const held = (out: ReturnType<typeof compile>): readonly (readonly [string, unknown, unknown])[] =>
    Object.values((out.epJson as unknown as Doc)["ZoneCapacitanceMultiplier:ResearchSpecial"] ?? {}).map((o) => [String(o.zone_or_zonelist_name).slice(0, 9), o.temperature_capacity_multiplier, o.humidity_capacity_multiplier]);

  it("never runs on bare air without saying so: it assumes a published room capacity and names its source", () => {
    const out = compile();
    expect(held(out)).toEqual([["Zone_S101", 3, 10], ["Zone_S102", 3, 10], ["Zone_S103", 3, 10]]);
    // Furniture holds no CO2.
    expect(Object.values((out.epJson as unknown as Doc)["ZoneCapacitanceMultiplier:ResearchSpecial"] ?? {})[0]).toMatchObject({ carbon_dioxide_capacity_multiplier: 1, generic_contaminant_capacity_multiplier: 1 });
    expect(validateEpJsonDocument(out.epJson).errors).toEqual([]);
    expect(out.roomCapacitance).toMatchObject({ heat: { multiple: 3, source: "assumed", from: expect.stringMatching(/Lee and Hong 2017/) }, moisture: { multiple: 10, source: "assumed", from: expect.stringMatching(/NREL\/TP-5500-57441/) }, rooms: [] });
    expect(out.stagedUnits?.units[0]?.roomCapacitance).toEqual(out.roomCapacitance);
    expect(out.warnings[0]).toMatch(/^Each room holds 3 times the heat of its air \(assumed: .*LBNL.*\) and 10 times the moisture of its air \(assumed: .*EPA.*\)\.$/);
    expect(staged().limits[0]).toMatch(/Starts depend on this value most/);
  });

  it("uses the room capacity a run states, by room where it differs, and warns when it is bare air", () => {
    const [control] = [staged().controlRoom];
    const out = compile(model, { roomCapacitance: { heat: 6, moisture: 12, source: "furniture list", rooms: { S101: { heat: 4 } } } });
    expect(held(out)).toEqual([["Zone_S101", 4, 12], ["Zone_S102", 6, 12], ["Zone_S103", 6, 12]]);
    expect(out.warnings.slice(0, 2)).toEqual([
      "Each room holds 6 times the heat of its air and 12 times the moisture of its air (stated: furniture list).",
      "S101 Meeting room holds 4 times the heat of its air (stated: no source given) and 12 times the moisture of its air (stated: furniture list).",
    ]);
    // Only the heat is stated, so the moisture is still assumed.
    expect(compile(model, { roomCapacitance: { heat: 6 } }).roomCapacitance).toMatchObject({ heat: { source: "stated" }, moisture: { multiple: 10, source: "assumed" } });
    const bare = compile(model, { roomCapacitance: { heat: 1, moisture: 1 } });
    expect(held(bare)).toEqual([]);
    expect(bare.stagedUnits?.units[0]?.limits[0]).toBe(`${control} holds the heat of its air alone, so its temperature moves degrees in minutes. Its swings, compressor starts and unmet hours are overstated. Give roomCapacitance.`);
  });

  it("leaves an ordinary run on bare air unless it states a room capacity, and then reports it", () => {
    const plain = compileModelToEpJson(model, { hvacMode: "auto" });
    expect([held(plain), plain.roomCapacitance, plain.warnings.some((w) => /its air/.test(w))]).toEqual([[], undefined, false]);
    const asked = compileModelToEpJson(model, { hvacMode: "auto", roomCapacitance: { heat: 5, source: "trial" } });
    expect(held(asked)).toEqual([["Zone_S101", 5, 1], ["Zone_S102", 5, 1], ["Zone_S103", 5, 1]]);
    expect(asked.warnings[0]).toBe("Each room holds 5 times the heat of its air (stated: trial) and the moisture of its air alone (nobody stated it).");
    // Nothing else in the document moves.
    const { "ZoneCapacitanceMultiplier:ResearchSpecial": _added, ...rest } = asked.epJson;
    expect(rest).toEqual(plain.epJson);
    // One room only.
    const [room] = elementsOfKind(model.elements, "space").filter((e) => e.number === "S102");
    expect(held(compileModelToEpJson(model, { roomCapacitance: { rooms: { [room!.id]: { moisture: 8 } } } }))).toEqual([["Zone_S102", 1, 8]]);
  });

  it("saves a stated room capacity with an ordinary run's air states and CO2", () => {
    const { roomCapacitance, watchedElementIds } = compileModelToEpJson(model, { hvacMode: "auto", roomCapacitance: { heat: 5, moisture: 9, source: "trial" } });
    const [unit] = elementsOfKind(model.elements, "part").filter((p) => p.mark === STAGED_UNIT);
    const [room] = elementsOfKind(model.elements, "space");
    const run = { status: "succeeded" as const, engineVersion: "26.1.0", watchedElementIds };
    const unitAirStates = [{ equipmentId: unit!.id, equipmentMark: STAGED_UNIT, modes: [], values: [], parts: [], mismatches: [], notSimulated: [] }] as unknown as NonNullable<ThermalSolveResult["unitAirStates"]>;
    const ventilation = { outdoorCo2Ppm: 420, co2LimitPpm: null, peopleCo2M3PerSPerW: 3.82e-8, contaminant: null, timestepsPerHour: 6, units: [], notes: [], rooms: [{ spaceId: room!.id, designDay: "SUMMER", hours: [] }] } as unknown as NonNullable<ThermalSolveResult["ventilation"]>;
    const notes = (given: Partial<Pick<ThermalSolveResult, "roomCapacitance">>): readonly (readonly string[])[] =>
      [...unitAirStatesCommands(model, { ...run, unitAirStates, ...given }, { ranAt: "2026-01-01T00:00:00.000Z" }), ...ventilationCommands(model, { ...run, ventilation, ...given }, { ranAt: "2026-01-01T00:00:00.000Z" })]
        .map((c) => (c.type === "save_analysis_result" ? c.notes ?? [] : []).filter((n) => /its air/.test(n)));
    const said = "Each room holds 5 times the heat of its air and 9 times the moisture of its air (stated: trial).";
    expect(notes(roomCapacitance ? { roomCapacitance } : {})).toEqual([[said], [said]]);
    expect(notes({})).toEqual([[], []]);
  });

  it("refuses a room capacity it can't use, and says why", async () => {
    const problems = (roomCapacitance: unknown): readonly string[] => {
      try {
        compileModelToEpJson(model, { roomCapacitance } as EpJsonCompileOptions);
      } catch (error) {
        if (error instanceof RoomCapacitanceRefusal) return error.problems;
        throw error;
      }
      throw new Error("the run was not refused");
    };
    expect(problems(null)).toEqual([expect.stringMatching(/is an object such as/)]);
    expect(problems({})).toEqual([expect.stringMatching(/states no heat or moisture/)]);
    expect(problems({ heat: 0.5, moisture: Number.NaN })).toEqual(["heat", "moisture"].map((q) => `roomCapacitance.${q} is a number from 1, the room's air alone, to 100.`));
    expect(problems({ temperature: 6 })[0]).toBe("roomCapacitance takes heat, moisture, source, rooms. It has no temperature.");
    expect(problems({ heat: 3, source: "" })).toEqual([expect.stringMatching(/where the numbers are from/)]);
    expect(problems({ heat: 3, rooms: { 999: { heat: 5 } } })).toEqual([expect.stringMatching(/rooms\["999"\]: no room in this run has that id or number/)]);
    expect(problems({ heat: 3, rooms: { S101: {} } })).toEqual([expect.stringMatching(/rooms\["S101"\] states no heat or moisture/)]);
    const [space] = elementsOfKind(model.elements, "space").filter((e) => e.number === "S101");
    expect(problems({ rooms: { S101: { heat: 5 }, [space!.id]: { heat: 6 } } })).toEqual([expect.stringMatching(/S101 Meeting room is listed twice/)]);
    // The host returns it as a failed run, and the quick estimate says it has no such input.
    const handler = createEnergyPlusAnalysisHandler({ workerUrl: "http://worker.invalid", fetchImpl: () => Promise.reject(new Error("not reached")) });
    const asked = await handler.execute({ extra: undefined, projectId: "p", model, dryRun: false, request: { engine: "energyplus_native", options: { roomCapacitance: { heat: 200 } }, writeback: false } });
    expect(asked).toMatchObject({ status: "failed", error: expect.stringMatching(/roomCapacitance\.heat is a number from 1/), summary: { diagnostics: [{ code: "room_capacitance_input" }] } });
    expect((await new AnalyticalDesignDaySolver().solve({ model, compileOptions: { roomCapacitance: { heat: 6 } } })).warnings.join(" ")).toMatch(/quick estimate does not use roomCapacitance/);
  });

  it("names every setting nobody states, and fills in none", () => {
    const needed: readonly UnitControlId[] = ["cooling.differential", "cooling.minimum_on", "cooling.minimum_off", "cooling.stage_2_delay", "cooling.stage_2_differential", "heating.differential", "space.humidity_setpoint", "space.humidity_release", "economizer.compressor_delay"];
    for (const id of needed) {
      const problems = refusal(withSettings(model, { [id]: null }));
      expect([id, problems.length]).toEqual([id, 1]);
      expect(problems[0]).toMatch(new RegExp(`^${STAGED_UNIT}: .* is not set\\..*${id.replaceAll(".", "\\.")}`));
    }
    const all = refusal(withSettings(model, Object.fromEntries(needed.map((id) => [id, null]))));
    expect(all).toHaveLength(needed.length);
    const limitless = withType(withSettings(model, { "economizer.high_limit_enthalpy": null }), (d) => ({ ...d, sections: (d.sections ?? []).map((s) => (s.params?.economizer ? { ...s, params: { control: "modulating", economizer: true } } : s)) }));
    expect(refusal(limitless)).toEqual([expect.stringMatching(/economizer.*high limit|high limit.*economizer/i)]);
  });

  it("closes free cooling at an outdoor enthalpy only the sequence states, and warns once when there is none", () => {
    const damp = /Free cooling closes on outdoor dry bulb alone \(65 °F\)/;
    const enthalpy = "economizer.high_limit_enthalpy";
    const program = (out: ReturnType<typeof compile>) => (Object.values((out.epJson as unknown as Doc)["EnergyManagementSystem:Program"]?.Staged1_Control ?? {})[0] as { program_line: string }[]).map((l) => l.program_line).join("\n");
    const typed = elementsOfKind(model.elements, "part_type").find((e) => String(e.id) === "example.staged-rtu");
    expect(JSON.stringify(typed)).not.toContain("economizer_high_limit_btu_lb");
    const stated = compile();
    // 28 Btu/lb: (28 - 7.687) x 2.326 = 47.25 kJ/kg on EnergyPlus's scale.
    const [limit] = [...program(stated).matchAll(/OutdoorHeat <= ([\d.]+)/g)].map((m) => Number(m[1]));
    expect(limit).toBeCloseTo(47_264, -2);
    expect(stated.warnings.filter((w) => damp.test(w))).toEqual([]);
    const alone = compile(withSettings(model, { [enthalpy]: null }));
    expect(program(alone)).not.toContain("OutdoorHeat");
    expect(alone.stagedUnits?.units[0]?.limits.filter((l) => damp.test(l))).toHaveLength(1);
    expect(alone.warnings.filter((w) => damp.test(w))).toHaveLength(1);
    // Listed with no value: the run goes by the dry bulb, and says the other is blank.
    const blank = staged(withSettings(model, { [enthalpy]: "" }));
    expect(blank.gaps).toEqual([expect.stringMatching(/enthalpy.*no value/i)]);
    expect(blank.limits.filter((l) => damp.test(l))).toHaveLength(1);
  });

  it("refuses what it can't simulate, in words", () => {
    expect(refusal(model, { stagedUnits: [] })).toEqual(["stagedUnits is a list of the units to run in whole stages, by mark or id."]);
    for (const invalid of ["RTU-S1", false, 0, null, ""]) {
      expect(refusal(model, { stagedUnits: invalid as unknown as readonly string[] })).toEqual(["stagedUnits is a list of the units to run in whole stages, by mark or id."]);
    }
    expect(refusal(model, { stagedUnits: ["RTU-9"] })).toEqual(["RTU-9 isn't a unit in this simulation."]);
    expect(refusal(model, { hvacMode: "ideal_loads" })).toEqual([expect.stringMatching(/ideal-loads/)]);
    expect(refusal(model, { timestepsPerHour: 6 })).toEqual([expect.stringMatching(/60 timesteps an hour/)]);
    expect(refusal(model, { runWeatherFilePeriod: true })).toEqual([expect.stringMatching(/design days only/)]);
    expect(refusal(model, { ventilation: { outdoorCo2Ppm: 420 } })).toEqual([expect.stringMatching(/Run them separately/)]);
    expect(refusal(withType(model, (d) => ({ ...d, curves: {} })))).toEqual([expect.stringMatching(/capacity table/)]);
    expect(refusal(withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, heating_type: "heat_pump" } })))).toEqual([expect.stringMatching(/heat pump/)]);
    // The meeting room's diffusers state nothing. It gets what the office's leave, or a refusal when they leave nothing.
    const diffusers = (office: number) => change(model, (e) => (e.kind === "part" && e.mark?.startsWith("SS-") ? { ...e, values: { airflow: ["SS-1", "SS-2"].includes(e.mark) ? 0 : office } } : e));
    expect(staged(diffusers(450)).limits).toContainEqual(expect.stringMatching(/Meeting room gets 1,?000 cfm.*its diffusers state no airflow/));
    expect(refusal(diffusers(950)).join(" ")).toMatch(/Give its supply diffusers their airflow/);
    const [unit] = elementsOfKind(model.elements, "part").filter((p) => p.mark === STAGED_UNIT);
    const both = { ...model, elements: { ...model.elements, "test-second": { ...unit!, id: asElementId("test-second") } } };
    expect(refusal(both)[0]).toMatch(/More than one unit is marked RTU-S1/);
  });

  it("gives an exhausted restroom on its zone no share of a stage, and says what to do about one with no grille either", () => {
    const restroom = (e: { readonly zoneNames?: readonly string[] } | undefined) => (e?.zoneNames ?? []).filter((z) => /S103/.test(z));
    for (const options of [{}, { stagedUnits: undefined as unknown as readonly string[] }]) {
      const out = compile(model, options);
      const unit = out.hvacTopology?.equipment.find((e) => e.equipmentMark === STAGED_UNIT);
      expect(unit?.zoneNames).toHaveLength(2);
      expect(restroom(unit)).toEqual([]);
      expect(unit?.exhaustOnlyZoneNames).toEqual([expect.stringMatching(/^Zone_S103/)]);
      expect(unit?.controlZone).toMatch(/^Zone_S102/);
      expect(out.warnings.filter((w) => /^S103 Restroom has an exhaust grille and no supply diffuser from RTU-S1/.test(w))).toHaveLength(1);
      const doc = out.epJson as unknown as Doc;
      expect(JSON.stringify([doc["AirTerminal:SingleDuct:ConstantVolume:NoReheat"], doc["AirLoopHVAC:ZoneSplitter"], doc["AirLoopHVAC:ZoneMixer"], doc["EnergyManagementSystem:Program"], doc["ZoneControl:Thermostat"]])).not.toContain("S103");
      expect(Object.keys(doc.Zone ?? {}).filter((z) => /S103/.test(z))).toHaveLength(1);
    }
    expect(compile().stagedUnits?.units[0]?.limits.join(" ")).not.toMatch(/Restroom/);
    // The same with the restroom on another level than the unit's diffusers, in the whole building and on its level alone.
    const [ground] = elementsOfKind(model.elements, "level").filter((l) => l.name === "Staged unit demo");
    const upper = asElementId("test-upper");
    const apart = change(model, (e) => (e.kind === "space" && e.number === "S103" ? ({ ...e, levelId: upper, bounds: { ...e.bounds, levelId: upper } } as typeof e) : e.kind === "part" && e.mark === "SE-1" ? { ...e, levelId: upper } : e));
    const split = { ...apart, elements: { ...apart.elements, [upper]: { ...ground!, id: upper, name: "Upper", elevationMm: ground!.elevationMm + 4000 } } };
    const alone = compileModelToEpJson(split, { hvacMode: "auto", levelId: upper });
    for (const out of [compile(split), alone]) {
      expect(out.hvacTopology?.zoneEquipments.filter((z) => z.equipmentKind === "exhaust_only").map((z) => z.zoneName)).toEqual([expect.stringMatching(/^Zone_S103/)]);
      const doc = out.epJson as unknown as Doc;
      expect(JSON.stringify([doc["AirTerminal:SingleDuct:ConstantVolume:NoReheat"], doc["EnergyManagementSystem:Program"], doc["ZoneHVAC:IdealLoadsAirSystem"]])).not.toContain("S103");
    }
    expect(refusal(split, { levelId: upper })).toEqual([expect.stringMatching(/RTU-S1 isn't in the simulation|RTU-S1 isn't a unit in this simulation/)]);
    // Without the grille the restroom may only be unfinished. Its unit has no airflow left for it.
    const bare = change(model, (e) => (e.kind === "part" && e.mark === "SE-1" ? null : e));
    expect(refusal(bare)).toEqual([expect.stringMatching(/^RTU-S1: the airflow to S103 Restroom isn't stated.*reaches no supply diffuser there.*If the room is only exhausted, place its exhaust grille/)]);
    expect(refusal(bare).join(" ")).not.toMatch(/Give its supply diffusers/);
  });

  it("refuses a mode that would bring in more outdoor air than it moves", () => {
    // Stage 1 and the fan alone move 1,300 cfm, and stage 2 and heating 1,900.
    const bringing = (cfm: number) => withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, outdoor_cfm: cfm } }));
    expect(refusal(bringing(1500))).toEqual(["Fan only", "Cooling, stage 1"].map((mode) => `RTU-S1: ${mode} asks for 1,500 cfm of outdoor air, more than the 1,300 cfm the unit supplies then. Check the outdoor airflow and that mode's supply airflow.`));
    expect(staged(bringing(1300)).stages).toBe(2);
    // Above the whole unit's airflow, the ordinary export already leaves the unit out.
    expect(refusal(bringing(2000))).toEqual([expect.stringMatching(/2,?000 cfm/)]);
  });

  it("checks the separate fixed low fan intake against fan-only and first-stage supply", () => {
    const intake = (cfm: number) => withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, low_fan_outdoor_cfm: cfm } }));
    expect(refusal(intake(1500))).toEqual(["Fan only", "Cooling, stage 1"].map((mode) => expect.stringContaining(mode + " asks for 1,500 cfm")));
    expect(staged(intake(1300)).stages).toBe(2);
    expect(compile(intake(400)).warnings.join(" ")).not.toMatch(/low_fan_outdoor_cfm/);
    expect(refusal(intake(-1)).join(" ")).toMatch(/low_fan_outdoor_cfm/);
  });

  it("checks heating intake against the heating supply and keeps the unit within its fan rating", () => {
    const heat = (supply: number, outside = 600) => withType(model, (d) => ({
      ...d, typeValues: { ...d.typeValues, heating_supply_cfm: supply, heating_outdoor_cfm: outside },
    }));
    expect(refusal(heat(1805, 1850)).join(" ")).toMatch(/Heating.*1,850 cfm.*1,805 cfm/);
    expect(refusal(heat(0)).join(" ")).toMatch(/heating_supply_cfm/);
    expect(refusal(heat(2000)).join(" ")).toMatch(/heating_supply_cfm/);
    expect(compile(heat(1805)).warnings.join(" ")).not.toMatch(/heating_supply_cfm/);
    expect(staged(heat(1805)).limits.join(" ")).not.toMatch(/states no heating airflow/);
  });

  const heatingOutdoor = (cfm: number) => withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, heating_outdoor_cfm: cfm } }));

  it("uses the unit's own outdoor airflow for heating, which an ordinary run says it leaves out", () => {
    const said = (options: Partial<EpJsonCompileOptions>) => compile(heatingOutdoor(600), options).warnings.filter((w) => /outdoor airflow for heating/.test(w));
    const left = [expect.stringMatching(/^RTU-S1: its outdoor airflow for heating \(600 cfm, heating_outdoor_cfm\) isn't in the simulation/)];
    const plain = compileModelToEpJson(heatingOutdoor(600), { hvacMode: "auto" });
    expect(plain.warnings.filter((w) => /outdoor airflow for heating/.test(w))).toEqual(left);
    // Named by mark or by id.
    expect(said({})).toEqual([]);
    expect(said({ stagedUnits: [staged().equipmentId] })).toEqual([]);
    const control = (from: ModelState) => JSON.stringify((compile(from).epJson as unknown as Doc)["EnergyManagementSystem:Program"]?.Staged1_Control);
    expect(control(heatingOutdoor(600))).not.toBe(control(model));
    expect(control(heatingOutdoor(320))).toBe(control(model));
    // More than heating's 1,900 cfm of supply.
    expect(refusal(heatingOutdoor(2100))).toEqual(["RTU-S1: Heating, stage 1 asks for 2,100 cfm of outdoor air, more than the 1,900 cfm the unit supplies then. Check the outdoor airflow and that mode's supply airflow."]);
  });

  it("follows the room of the sensor linked to the unit, for temperature and humidity", () => {
    expect(staged().controlRoom).toMatch(/^S102/);
    const out = compile(withRoomSensor(model));
    const [unit] = out.stagedUnits?.units ?? [];
    expect(unit?.controlRoom).toMatch(/^S101/);
    expect(out.hvacTopology?.equipment.find((e) => e.equipmentMark === STAGED_UNIT)).toMatchObject({ controlZone: unit?.controlZoneName, controlZoneDetail: "room temperature sensor TS-1 is linked to it" });
    expect(out.watchedElementIds).toEqual(expect.arrayContaining(["ts-1", "wire-ts-1"]));
    const zones = Object.values((out.epJson as unknown as Doc)["EnergyManagementSystem:Sensor"] ?? {})
      .filter((s) => /^Zone /.test(String(s.output_variable_or_output_meter_name)))
      .map((s) => [s.output_variable_or_output_meter_name, s.output_variable_or_output_meter_index_key_name]);
    expect(zones.map(([variable]) => variable).sort()).toEqual(["Zone Air Relative Humidity", "Zone Mean Air Temperature", "Zone Thermostat Cooling Setpoint Temperature", "Zone Thermostat Heating Setpoint Temperature"]);
    expect(new Set(zones.map(([, zone]) => zone))).toEqual(new Set([unit?.controlZoneName]));
  });

  it("refuses a run whose results the worker would cut short", () => {
    const many = change(model, (e) => {
      if (e.kind !== "site" || !e.designConditions) return e;
      const [first] = e.designConditions;
      return first ? { ...e, designConditions: Array.from({ length: 8 }, (_, i) => ({ ...first, id: `day_${i}`, label: `Day ${i}` })) } : e;
    });
    expect(refusal(many)).toEqual([expect.stringMatching(/over 8 design days are about \d\.\d MB, more than the thermal worker returns/)]);
  });

  it("is refused in words by the analysis runner, and left out by the built-in calculation", async () => {
    let sent = 0;
    const handler = createEnergyPlusAnalysisHandler({ workerUrl: "http://worker.invalid", fetchImpl: () => { sent += 1; return Promise.reject(new Error("not reached")); } });
    const asked = await handler.execute({ extra: undefined, projectId: "p", model: withSettings(model, { "cooling.minimum_off": null }), dryRun: false, request: { engine: "energyplus_native", options: { hvacMode: "auto", stagedUnits: [STAGED_UNIT] }, writeback: false } });
    expect(asked).toMatchObject({ status: "failed", error: expect.stringMatching(/RTU-S1: Compressor minimum off is not set/) });
    expect(sent).toBe(0);
    const built = await new AnalyticalDesignDaySolver().solve({ model, compileOptions: { stagedUnits: [STAGED_UNIT] } });
    expect(built.stagedUnits).toBeUndefined();
    expect(built.warnings.join(" ")).toMatch(/stages/);
  });

  it("reads the reported state back", () => {
    expect(readStagedState(1_510_122)).toMatchObject({ stage: 2, mode: "hot_gas_reheat", heating: true, fanOff: true, freeCooling: false, saturated: true, heldAt: { wetBulb: true, dryBulb: false, outdoor: true } });
    expect(readStagedState(1_001)).toMatchObject({ stage: 1, mode: "cooling", freeCooling: true, fanOff: false, saturated: false, occupied: true });
    // Outside the unit's schedule, with every other place in use.
    expect(readStagedState(11_510_122)).toMatchObject({ ...readStagedState(1_510_122), occupied: false });
    expect(readStagedState(1_510_122).occupied).toBe(true);
  });

  /** Two days: stage 1 cooling for minutes 11 to 20 and 31 to 40, stage 2 from 33 to 36, fan only for the rest. */
  const fakeRun = (stagedUnits: NonNullable<ReturnType<typeof compile>["stagedUnits"]>): EsoSeries => {
    const [unit] = stagedUnits.units;
    const timesteps = ["SUMMER - SUMMER", "WINTER - WINTER"].flatMap((environment) => Array.from({ length: 1440 }, (_, i) => ({ environment, at: `07/21 ${String(Math.floor((i + 1) / 60)).padStart(2, "0")}:${String((i + 1) % 60).padStart(2, "0")}`, hours: 1 / 60 })));
    const minute = (i: number): number => (i % 1440) + 1;
    const stage = (i: number): number => { const m = minute(i); return i >= 1440 ? 0 : m >= 33 && m <= 36 ? 2 : (m >= 11 && m <= 20) || (m >= 31 && m <= 40) ? 1 : 0; };
    const of = (key: string, variable: string, i: number): number => {
      if (key === "EMS") return variable === unit!.series.state ? stage(i) + (stage(i) === 2 ? 100_000 : 0) : stage(i) * (variable === unit!.series.totalW ? 9000 : 6000);
      if (variable === STAGED_NODE_VARIABLES.airflow) return key === unit!.series.outdoorNode ? (minute(i) <= 60 ? 0.1 : 0.151) : 0.8;
      if (variable === STAGED_NODE_VARIABLES.dryBulbC) return stage(i) ? 13 : 24;
      if (variable === STAGED_ROOM_VARIABLES.dryBulbC) return 23 + stage(i) / 2;
      if (variable === STAGED_ROOM_VARIABLES.relativeHumidityPct) return stage(i) ? 57 : 52;
      return stage(i) === 2 ? 1 / 60 : 0;
    };
    return { timesteps, get: (key, variable) => ({ values: Float64Array.from(timesteps, (_, i) => of(key, variable, i)) }) };
  };

  describe("occupied hours", () => {
    const SCHEDULE = { unit_hours: { id: "unit_hours", name: "Unit hours", valueType: "on_off" as const, rules: [{ dayTypes: ["all_days" as const], periods: [{ untilHour: 8, value: 0 }, { untilHour: 18, value: 1 }, { untilHour: 24, value: 0 }] }] } };
    const nightOff = () => compile(withType(model, (d) => ({ ...d, scheduleKey: "unit_hours" })), { hvacOptions: { scheduleLibrary: SCHEDULE } });
    const humidityAt = (minute: number): number => (minute > 8 * 60 && minute <= 18 * 60 ? (minute <= 9 * 60 ? 58 : 52) : 66);
    const warmthAt = (minute: number): number => (minute > 8 * 60 && minute <= 18 * 60 ? 23 : 27);
    /** `fakeRun` with a humid, warm night. `runs` says at which minutes of a day (0 or 1) the unit's schedule runs it. */
    const nights = (stagedUnits: NonNullable<ReturnType<typeof compile>["stagedUnits"]>, runs: (day: number, minute: number) => boolean): EsoSeries => {
      const run = fakeRun(stagedUnits);
      const state = stagedUnits.units[0]!.series.state;
      return {
        ...run,
        get: (key, variable) => {
          const got = run.get(key, variable);
          const each = (value: (minute: number, was: number, day: number) => number) => ({ values: Float64Array.from(run.timesteps, (_, i) => value((i % 1440) + 1, "values" in got ? (got.values[i] ?? 0) : 0, Math.floor(i / 1440))) });
          if (variable === state) return each((minute, was, day) => was + (runs(day, minute) ? 0 : 10_010_000));
          if (variable === STAGED_ROOM_VARIABLES.relativeHumidityPct) return each(humidityAt);
          if (variable === STAGED_ROOM_VARIABLES.dryBulbC) return each(warmthAt);
          return got;
        },
      };
    };
    const saveRun = (from: ModelState, done: ReturnType<typeof compile>, result: NonNullable<ReturnType<typeof readStagedUnitsResult>>) =>
      stagedUnitCommands(from, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds: done.watchedElementIds, stagedUnits: result }, { ranAt: "2026-01-01T00:00:00.000Z" }).reduce((m, command) => {
        const next = withUpgradePolicy(() => true, () => executeCommand(m, command));
        if (!next.ok) throw new Error(JSON.stringify(next));
        return next.model;
      }, from);

    it("compares each minute with the scheduled humidity limit and refuses invalid night settings", () => {
      const night = (rh: number, outdoor = 40) => withType(model, (d) => ({
        ...d, scheduleKey: "unit_hours", typeValues: { ...d.typeValues, unoccupied_dehumidification_setpoint_rh_pct: rh, dehumidification_outdoor_low_limit_f: outdoor },
      }));
      const options = { hvacOptions: { scheduleLibrary: SCHEDULE } };
      const { stagedUnits, jsonText } = compile(night(70), options);
      expect(stagedUnits!.units[0]).toMatchObject({ humiditySetpointPct: 55, unoccupiedHumiditySetpointPct: 70 });
      expect(jsonText).toContain("DryAt = 70");
      expect(jsonText).toContain("DryAt = 65 + 0.000001");
      expect(jsonText).toContain("OutdoorDry >= 4.44444");
      const result = readStagedUnitsResult(stagedUnits, nights(stagedUnits!, (day, m) => day === 0 && m > 480 && m <= 1080))!;
      // 58% for one occupied hour. All fourteen night hours are at 66%, below 70%.
      for (const room of dayOf(result.units, "SUMMER").rooms) expect(room).toMatchObject({ hoursAboveHumiditySetpoint: 1, occupied: { hoursAboveHumiditySetpoint: 1 } });
      for (const room of dayOf(result.units, "WINTER").rooms) expect(room.hoursAboveHumiditySetpoint).toBe(0);
      expect(refusal(night(5), options).join(" ")).toMatch(/release/i);
      expect(refusal(night(110), options).join(" ")).toMatch(/unoccupied_dehumidification_setpoint/);
      expect(refusal(night(70, -200), options).join(" ")).toMatch(/dehumidification_outdoor_low_limit/);
    });

    it("counts a unit that is off at night apart from the whole day, on each design day", () => {
      const done = nightOff();
      const { stagedUnits } = done;
      expect(stagedUnits!.units[0]!.scheduled).toBe(true);
      // 8:00 to 18:00 on the first day. The schedule never runs it on the second.
      const result = readStagedUnitsResult(stagedUnits, nights(stagedUnits!, (day, minute) => day === 0 && minute > 480 && minute <= 1080))!;
      const [summer, winter] = [dayOf(result.units, "SUMMER"), dayOf(result.units, "WINTER")];
      // Both counts by hand from the one-minute series.
      const minutes = Array.from({ length: 1440 }, (_, i) => i + 1);
      const above = (some: readonly number[]): number => Math.round((some.filter((m) => humidityAt(m) > 55).length / 60) * 1000) / 1000;
      const open = minutes.filter((m) => m > 480 && m <= 1080);
      expect([above(minutes), above(open)]).toEqual([15, 1]);
      expect([summer.occupiedHours, winter.occupiedHours]).toEqual([10, 0]);
      for (const room of summer.rooms) {
        expect(room).toMatchObject({ temperatureC: { least: 23, most: 27 }, relativeHumidityPct: { least: 52, most: 66 }, hoursAboveHumiditySetpoint: above(minutes) });
        expect(room.occupied).toEqual({ temperatureC: { least: 23, most: 23 }, relativeHumidityPct: { least: 52, most: 58 }, hoursAboveHumiditySetpoint: above(open) });
      }
      for (const room of winter.rooms) expect(room).toMatchObject({ hoursAboveHumiditySetpoint: 15, occupied: null });

      const saved = saveRun(model, done, result);
      const [day, closed] = savedStagedRun(saved, summer.equipmentId).days;
      const id = summer.rooms[0]!.spaceId;
      expect([day!.values.hours_occupied, closed!.values.hours_occupied]).toEqual([10, 0]);
      expect(day!.rooms[id]).toMatchObject({
        temperature_least: 23, temperature_most: 27, relative_humidity_least: 52, relative_humidity_most: 66, hours_above_humidity_setpoint: 15,
        occupied_temperature_least: 23, occupied_temperature_most: 23, occupied_relative_humidity_least: 52, occupied_relative_humidity_most: 58, occupied_hours_above_humidity_setpoint: 1,
      });
      expect(closed!.rooms[id]).toMatchObject({ hours_above_humidity_setpoint: 15, occupied_temperature_least: null, occupied_hours_above_humidity_setpoint: null });
      expect(savedStagedRun(saved, summer.equipmentId).reasons).toContainEqual(expect.stringMatching(/operating schedule doesn't run it that day/));
    });

    it("gives two design days their own occupied hours", () => {
      const { stagedUnits } = nightOff();
      const result = readStagedUnitsResult(stagedUnits, nights(stagedUnits!, (day, minute) => minute > 480 && minute <= (day === 0 ? 1080 : 540)))!;
      expect(["SUMMER", "WINTER"].map((d) => { const day = dayOf(result.units, d); return [day.occupiedHours, day.rooms[0]!.occupied]; })).toEqual([
        [10, { temperatureC: { least: 23, most: 23 }, relativeHumidityPct: { least: 52, most: 58 }, hoursAboveHumiditySetpoint: 1 }],
        [1, { temperatureC: { least: 23, most: 23 }, relativeHumidityPct: { least: 58, most: 58 }, hoursAboveHumiditySetpoint: 1 }],
      ]);
    });

    it("lets a night call move air, and keeps a schedule a section states for itself", () => {
      const available = (made: ReturnType<typeof compile>) => {
        const doc = made.epJson as unknown as Doc;
        return ["Fan:ConstantVolume", "Coil:Heating:Electric", "AirTerminal:SingleDuct:ConstantVolume:NoReheat"].map((cls) => [...new Set(Object.values(doc[cls] ?? {}).map((o) => o.availability_schedule_name))]);
      };
      expect(available(nightOff())).toEqual([["AlwaysOn"], ["AlwaysOn"], ["AlwaysOn"]]);
      const winter = { id: "winter_only", name: "Winter only", valueType: "on_off" as const, rules: [{ throughMonth: 4, dayTypes: ["all_days" as const], periods: [{ untilHour: 24, value: 1 }] }, { throughMonth: 12, dayTypes: ["all_days" as const], periods: [{ untilHour: 24, value: 0 }] }] };
      const locked = withType(model, (d) => ({ ...d, scheduleKey: "unit_hours", sections: d.sections?.map((s) => (s.role === "heating_coil" ? { ...s, scheduleKey: "winter_only" } : s)) ?? [] }));
      const [fan, heater, terminals] = available(compile(locked, { hvacOptions: { scheduleLibrary: { ...SCHEDULE, winter_only: winter } } }));
      expect([fan, terminals]).toEqual([["AlwaysOn"], ["AlwaysOn"]]);
      expect(heater).toEqual([expect.stringMatching(/winter/i)]);
    });

    it("keeps a section's schedule when it is the unit's own schedule, stated again", () => {
      const stating = (role: string) => {
        const made = compile(withType(model, (d) => ({ ...d, scheduleKey: "unit_hours", sections: d.sections?.map((s) => (s.role === role ? { ...s, scheduleKey: "unit_hours" } : s)) ?? [] })), { hvacOptions: { scheduleLibrary: SCHEDULE } });
        const doc = made.epJson as unknown as Doc;
        const [fan, heater] = ["Fan:ConstantVolume", "Coil:Heating:Electric"].map((cls) => Object.values(doc[cls] ?? {}).map((o) => o.availability_schedule_name));
        return { fan, heater, limits: made.stagedUnits!.units[0]!.limits.join(" ") };
      };
      const unitHours = [expect.stringMatching(/unit.hours/i)];
      expect(stating("heating_coil")).toEqual({ fan: ["AlwaysOn"], heater: unitHours, limits: expect.stringMatching(/heating coil keeps its own schedule/) });
      expect(stating("fan")).toEqual({ fan: unitHours, heater: ["AlwaysOn"], limits: expect.stringMatching(/fan keeps its own schedule/) });
      expect(stating("cooling_coil").limits).toMatch(/cooling coil's own schedule isn't in the run/);
      expect(stating("no_such_section").limits).not.toMatch(/keeps its own schedule/);
    });

    it("is the whole day for a unit with no schedule, whose program is as it was", () => {
      const { stagedUnits, epJson } = compile();
      expect(stagedUnits!.units[0]).toMatchObject({ scheduled: false, limits: expect.arrayContaining([expect.stringMatching(/no operating schedule, so its occupied hours are the whole day/)]) });
      expect(JSON.stringify(epJson)).not.toContain("Unoccupied");
      const result = readStagedUnitsResult(stagedUnits, fakeRun(stagedUnits!))!;
      for (const day of result.units) {
        expect(day.occupiedHours).toBe(24);
        for (const { occupied, temperatureC, relativeHumidityPct, hoursAboveHumiditySetpoint } of day.rooms) expect(occupied).toEqual({ temperatureC, relativeHumidityPct, hoursAboveHumiditySetpoint });
      }
      expect(dayOf(result.units, "SUMMER").rooms[0]!.occupied!.hoursAboveHumiditySetpoint).toBe(0.333);
    });
  });

  it("follows the control room by its zone when two rooms have the same name", () => {
    const twins = change(model, (e) => (e.kind === "space" ? { ...e, number: "101", name: "Office" } : e));
    const { stagedUnits } = compile(twins);
    const [unit] = stagedUnits!.units;
    expect(unit!.rooms.map((r) => r.label)).toEqual(["101 Office", "101 Office"]);
    for (const room of unit!.rooms) {
      const run = fakeRun(stagedUnits!);
      const result = readStagedUnitsResult({ ...stagedUnits!, units: [{ ...unit!, controlZoneName: room.zoneName }] }, {
        ...run, get: (key, variable) => (variable === STAGED_ROOM_VARIABLES.dryBulbC ? { values: new Float64Array(run.timesteps.length).fill(key === room.zoneName ? 21 : 28) } : run.get(key, variable)),
      });
      expect(dayOf(result?.units ?? [], "SUMMER").hours[5]?.temperatureC).toBe(21);
    }
    // The zone the EnergyPlus control reads is the one the results follow.
    expect(Object.values((compile(twins).epJson as unknown as Doc)["EnergyManagementSystem:Sensor"] ?? {}).find((s) => s.output_variable_or_output_meter_name === "Zone Mean Air Temperature")).toMatchObject({ output_variable_or_output_meter_index_key_name: unit!.controlZoneName });
    expect(readStagedUnitsResult({ ...stagedUnits!, units: [{ ...unit!, controlZoneName: "gone" }] }, fakeRun(stagedUnits!))).toMatchObject({ units: [], notes: [expect.stringMatching(/reports nothing for 101 Office/)] });
  });

  // The example's stage 1 table is printed from 1,105 to 1,495 cfm.
  const stage1At = (cfm: number) => withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, cooling_stage_1_airflow_cfm: cfm } }));

  it("runs a stage whose airflow is just under its table, held at the table's edge, and says so everywhere", () => {
    const low = stage1At(1090);
    const { stagedUnits, watchedElementIds, warnings, epJson } = compile(low);
    const [unit] = stagedUnits!.units;
    const says = /^cooling stage 1: it runs at 1,090 cfm, 1\.4% under the lowest airflow in its table\. Its capacity is held at the table's 1,105 cfm\./;
    expect(unit!.limits).toContainEqual(expect.stringMatching(says));
    expect(warnings).toContainEqual(expect.stringContaining("RTU-S1: cooling stage 1: it runs at 1,090 cfm"));
    expect(unit!.airflowHeld).toEqual([{ stage: 1, mode: "cooling" }, { stage: 1, mode: "subcooling" }, { stage: 1, mode: "hot_gas_reheat" }]);
    // The capacity is the 1,105 cfm rows', and the air is the unit's own 1,090.
    const tables = (from: ModelState) => (compile(from).epJson as unknown as Doc)["Table:Lookup"];
    expect(tables(low)).toEqual(tables(stage1At(1105)));
    const lines = Object.values((epJson as unknown as Doc)["EnergyManagementSystem:Program"]?.Staged1_Control ?? {})[0] as { program_line: string }[];
    expect(lines.map((l) => l.program_line).join("\n")).toContain(`Flow = ${Number((1090 * 0.0004719474432 * standardAirDensity(160 * 0.3048)).toFixed(8))}`);

    // Every hour of stage 1 leans on the edge, and is counted with the table's other edges.
    const result = readStagedUnitsResult(stagedUnits, fakeRun(stagedUnits!));
    expect(dayOf(result?.units ?? [], "SUMMER").heldAtTableEdge).toMatchObject({ hours: 0.333, airflowHours: 0.267, wetBulbHours: 0.067 });
    let saved = low;
    for (const command of stagedUnitCommands(low, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds, stagedUnits: result! }, { ranAt: "2026-01-01T00:00:00.000Z" })) {
      const next = withUpgradePolicy(() => true, () => executeCommand(saved, command));
      if (!next.ok) throw new Error(JSON.stringify(next));
      saved = next.model;
    }
    const read = savedStagedRun(saved, dayOf(result?.units ?? [], "SUMMER").equipmentId);
    expect(read.days[0]!.values).toMatchObject({ hours_held_at_table_edge: 0.333, hours_held_at_table_airflow: 0.267 });
    expect(read.notes).toContainEqual(expect.stringMatching(says));
    // The ordinary run of the same unit says it too.
    expect(compileModelToEpJson(low, { hvacMode: "auto" }).warnings[0]).toMatch(/^RTU-S1 cooling stage 1: it runs at 1,090 cfm, 1\.4% under/);
    // A unit inside its tables has none of it.
    expect(staged()).toMatchObject({ airflowHeld: [] });
  });

  it("refuses a stage whose airflow is far outside its table, with how far and what to do", () => {
    expect(refusal(stage1At(1050))).toEqual([expect.stringMatching(/airflow 1,050 cfm is outside the published 1,105 to 1,495 cfm, 5\.0% under the lowest\. .*Correct the stage's airflow, or add the maker's rows for it/)]);
  });

  it("refuses to save a room under a day or hour key or an id the record cannot hold", () => {
    const { stagedUnits, watchedElementIds } = compile();
    const run = readStagedUnitsResult(stagedUnits, fakeRun(stagedUnits!))!;
    const day = dayOf(run.units, "SUMMER");
    const save = (id: string) => {
      const rooms = [{ ...day.rooms[0]!, spaceId: asElementId(id) }, ...day.rooms.slice(1)];
      const result = { ...run, units: [{ ...day, rooms }] };
      return stagedUnitCommands(model, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds, stagedUnits: result }, { ranAt: "2026-01-01T00:00:00.000Z" });
    };
    for (const id of ["day", "hour_1", "hour_00", "x".repeat(81), " day "]) {
      expect(() => save(id)).toThrow(`Cannot save staged results for room id "${id}"`);
    }
    const id = "x".repeat(80);
    const [command] = save(id);
    const next = withUpgradePolicy(() => true, () => executeCommand(model, command!));
    if (!next.ok) throw new Error(JSON.stringify(next));
    const [saved] = savedStagedRun(next.model, day.equipmentId).days;
    expect(saved!.rooms[id]).toMatchObject({ temperature_least: 23, temperature_most: 24 });
    expect(saved!.hours).toHaveLength(24);
    expect(saved!.values.stage_1_starts).toBe(2);
  });

  it("reports hours by mode, starts, times, rooms, outdoor air and table edges, and saves them", () => {
    const { stagedUnits, watchedElementIds } = compile();
    const result = readStagedUnitsResult(stagedUnits, fakeRun(stagedUnits!));
    const day = dayOf(result?.units ?? [], "SUMMER");
    expect(day.hoursByMode).toEqual({ cooling_stage_1: 0.267, cooling_stage_2: 0.067, fan_only: 23.667 });
    expect(day.compressors).toEqual([
      { stage: 1, hours: 0.333, starts: 2, startsPerHour: 0.08, mostStartsInAnHour: 2, shortestRunMinutes: 10, shortestOffMinutes: 10 },
      { stage: 2, hours: 0.067, starts: 1, startsPerHour: 0.04, mostStartsInAnHour: 1, shortestRunMinutes: 4, shortestOffMinutes: null },
    ]);
    expect(day.rooms[0]).toMatchObject({ temperatureC: { least: 23, most: 24 }, relativeHumidityPct: { least: 52, most: 57 }, hoursAboveHumiditySetpoint: 0.333, coolingUnmetHours: 0.07 });
    expect(day.outdoorAir).toMatchObject({ leastM3PerS: 0.1, mostM3PerS: 0.151, hoursShort: 1 });
    expect(day.heldAtTableEdge).toEqual({ hours: 0.067, wetBulbHours: 0.067, dryBulbHours: 0, outdoorHours: 0 });
    expect(day.coilEnergyWh).toEqual({ total: 3600, sensible: 2400, latent: 1200 });

    let saved = model;
    for (const command of stagedUnitCommands(model, { status: "succeeded", engineVersion: "26.1.0", watchedElementIds, stagedUnits: result! }, { ranAt: "2026-01-01T00:00:00.000Z" })) {
      const next = withUpgradePolicy(() => true, () => executeCommand(saved, command));
      if (!next.ok) throw new Error(JSON.stringify(next));
      saved = next.model;
    }
    const [unit] = elementsOfKind(saved.elements, "part").filter((p) => p.mark === STAGED_UNIT);
    const read = savedStagedRun(saved, unit!.id);
    expect(read.days.map((d) => [d.designDay, d.hours.length, Object.keys(d.rooms).length])).toEqual([["SUMMER", 24, 2], ["WINTER", 24, 2]]);
    expect(read.days[0]!.values).toMatchObject({ hours_cooling_stage_1: 0.267, stage_1_starts: 2, stage_2_shortest_off: null, hours_outdoor_air_short: 1, hours_held_at_table_edge: 0.067 });
    expect(read.days[0]!.hours[0]).toMatchObject({ hour: 1, minutes_cooling_stage_1: 16, minutes_cooling_stage_2: 4, minutes_fan_only: 40 });
    expect(read.reasons).toEqual([expect.stringMatching(/made no whole run/)]);
    expect(read.notes[1]).toContain("compressor minimum run 240 s");
    expect(read.notes[2]).toMatch(/^Each room holds 3 times the heat of its air \(assumed: .*\) and 10 times the moisture of its air \(assumed: /);
    for (const room of Object.values(read.days[0]!.rooms)) expect(room).toMatchObject({ heat_capacitance: 3, moisture_capacitance: 10 });
    for (const [show, ids] of [["modes", ["minutes_cooling", "minutes_fan_only"]], ["temperature", ["temperature"]], ["humidity", ["relative_humidity"]]] as const) {
      expect(withModelStatePacks(saved, () => evaluateFigure(saved, { kind: "chart", chart: STAGED_UNIT_CHART_ID, params: { unit: unit!.id, show } }))).toMatchObject({ series: ids.map((id) => ({ id })) });
    }
    expect(withModelStatePacks(model, () => evaluateFigure(model, { kind: "chart", chart: STAGED_UNIT_CHART_ID, params: { unit: unit!.id } }))).toMatchObject({ reason: expect.stringMatching(/No staged run is saved for RTU-S1/) });
    expect(savedStagedRun(withSettings(saved, { "cooling.minimum_on": "180" }), unit!.id).status).toBe("out_of_date");
    // A run that returned no time series says so.
    expect(readStagedUnitsResult(stagedUnits, "")).toMatchObject({ units: [], notes: [expect.stringMatching(/no time series/)] });
  });
});
