/**
 * @jest-environment node
 *
 * CO2 and outdoor airflow control in EnergyPlus 26.1, by running it. The
 * co2-outdoor-air-control example's unit serves a gym and an office:
 *
 * - room and return CO2 settle where a hand mass balance puts them, on a coil
 *   that carries CO2 and on the published-table coil that loses it;
 * - the return sensor's reset is followed with few, some and many people;
 * - free cooling, exhaust and the outdoor air fraction limit win over it;
 * - the gym sits above what the return sensor reads;
 * - two-step, room sensor, occupancy and indoor air quality controls each do
 *   what they say, and a contaminant besides CO2 is carried.
 *
 * Needs the EnergyPlus binary, as energyplus-smoke.test.ts does.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, RECORDED_CO2_DAY, RECORDED_CO2_UNITS, SHOWCASE_CO2_RUN } from "@permitzip/bim-first-party/seed";
import { asElementId, evaluateFigure, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import {
  compileModelToEpJson, readVentilationResult, runSeries, savedVentilation, UNIT_VENTILATION_CHART_ID,
  type UnitVentilationControlInput, type VentilationResult, type VentilationRunOptions, type VentilationUnitResult,
} from "@permitzip/bim-pack-thermal";
import { KIT_EXAMPLE_SOURCES, RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { runExample } from "../src/examples";
import { createEnergyPlusAnalysisHandler } from "../src/scripts/analysis-runner";
import { withBothEz, withSecondUnit } from "./co2-control-models";

const REPO_ROOT = resolve(__dirname, "../../..");
const REQUIRED = process.env.MUTINYBIM_ENERGYPLUS === "required";
const BIN = process.env.MUTINYBIM_ENERGYPLUS_BIN || "energyplus";
const version = spawnSync(BIN, ["--version"], { encoding: "utf8" });
const ready = version.status === 0 && /EnergyPlus, Version 26\.1/.test(version.stdout);

type Doc = Record<string, Record<string, Record<string, unknown>>>;
const OUTDOOR = 420;
const UNIT = "RTU-G1";
/** CO2 from the example's gym and office people at EnergyPlus's default, m³/s each: watts × 3.82e-8. */
const PER_WATT = 3.82e-8;
const RESET: UnitVentilationControlInput = { control: "return_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumM3PerS: 0.18, maximumM3PerS: 0.4 };

describe("energyplus-ventilation", () => {
  (REQUIRED && !ready ? it : it.skip)("EnergyPlus 26.1 was required here, but the binary isn't there", () => {
    throw new Error(`MUTINYBIM_ENERGYPLUS=required, but ${BIN} --version did not report EnergyPlus 26.1.`);
  });

  (ready ? describe : describe.skip)("with EnergyPlus 26.1", () => {
    let runner: LocalScriptRunner | undefined;
    let dir = "";
    let model: ModelState;
    let tables: ModelState;
    beforeAll(async () => {
      installFirstPartyAddOns();
      runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: RUNNER_CONTRACT });
      dir = mkdtempSync(join(tmpdir(), "energyplus-ventilation-"));
      model = (await runExample(KIT_EXAMPLE_SOURCES["co2-outdoor-air-control"] ?? "", { repoRoot: REPO_ROOT, modelId: "co2-control", runner })).model;
      tables = (await runExample(KIT_EXAMPLE_SOURCES["rtu-real-performance"] ?? "", { repoRoot: REPO_ROOT, modelId: "co2-tables", runner })).model;
    }, 300_000);
    afterAll(() => {
      runner?.dispose();
      rmSync(dir, { recursive: true, force: true });
    });

    interface Ran { readonly result: VentilationResult; readonly doc: Doc; readonly mean: (key: RegExp, variable: string, day?: RegExp) => number }
    /** People at one share of full all day, so the day ends in a steady state. No infiltration, so all outdoor air is the unit's. */
    const share = (value: number | readonly number[]) => (doc: Doc): void => {
      const values = typeof value === "number" ? undefined : value;
      Object.values(doc.People ?? {}).forEach((p, i) => {
        const name = `Test_Share_${i}`;
        doc["Schedule:Constant"] = { ...doc["Schedule:Constant"], [name]: { schedule_type_limits_name: "Fraction", hourly_value: values ? values[i] : value } };
        p.number_of_people_schedule_name = name;
      });
    };
    const noEconomizer = (doc: Doc): void => {
      for (const c of Object.values(doc["Controller:OutdoorAir"] ?? {})) c.economizer_control_type = "NoEconomizer";
    };
    let count = 0;
    const simulate = (from: ModelState, ventilation: Partial<VentilationRunOptions> & { readonly control: UnitVentilationControlInput; readonly mark?: string }, changes: readonly ((doc: Doc) => void)[] = []): Ran => {
      const { control, mark = UNIT, units, ...options } = ventilation;
      const compiled = compileModelToEpJson(from, { hvacMode: "auto", infiltrationAch: 0, ventilation: { outdoorCo2Ppm: OUTDOOR, co2LimitPpm: 1000, ...options, units: { ...units, [mark]: control } } });
      const doc = structuredClone(compiled.epJson) as Doc;
      for (const change of changes) change(doc);
      const watch = [...compiled.zoneNameToSpaceId.keys()].flatMap((z) => [[z, "Zone Mean Air Temperature"], [z, "Zone Mean Air Humidity Ratio"]]);
      const [controller] = Object.values(doc["Controller:OutdoorAir"] ?? {});
      watch.push([String(controller?.actuator_node_name), "System Node Mass Flow Rate"]);
      watch.forEach(([key_value, variable_name], i) => { doc["Output:Variable"]![`Test ${i}`] = { key_value, variable_name, reporting_frequency: "Timestep" }; });
      const name = `run-${(count += 1)}`;
      const input = join(dir, `${name}.epJSON`);
      writeFileSync(input, JSON.stringify(doc));
      const run = spawnSync(BIN, ["--design-day", "-d", join(dir, name), input], { encoding: "utf8", timeout: 300_000 });
      const err = readFileSync(join(dir, name, "eplusout.err"), "utf8");
      expect({ status: run.status, severe: err.split("\n").filter((l) => /\*\* (Severe|\s*Fatal)/.test(l)) }).toEqual({ status: 0, severe: [] });
      const eso = readFileSync(join(dir, name, "eplusout.eso"), "utf8");
      const series = runSeries(eso);
      if ("problem" in series) throw new Error(series.problem);
      const result = readVentilationResult(compiled.ventilation, eso);
      if (!result) throw new Error("no ventilation result");
      /** The last hour of a design day. */
      const mean = (key: RegExp, variable: string, day = /^SUMMER/i): number => {
        const [full] = [...new Set(watch.filter(([k, v]) => key.test(k ?? "") && v === variable).map(([k]) => k ?? ""))];
        const got = series.get(full ?? "", variable);
        if ("problem" in got) throw new Error(got.problem);
        const at = series.timesteps.flatMap((t, i) => (day.test(t.environment) ? [i] : [])).slice(-12);
        return at.reduce((a, i) => a + (got.values[i] ?? 0), 0) / at.length;
      };
      return { result, doc, mean };
    };
    const summer = (r: VentilationResult): VentilationUnitResult => {
      const unit = r.units.find((u) => /^SUMMER/i.test(u.designDay));
      if (!unit) throw new Error("no summer result");
      return unit;
    };
    const lastHour = (r: VentilationResult) => summer(r).hours.at(-1)!;
    /**
     * The CO2 the return air settles at: outdoor + Σ (people × W × rate × room air density) ÷ outdoor air mass flow.
     * EnergyPlus gives CO2 off as a volume at the room's own air density, so the balance is by mass.
     */
    const byHand = ({ doc, mean }: Ran): number => {
      const people = Object.values(doc.People ?? {});
      const pressure = Number(Object.values(doc["SizingPeriod:DesignDay"] ?? {}).find((d) => d.day_type === "SummerDesignDay")?.barometric_pressure);
      const given = people.reduce((sum, p) => {
        const zone = new RegExp(`^${String(p.zone_or_zonelist_or_space_or_spacelist_name)}$`);
        const [t, w] = [mean(zone, "Zone Mean Air Temperature"), mean(zone, "Zone Mean Air Humidity Ratio")];
        const density = pressure / (287 * (t + 273.15) * (1 + 1.6077687 * w));
        const watts = Number(/(\d+(?:\.\d+)?)W/.exec(String(p.activity_level_schedule_name))?.[1]);
        const at = Number(doc["Schedule:Constant"]?.[String(p.number_of_people_schedule_name)]?.hourly_value);
        return sum + Number(p.number_of_people) * at * watts * PER_WATT * density;
      }, 0);
      return OUTDOOR + (given * 1e6) / mean(/OAInletNode/, "System Node Mass Flow Rate");
    };

    it("settles at the hand mass balance and follows the reset with few, some and many people", () => {
      const seen: number[] = [];
      for (const people of [0.25, 0.6, 1]) {
        const ran = simulate(model, { control: RESET }, [share(people), noEconomizer]);
        const { sensorPpm, outdoorAirM3PerS, targetM3PerS } = lastHour(ran.result);
        const hand = byHand(ran);
        // Within 0.5% of the rise above outdoors.
        expect(Math.abs((sensorPpm ?? 0) - hand) / (hand - OUTDOOR)).toBeLessThan(0.005);
        const open = Math.min(1, Math.max(0, ((sensorPpm ?? 0) - OUTDOOR - 100) / 500));
        expect(outdoorAirM3PerS).toBeCloseTo(0.18 + open * 0.22, 3);
        expect(outdoorAirM3PerS).toBeCloseTo(targetM3PerS ?? 0, 4);
        seen.push(outdoorAirM3PerS);
      }
      expect(seen[0]).toBeLessThan(seen[1]!);
      expect(seen[1]).toBeLessThan(seen[2]!);
    }, 300_000);

    it("settles at the same balance on published capacity tables, whose EnergyPlus coil loses CO2", () => {
      const control = { ...RESET, minimumM3PerS: 0.08 };
      const ran = simulate(tables, { mark: "RTU-C1", control }, [share(1), noEconomizer]);
      expect(Object.keys(ran.doc["Coil:Cooling:DX"] ?? {})).toHaveLength(1);
      const { sensorPpm } = lastHour(ran.result);
      const hand = byHand(ran);
      expect(Math.abs((sensorPpm ?? 0) - hand) / (hand - OUTDOOR)).toBeLessThan(0.01);
      expect(ran.result.notes.join(" ")).toMatch(/loses CO2 across this unit's coil/);
      // Without the correction EnergyPlus reads below outdoors, and the result says so instead of printing it.
      const raw = simulate(tables, { mark: "RTU-C1", control }, [share(0), noEconomizer, (doc) => { delete doc["ZoneContaminantSourceAndSink:CarbonDioxide"]; for (const [name, p] of Object.entries(doc["EnergyManagementSystem:Program"] ?? {})) if (/CoilCorrection/.test(name)) p.lines = [{ program_line: "SET Unused = 0" }]; }]);
      expect(raw.result.rooms.every((r) => r.co2 === null && /less CO2 in .* than outdoors/.test(r.reason ?? ""))).toBe(true);
    }, 300_000);

    it("lets free cooling, exhaust and the outdoor air fraction limit win over the CO2 minimum", () => {
      const mild = simulate(model, { control: RESET }, [share(0.25), (doc) => {
        const days = doc["SizingPeriod:DesignDay"] ?? {};
        for (const d of Object.values(days)) if (d.day_type === "SummerDesignDay") Object.assign(d, { maximum_dry_bulb_temperature: 14, daily_dry_bulb_temperature_range: 2, wetbulb_or_dewpoint_at_maximum_dry_bulb: 9 });
      }]);
      const cooled = summer(mild.result);
      expect(cooled.hoursSetBy.freeCooling).toBeGreaterThan(1);
      expect(cooled.hours.some((h) => h.outdoorAirM3PerS > (h.targetM3PerS ?? 0) * 1.3)).toBe(true);
      // Free cooling only ever adds to what CO2 asks for.
      expect(cooled.hours.every((h) => h.outdoorAirM3PerS > (h.targetM3PerS ?? 0) * 0.999)).toBe(true);

      const exhausted = simulate(model, { control: RESET }, [share(0), noEconomizer, (doc) => {
        const [connection] = Object.values(doc["ZoneHVAC:EquipmentConnections"] ?? {});
        if (!connection) throw new Error("no zone equipment");
        connection.zone_air_exhaust_node_or_nodelist_name = "Test_ExhaustIn";
        const list = doc["ZoneHVAC:EquipmentList"]?.[String(connection.zone_conditioning_equipment_list_name)];
        (list?.equipment as unknown[]).push({ zone_equipment_object_type: "Fan:ZoneExhaust", zone_equipment_name: "Test_Exhaust", zone_equipment_cooling_sequence: 2, zone_equipment_heating_or_no_load_sequence: 2 });
        doc["Fan:ZoneExhaust"] = { Test_Exhaust: { air_inlet_node_name: "Test_ExhaustIn", air_outlet_node_name: "Test_ExhaustOut", maximum_flow_rate: 0.3, pressure_rise: 100, fan_total_efficiency: 0.5, system_availability_manager_coupling_mode: "Decoupled" } };
      }]);
      expect(lastHour(exhausted.result).targetM3PerS).toBeCloseTo(0.18, 4);
      expect(lastHour(exhausted.result).outdoorAirM3PerS).toBeCloseTo(0.3, 2);
      expect(summer(exhausted.result).hoursSetBy.exhaust).toBeGreaterThan(23);

      const limited = simulate(model, { control: RESET }, [share(1), noEconomizer, (doc) => {
        doc["Schedule:Constant"] = { ...doc["Schedule:Constant"], Test_MostOutdoorAir: { schedule_type_limits_name: "Fraction", hourly_value: 0.2 } };
        for (const c of Object.values(doc["Controller:OutdoorAir"] ?? {})) c.maximum_fraction_of_outdoor_air_schedule_name = "Test_MostOutdoorAir";
      }]);
      expect(lastHour(limited.result).targetM3PerS).toBeGreaterThan(0.3);
      expect(lastHour(limited.result).outdoorAirM3PerS).toBeLessThan(0.2);
      // Short of what the people need, and reported.
      expect(summer(limited.result).required?.hoursShort).toBeGreaterThan(20);
    }, 300_000);

    it("shows the gym above what the return sensor reads, and a room sensor reading the gym", () => {
      const inReturn = summer(simulate(model, { control: RESET }, [share([1, 0.25]), noEconomizer]).result);
      expect(inReturn.sensor).toMatchObject({ place: "return", worstRoom: "G101 Gym" });
      expect(inReturn.sensor!.worstRoomPpm - inReturn.sensor!.readingPpm).toBeGreaterThan(25);

      const gym = Object.values(model.elements).find((e) => e.kind === "space" && e.number === "G101");
      const unit = Object.values(model.elements).find((e) => e.kind === "part" && e.mark === UNIT);
      if (gym?.kind !== "space" || !gym.levelId || unit?.kind !== "part") throw new Error("the example has no gym or unit");
      const sensor = { sections: [{ id: "room", name: "Room sensor", role: "sensor", order: 0, params: { sensor_kind: "co2" } }] };
      const type = model.elements[unit.typeId];
      if (type?.kind !== "part_type") throw new Error("the unit has no type");
      const placed: ModelState = {
        ...model,
        elements: {
          ...model.elements,
          [asElementId("test-co2-type")]: { ...type, id: asElementId("test-co2-type"), definition: { ...type.definition, familyName: "Room CO2 sensor", connectors: [], sectionLinks: [], typeParams: [], typeValues: {}, ...sensor } },
          [asElementId("test-co2")]: { ...unit, id: asElementId("test-co2"), typeId: asElementId("test-co2-type"), mark: "ZS-1", levelId: gym.levelId, position: { ...unit.position, x: unit.position.x + 3000, y: unit.position.y + 1500 }, values: { space_id: gym.id } },
        },
      };
      const inRoom = simulate(placed, { control: { ...RESET, control: "room_co2" } }, [share([1, 0.25]), noEconomizer]);
      const hour = lastHour(inRoom.result);
      expect(summer(inRoom.result).sensor?.place).toBe("rooms");
      expect(hour.sensorPpm).toBeCloseTo(hour.worstRoomPpm ?? 0, 1);
      expect(hour.outdoorAirM3PerS).toBeGreaterThan(inReturn.hours.at(-1)!.outdoorAirM3PerS);
    }, 300_000);

    it("steps between two airflows on a setpoint and release, and follows the people scheduled", () => {
      const steps = simulate(model, { control: { control: "return_co2", setpointPpm: 700, releasePpm: 600, minimumM3PerS: 0.18, maximumM3PerS: 0.4 } }, [share(0.6), noEconomizer]);
      const targets = summer(steps.result).hours.map((h) => h.targetM3PerS ?? 0);
      expect(Math.min(...targets)).toBeGreaterThanOrEqual(0.18);
      expect(Math.max(...targets)).toBeLessThanOrEqual(0.4);

      for (const people of [0, 0.5, 1]) {
        const unit = summer(simulate(model, { control: { control: "occupancy_schedule", maximumM3PerS: 0.6 } }, [share(people), noEconomizer]).result);
        const hour = unit.hours.at(-1)!;
        expect(hour.outdoorAirM3PerS).toBeCloseTo(hour.requiredM3PerS ?? 0, 3);
        expect(unit.required?.hoursShort).toBe(0);
      }
    }, 300_000);

    it("brings in what a room's Ez for cool and for warm air each need, and splits a room two units share", () => {
      const control: UnitVentilationControlInput = { control: "occupancy_schedule", maximumM3PerS: 0.6 };
      const byDay = (r: VentilationResult, mark: string, day: RegExp): VentilationUnitResult => {
        const unit = r.units.find((u) => u.equipmentMark === mark && day.test(u.designDay));
        if (!unit) throw new Error(`no result for ${mark}`);
        return unit;
      };
      const [plain, both] = [model, withBothEz(model, 1, 0.8)].map((from) => simulate(from, { control }, [share(0.5), noEconomizer]).result);
      if (!plain || !both) throw new Error("no result");
      for (const day of [/^SUMMER/i, /^WINTER/i]) {
        for (const h of byDay(both, UNIT, day).hours) expect(h.outdoorAirM3PerS).toBeCloseTo(h.requiredM3PerS ?? 0, 3);
        expect(byDay(both, UNIT, day).required?.hoursShort).toBe(0);
      }
      // Cool air on the cooling day: no more than at Ez 1.0. Warm air on the heating day: 1 / 0.8 = 1.25 times as much.
      const last = (r: VentilationResult, day: RegExp, mark = UNIT): number => byDay(r, mark, day).hours.at(-1)?.outdoorAirM3PerS ?? 0;
      expect(last(both, /^SUMMER/i)).toBeCloseTo(last(plain, /^SUMMER/i), 5);
      expect(last(both, /^WINTER/i) / last(plain, /^WINTER/i)).toBeCloseTo(1.25, 3);

      const two = simulate(withSecondUnit(model, 550), { control, units: { "RTU-G2": control } }, [share(0.5), noEconomizer]).result;
      expect(last(two, /^SUMMER/i) + last(two, /^SUMMER/i, "RTU-G2")).toBeCloseTo(last(plain, /^SUMMER/i), 4);
      for (const mark of [UNIT, "RTU-G2"]) expect(byDay(two, mark, /^SUMMER/i).required?.hoursShort).toBe(0);
    }, 300_000);

    it("holds CO2, then another contaminant, at a setpoint with the indoor air quality procedure", () => {
      const co2 = simulate(model, { control: { control: "iaq_co2", setpointPpm: 900, minimumM3PerS: 0.18, maximumM3PerS: 0.9 } }, [share(1), noEconomizer]);
      const gym = co2.result.rooms.find((r) => r.label === "G101 Gym" && /^SUMMER/i.test(r.designDay));
      expect(gym?.hours.at(-1)?.co2Ppm).toBeLessThan(930);
      expect(lastHour(co2.result).outdoorAirM3PerS).toBeGreaterThan(0.18);

      // Each room's source is in proportion to its supply air (1,650 and 350 of 2,000 cfm), so one airflow holds both.
      const rooms = co2.result.rooms.filter((r) => /^SUMMER/i.test(r.designDay)).map((r) => ({ spaceId: String(r.spaceId), generationM3PerS: 4e-8 * (r.label === "G101 Gym" ? 0.825 : 0.175) }));
      const contaminant = { name: "Test contaminant", outdoorPpm: 0.01, limitPpm: 0.2, rooms };
      const other = simulate(model, { contaminant, control: { control: "iaq_contaminant", contaminantSetpointPpm: 0.15, minimumM3PerS: 0.16, maximumM3PerS: 0.9 } }, [share(0), noEconomizer]);
      const levels = other.result.rooms.filter((r) => /^SUMMER/i.test(r.designDay)).map((r) => r.hours.at(-1)?.contaminantPpm ?? 0);
      for (const level of levels) expect(Math.abs(level - 0.15)).toBeLessThan(0.0075);
      expect(other.result.rooms.every((r) => r.contaminant?.hoursAboveLimit === 0)).toBe(true);
    }, 300_000);

    it("runs two IAQ loops controlling different contaminants in the shared gym", () => {
      const shared = withSecondUnit(model, 550);
      const gym = Object.values(shared.elements).find((e) => e.kind === "space" && e.number === "G101");
      if (!gym) throw new Error("the shared gym isn't there");
      const contaminant = { name: "Tracer", outdoorPpm: 0, rooms: [{ spaceId: gym.id, generationM3PerS: 4e-8 }] };
      const { result } = simulate(shared, {
        contaminant, control: { control: "iaq_co2", setpointPpm: 900, maximumM3PerS: 0.9 },
        units: { "RTU-G2": { control: "iaq_contaminant", contaminantSetpointPpm: 0.15, maximumM3PerS: 0.9 } },
      }, [share(0.5), noEconomizer]);
      const last = result.rooms.find((r) => r.spaceId === gym.id && /^SUMMER/i.test(r.designDay))?.hours.at(-1);
      expect(last?.co2Ppm).toBeLessThan(930);
      expect(last?.contaminantPpm).toBeLessThan(0.16);
    }, 300_000);

    it("matches the Showcase's recorded CO2 run to a fresh one", () => {
      const showcase = createShowcaseDemoModel("energyplus-ventilation-recorded");
      const compiled = compileModelToEpJson(showcase, { hvacMode: "auto", ventilation: SHOWCASE_CO2_RUN });
      const input = join(dir, "showcase.epJSON");
      writeFileSync(input, compiled.jsonText);
      const run = spawnSync(BIN, ["--design-day", "-d", join(dir, "showcase"), input], { encoding: "utf8", timeout: 300_000 });
      expect(run.status).toBe(0);
      expect(readFileSync(join(dir, "showcase", "eplusout.err"), "utf8")).toMatch(/Completed Successfully-- \d+ Warning; 0 Severe Errors/);
      const result = readVentilationResult(compiled.ventilation, readFileSync(join(dir, "showcase", "eplusout.eso"), "utf8"));
      if (!result) throw new Error("no ventilation result");
      expect(result.rooms.filter((r) => r.reason)).toEqual([]);
      const onUnits = new Set(compiled.ventilation?.units.filter((u) => RECORDED_CO2_UNITS.includes(u.equipmentMark)).flatMap((u) => u.rooms.map((r) => r.spaceId)));
      const day = (name: string): boolean => name.startsWith(`${RECORDED_CO2_DAY} - `);
      const units = RECORDED_CO2_UNITS.flatMap((mark) => result.units.filter((u) => u.equipmentMark === mark && day(u.designDay)));
      const rooms = result.rooms.filter((r) => onUnits.has(r.spaceId) && day(r.designDay));
      if (process.env.RECORD_SHOWCASE_ENERGY === "1") {
        const { outdoorCo2Ppm, co2LimitPpm, peopleCo2M3PerSPerW, timestepsPerHour } = result;
        const list = (name: string, rows: readonly { readonly hours: readonly unknown[] }[]): string =>
          `  ${name}: [\n${rows.map(({ hours, ...rest }) => `    {\n      ...${JSON.stringify(rest)},\n      hours: [\n${hours.map((h) => `        ${JSON.stringify(h)},\n`).join("")}      ],\n    },\n`).join("")}  ],\n`;
        writeFileSync(
          join(REPO_ROOT, "packages/bim-first-party/src/seed/showcase-co2-control.recorded.ts"),
          `// SPDX-License-Identifier: Apache-2.0\n// Recorded from a real EnergyPlus run of the Showcase by the energyplus-ventilation test. Don't edit it by hand.\nexport const RECORDED_CO2_CONTROL = {\n  engineVersion: "26.1.0",\n  ranAt: "${new Date().toISOString()}",\n  ...${JSON.stringify({ outdoorCo2Ppm, co2LimitPpm, peopleCo2M3PerSPerW, timestepsPerHour })},\n${list("units", units)}${list("rooms", rooms)}  notes: ${JSON.stringify(result.notes)},\n} as const;\n`,
        );
        return;
      }
      for (const [id, fresh] of [...units.map((u) => [u.equipmentId, u] as const), ...rooms.map((r) => [r.spaceId, r] as const)]) {
        const saved = savedVentilation(showcase, id);
        expect(saved.status).toBe("current");
        const [was] = saved.days;
        fresh.hours.forEach((h, i) => {
          const [now, then] = "co2Ppm" in h ? [h.co2Ppm, was?.hours[i]?.co2] : [h.sensorPpm, was?.hours[i]?.sensor];
          expect(Math.abs((now ?? 0) - (then ?? -1))).toBeLessThan((now ?? 0) * 0.03);
        });
      }
    }, 600_000);

    it("runs through the analysis host and worker, saves the result, charts it, and refuses what it can't simulate", async () => {
      const handler = createEnergyPlusAnalysisHandler({
        workerUrl: "https://thermal-worker.example.test",
        // What the thermal worker answers for a design-day run.
        fetchImpl: (_url, init) => {
          const { epJson } = JSON.parse(String(init?.body)) as { epJson: unknown };
          const [text, out] = [JSON.stringify(epJson), join(dir, "worker")];
          writeFileSync(join(dir, "worker.epJSON"), text);
          const run = spawnSync(BIN, ["--design-day", "-d", out, join(dir, "worker.epJSON")], { encoding: "utf8", timeout: 300_000 });
          const answer = {
            ok: run.status === 0, status: run.status === 0 ? "succeeded" : "failed", engine: "energyplus_native", engineVersion: "26.1.0", runMode: "design_day", durationMs: 1, warnings: [], exitCode: run.status,
            inputDigest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
            tabularCsv: readFileSync(join(out, "eplustbl.csv"), "utf8"), variablesEso: readFileSync(join(out, "eplusout.eso"), "utf8"), errText: readFileSync(join(out, "eplusout.err"), "utf8"),
          };
          return Promise.resolve(new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }));
        },
      });
      const analyze = (ventilation: VentilationRunOptions, from = model) => handler.execute({ extra: undefined, projectId: "p", model: from, dryRun: false, request: { engine: "energyplus_native", options: { hvacMode: "auto", ventilation }, writeback: true } });
      const done = await analyze({ outdoorCo2Ppm: OUTDOOR, co2LimitPpm: 1000 });
      expect(done).toMatchObject({ status: "completed", summary: { ventilation: { timestepsPerHour: 12 } } });
      let saved = model;
      for (const command of done.writebackCommands ?? []) {
        const next = withUpgradePolicy(() => true, () => executeCommand(saved, command));
        if (!next.ok) throw new Error(JSON.stringify(next));
        saved = next.model;
      }
      const unit = Object.values(saved.elements).find((e) => e.kind === "part" && e.mark === UNIT)!;
      const read = savedVentilation(saved, unit.id);
      expect(read.status).toBe("current");
      expect(read.days.map((d) => [d.designDay, d.hours.length])).toEqual([["SUMMER", 24], ["WINTER", 24]]);
      const chart = withModelStatePacks(saved, () => evaluateFigure(saved, { kind: "chart", chart: UNIT_VENTILATION_CHART_ID, params: { unit: unit.id, show: "co2" } }));
      expect(chart).toMatchObject({ series: [{ id: "worst_room" }, { id: "sensor" }] });

      const refused = await analyze({ outdoorCo2Ppm: OUTDOOR, units: { [UNIT]: { control: "room_co2", lowDifferencePpm: 100, highDifferencePpm: 600, minimumM3PerS: 0.18 } } });
      expect(refused).toMatchObject({ status: "failed", error: expect.stringMatching(/follows room CO2 sensors, but none is placed/) });
      const notTables = await analyze({ outdoorCo2Ppm: OUTDOOR, units: { "RTU-C1": { control: "iaq_co2", setpointPpm: 900 } } }, tables);
      expect(notTables).toMatchObject({ status: "failed", error: expect.stringMatching(/published capacity tables/) });
    }, 300_000);
  });
});
