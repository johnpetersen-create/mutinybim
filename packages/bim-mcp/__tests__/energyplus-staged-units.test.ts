/**
 * @jest-environment node
 *
 * A packaged unit run in whole stages in EnergyPlus 26.1, by running it. The
 * staged-unit-run example's unit serves a meeting room and an office, with an
 * exhausted restroom beside them that gets no supply air, on four
 * design days (humid, summer, cool and dry, winter):
 *
 * - every mode runs, at its stage's airflow and the stated outdoor airflow;
 * - at every minute the coil takes out what the published table gives at the
 *   air entering it, checked by hand against the air it lets out;
 * - water balances in the control room and across the mixing box;
 * - no compressor runs or rests for less than its minimum time;
 * - each mode starts and stops on the settings of the sequence of operation;
 * - a unit that publishes drying only at stage 2 dries with both compressors on a cooling call;
 * - a room that holds more heat and moisture swings less, and the coil takes out about the same;
 * - an ordinary run of the same rooms carries about the same load, and dries less;
 * - a schedule, a blow-through unit and a cooling-only unit each run as they should.
 *
 * Needs the EnergyPlus binary, as energyplus-smoke.test.ts does.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, RECORDED_STAGED_MARK, RECORDED_STAGED_UNIT, stagedNightOffTrial } from "@permitzip/bim-first-party/seed";
import { elementsOfKind, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, readStagedState, readStagedUnitsResult, runSeries, savedStagedRun, stagedModeId, type EpJsonCompileOptions, type StagedUnitResult } from "@permitzip/bim-pack-thermal";
import { KIT_EXAMPLE_SOURCES, RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { runExample } from "../src/examples";
import { createEnergyPlusAnalysisHandler } from "../src/scripts/analysis-runner";
import { dayOf, driesAtStage2, STAGED_UNIT, withRoomSensor, withSettings, withType } from "./staged-unit-models";

const REPO_ROOT = resolve(__dirname, "../../..");
const REQUIRED = process.env.MUTINYBIM_ENERGYPLUS === "required";
const BIN = process.env.MUTINYBIM_ENERGYPLUS_BIN || "energyplus";
const version = spawnSync(BIN, ["--version"], { encoding: "utf8" });
const ready = version.status === 0 && /EnergyPlus, Version 26\.1/.test(version.stdout);

type Doc = Record<string, Record<string, Record<string, unknown>>>;
const CFM = 0.0004719474432;
const BTUH = 0.29307107;
const F = (c: number): number => c * 1.8 + 32;
/** Moist air enthalpy, J/kg, as EnergyPlus has it. */
const enthalpy = (t: number, w: number): number => 1004.84 * t + w * (2500940 + 1858.95 * t);

/** Thermodynamic wet bulb by bisection: where saturated air has the enthalpy of this air with the water it would take up. */
function wetBulb(t: number, w: number, pressure: number): number {
  const saturated = (x: number): number => {
    const k = x + 273.15;
    const ps = Math.exp(-5800.2206 / k + 1.3914993 - 0.048640239 * k + 4.1764768e-5 * k ** 2 - 1.4452093e-8 * k ** 3 + 6.5459673 * Math.log(k));
    return (0.621945 * ps) / (pressure - ps);
  };
  let [lo, hi] = [-20, t];
  for (let n = 0; n < 60; n += 1) {
    const x = (lo + hi) / 2;
    const ws = ((2501 - 2.326 * x) * saturated(x) - 1.006 * (t - x)) / (2501 + 1.86 * t - 4.186 * x);
    if (ws < w) lo = x;
    else hi = x;
  }
  return (lo + hi) / 2;
}

/** One value of a published table by straight lines between its printed cells, or null next to a cell it doesn't print. */
interface Table { readonly axes: readonly { readonly values: readonly number[] }[]; readonly values: readonly (number | null)[] }
function byHand(table: Table, at: readonly number[]): number | null {
  const from = (axis: number, index: number): number | null => {
    const [a, x] = [table.axes[axis], at[axis]];
    if (!a || x === undefined) return table.values[index] ?? null;
    const hi = a.values.findIndex((v) => v >= x);
    if (hi < 0 || (hi === 0 && a.values[0] !== x)) return null;
    const lo = Math.max(0, hi - 1);
    const [left, right] = [from(axis + 1, index * a.values.length + lo), from(axis + 1, index * a.values.length + hi)];
    const span = (a.values[hi] ?? 0) - (a.values[lo] ?? 0);
    if (left === null || right === null) return null;
    return span === 0 ? right : left + ((right - left) * (x - (a.values[lo] ?? 0))) / span;
  };
  return from(0, 0);
}

describe("energyplus-staged-units", () => {
  (REQUIRED && !ready ? it : it.skip)("EnergyPlus 26.1 was required here, but the binary isn't there", () => {
    throw new Error(`MUTINYBIM_ENERGYPLUS=required, but ${BIN} --version did not report EnergyPlus 26.1.`);
  });

  (ready ? describe : describe.skip)("with EnergyPlus 26.1", () => {
    let runner: LocalScriptRunner | undefined;
    let dir = "";
    let model: ModelState;
    let main: Ran;
    let count = 0;
    const example = (edit: (source: string) => string = (s) => s) => {
      if (!runner) throw new Error("no runner");
      return runExample(edit(KIT_EXAMPLE_SOURCES["staged-unit-run"] ?? ""), { repoRoot: REPO_ROOT, modelId: `staged-${(count += 1)}`, runner }).then((r) => r.model);
    };

    interface Ran {
      readonly units: readonly StagedUnitResult[];
      /** The unit's rooms and their zones in the run. */
      readonly rooms: NonNullable<ReturnType<typeof compileModelToEpJson>["stagedUnits"]>["units"][number]["rooms"];
      readonly doc: Doc;
      readonly seconds: number;
      readonly bytes: number;
      /** The steps of a day whose name starts so. */
      readonly steps: (day: string) => readonly number[];
      /** A value at a step. */
      readonly at: (key: string, variable: string, step: number) => number;
      readonly mode: (step: number) => string;
    }
    /** Bare air changes fastest, so a day of it reaches every mode and every minimum time. */
    const BARE_AIR = { heat: 1, moisture: 1, source: "bare air, to reach every mode" };
    /** What a run assumes when none is stated. */
    const FURNISHED = { heat: 3, moisture: 10, source: "the least published for furnished rooms" };
    /** No infiltration, so all outdoor air is the unit's. */
    const simulate = (from: ModelState, options: Partial<EpJsonCompileOptions> = {}, watch: (doc: Doc, zones: readonly string[]) => readonly (readonly [string, string])[] = () => [], cycles = false): Ran => {
      const compiled = compileModelToEpJson(from, { hvacMode: "auto", infiltrationAch: 0, stagedUnits: [STAGED_UNIT], roomCapacitance: BARE_AIR, ...options });
      const doc = structuredClone(compiled.epJson) as unknown as Doc;
      watch(doc, [...compiled.zoneNameToSpaceId.keys()]).forEach(([key_value, variable_name], i) => { doc["Output:Variable"] = { ...doc["Output:Variable"], [`Test ${i}`]: { key_value, variable_name, reporting_frequency: "Timestep" } }; });
      const name = `run-${(count += 1)}`;
      const input = join(dir, `${name}.epJSON`);
      writeFileSync(input, JSON.stringify(doc));
      const began = Date.now();
      const run = spawnSync(BIN, ["--design-day", "-d", join(dir, name), input], { encoding: "utf8", timeout: 300_000, maxBuffer: 64 * 1024 * 1024 });
      const seconds = (Date.now() - began) / 1000;
      const err = readFileSync(join(dir, name, "eplusout.err"), "utf8");
      // A unit that cycles all night need not start at the same minute each day, so its warm-up can miss EnergyPlus's 0.4 °C by a little, however long.
      const missed = [...err.matchAll(/(?:Max|Min) Temp Comparison = (\S+) vs .* - Fail Convergence/g)].map((m) => Number(m[1]));
      for (const by of missed) expect(by).toBeLessThan(cycles ? 0.6 : 0.4);
      expect(err).not.toMatch(/Load Comparison = .* - Fail Convergence/);
      expect({ status: run.status, severe: err.split("\n").filter((l) => /\*\* (Severe|\s*Fatal)/.test(l) && !(cycles && missed.length > 0 && l.includes("CheckWarmupConvergence"))) }).toEqual({ status: 0, severe: [] });
      const eso = readFileSync(join(dir, name, "eplusout.eso"), "utf8");
      const series = runSeries(eso);
      if ("problem" in series) throw new Error(series.problem);
      const read = new Map<string, Float64Array>();
      const at = (key: string, variable: string, step: number): number => {
        const id = `${key}|${variable}`;
        let values = read.get(id);
        if (!values) {
          const got = series.get(key, variable);
          if ("problem" in got) throw new Error(got.problem);
          read.set(id, (values = got.values));
        }
        return values[step] ?? Number.NaN;
      };
      const [unit] = compiled.stagedUnits?.units ?? [];
      return {
        units: readStagedUnitsResult(compiled.stagedUnits, eso)?.units ?? [], rooms: unit?.rooms ?? [], doc, seconds, bytes: eso.length, at,
        steps: (day) => series.timesteps.flatMap((t, i) => (t.environment.startsWith(day) ? [i] : [])),
        mode: (step) => stagedModeId(readStagedState(at("EMS", unit?.series.state ?? "", step))),
      };
    };
    const coilNodes = (doc: Doc) => {
      const coil = doc["Coil:UserDefined"]?.Staged1_Coil;
      return [String(coil?.air_connection_1_inlet_node_name), String(coil?.air_connection_1_outlet_node_name)] as const;
    };
    const [T, W, M] = ["System Node Temperature", "System Node Humidity Ratio", "System Node Mass Flow Rate"];
    const nodes = (doc: Doc) => {
      const [controller] = Object.values(doc["Controller:OutdoorAir"] ?? {});
      const [into, out] = coilNodes(doc);
      return { into, out, outdoor: String(controller?.actuator_node_name), back: String(controller?.return_air_node_name), mixed: String(controller?.mixed_air_node_name) };
    };
    const watchAll = (doc: Doc, zones: readonly string[]) => {
      const n = nodes(doc);
      const terminals = Object.values(doc["AirTerminal:SingleDuct:ConstantVolume:NoReheat"] ?? {}).map((t) => String(t.air_outlet_node_name));
      return [
        ...[...Object.values(n), ...terminals].flatMap((node) => [T, W, M].map((v) => [node, v] as const)),
        ...zones.flatMap((z) => ["Zone Mean Air Humidity Ratio", "Zone Total Internal Latent Gain Rate"].map((v) => [z, v] as const)),
        ["Environment", "Site Outdoor Air Drybulb Temperature"], ["Environment", "Site Outdoor Air Barometric Pressure"], ["Environment", "Site Outdoor Air Wetbulb Temperature"],
      ] as const;
    };

    beforeAll(async () => {
      installFirstPartyAddOns();
      runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: RUNNER_CONTRACT });
      dir = mkdtempSync(join(tmpdir(), "energyplus-staged-"));
      model = await example();
      main = simulate(model, {}, watchAll);
    }, 300_000);
    afterAll(() => {
      runner?.dispose();
      rmSync(dir, { recursive: true, force: true });
    });

    /** The control room: its zone, its terminal and its volume. */
    const controlRoom = (doc: Doc) => {
      const zone = String(Object.values(doc["EnergyManagementSystem:Sensor"] ?? {}).find((o) => o.output_variable_or_output_meter_name === "Zone Mean Air Temperature")?.output_variable_or_output_meter_index_key_name);
      const [, terminal] = Object.entries(doc["AirTerminal:SingleDuct:ConstantVolume:NoReheat"] ?? {}).find(([name]) => name.includes(zone)) ?? [];
      return { zone, terminal: String(terminal?.air_outlet_node_name), volume: Number(doc.Zone?.[zone]?.volume) };
    };

    const published = (from: ModelState): Record<string, Table> => {
      const type = elementsOfKind(from.elements, "part_type").find((e) => String(e.id) === "example.staged-rtu");
      return (type?.definition.curves ?? {}) as unknown as Record<string, Table>;
    };
    /** Every minute a compressor runs, the coil's total and sensible against the published table read by hand at the stage's airflow, W. */
    const againstTheTable = (ran: Ran, from: ModelState, days: readonly string[], stage1Cfm = 1300) => {
      const n = nodes(ran.doc);
      const seen: Record<string, { minutes: number; totalOff: number; sensibleOff: number; airOff: number; leastSensible: number }> = {};
      for (const i of days.flatMap((day) => ran.steps(day))) {
        const mode = ran.mode(i);
        const [, kind, stage] = /^(.*)_stage_(\d)$/.exec(mode) ?? [];
        if (!stage) continue;
        const [t, w, m] = [ran.at(n.into, T, i), ran.at(n.into, W, i), ran.at(n.into, M, i)];
        const at = [stage === "1" ? stage1Cfm : 1900, F(wetBulb(t, w, ran.at("Environment", "Site Outdoor Air Barometric Pressure", i))), F(t), F(ran.at("Environment", "Site Outdoor Air Drybulb Temperature", i))];
        const [total, sensible] = ["total", "sensible"].map((q) => { const table = published(from)[`${kind}_${q}_capacity_stage_${stage}`]; return table ? byHand(table, at) : null; });
        // Past the table's edge, or next to a cell it doesn't print.
        if (total === null || total === undefined || sensible === null || sensible === undefined) continue;
        const [wT, wS] = [ran.at("EMS", "Staged1_Total_Output", i), ran.at("EMS", "Staged1_Sensible_Output", i)];
        const air = m * (enthalpy(t, w) - enthalpy(ran.at(n.out, T, i), ran.at(n.out, W, i)));
        const x = (seen[mode] ??= { minutes: 0, totalOff: 0, sensibleOff: 0, airOff: 0, leastSensible: Infinity });
        x.minutes += 1;
        x.totalOff = Math.max(x.totalOff, Math.abs(wT - total * BTUH));
        x.sensibleOff = Math.max(x.sensibleOff, Math.abs(wS - sensible * BTUH));
        x.airOff = Math.max(x.airOff, Math.abs(air - wT));
        x.leastSensible = Math.min(x.leastSensible, wS);
      }
      return seen;
    };
    const DAYS = ["HUMID", "SUMMER", "DRY", "WINTER"] as const;
    const spells = (ran: Ran, steps: readonly number[], on: (mode: string) => boolean): readonly { readonly on: boolean; readonly minutes: number }[] => {
      const out: { on: boolean; minutes: number }[] = [];
      for (const i of steps) {
        const now = on(ran.mode(i));
        const last = out.at(-1);
        if (last?.on === now) last.minutes += 1;
        else out.push({ on: now, minutes: 1 });
      }
      // The first and last are cut by the day.
      return out.slice(1, -1);
    };

    it("runs every mode, each at its own airflow and the stated outdoor airflow", () => {
      const density = 101_325 * (1 - 2.25577e-5 * 160 * 0.3048) ** 5.2559 / (287 * 293.15);
      const n = nodes(main.doc);
      const seen = new Map<string, { supply: Set<number>; outdoor: Set<number> }>();
      const cfm = (kgPerS: number): number => Math.round(kgPerS / density / CFM);
      for (const i of DAYS.flatMap((d) => main.steps(d))) {
        const mode = main.mode(i);
        const x = seen.get(mode) ?? { supply: new Set<number>(), outdoor: new Set<number>() };
        seen.set(mode, x);
        x.supply.add(cfm(main.at(n.into, M, i)));
        x.outdoor.add(cfm(main.at(n.outdoor, M, i)));
      }
      expect(Object.fromEntries([...seen].sort().map(([k, v]) => [k, [[...v.supply], [...v.outdoor].sort((a, b) => a - b)]]))).toEqual({
        cooling_stage_1: [[1300], [320, 1300]], cooling_stage_2: [[1900], [320]], fan_only: [[1300], [320]], free_cooling: [[1300], [1300]], heating: [[1900], [320]],
        hot_gas_reheat_stage_1: [[1300], [320]], hot_gas_reheat_stage_2: [[1900], [320]], subcooling_stage_1: [[1300], [320]], subcooling_stage_2: [[1900], [320]],
      });
      for (const day of DAYS) {
        const unit = dayOf(main.units, day);
        expect(Object.values(unit.hoursByMode).reduce((a, h) => a + h, 0)).toBeCloseTo(24, 1);
        expect(unit.outdoorAir?.leastM3PerS).toBeCloseTo(320 * CFM, 5);
        // What the two rooms need for their people and floor area is less than 320 cfm.
        expect(unit.outdoorAir?.needM3PerS).toBeLessThan(320 * CFM);
        expect(unit.outdoorAir?.hoursShort).toBe(0);
        expect(unit.hours).toHaveLength(24);
      }
    });

    it("uses the low fan setting in the actual outdoor air stream without changing heat or high speed", () => {
      const ran = simulate(withType(model, (d) => ({ ...d, typeValues: {
        ...d.typeValues, low_fan_outdoor_cfm: 370, heating_outdoor_cfm: 600, ventilation_control: "fixed", dcv_min_outdoor_low_fan_cfm: 100,
      } })), {}, watchAll);
      const n = nodes(ran.doc);
      const density = 101_325 * (1 - 2.25577e-5 * 160 * 0.3048) ** 5.2559 / (287 * 293.15);
      const seen = new Map<string, Set<number>>();
      for (const i of DAYS.flatMap((d) => ran.steps(d))) {
        const mode = ran.mode(i);
        const values = seen.get(mode) ?? new Set<number>();
        values.add(Math.round(ran.at(n.outdoor, M, i) / density / CFM));
        seen.set(mode, values);
      }
      expect(seen.get("fan_only")).toEqual(new Set([370]));
      expect(seen.get("cooling_stage_1")).toEqual(new Set([370, 1300]));
      expect(seen.get("cooling_stage_2")).toEqual(new Set([320]));
      expect(seen.get("heating")).toEqual(new Set([600]));
      expect(seen.get("free_cooling")).toEqual(new Set([1300]));
    });

    it("delivers 95% supply to the rooms on heat while holding the scheduled outdoor airflow", () => {
      const ran = simulate(withType(model, (d) => ({ ...d, typeValues: {
        ...d.typeValues, heating_supply_cfm: 1805, heating_outdoor_cfm: 600, low_fan_outdoor_cfm: 370,
      } })), {}, watchAll);
      const n = nodes(ran.doc);
      const terminals = Object.values(ran.doc["AirTerminal:SingleDuct:ConstantVolume:NoReheat"] ?? {}).map((t) => String(t.air_outlet_node_name));
      expect(terminals).toHaveLength(2);
      const density = 101_325 * (1 - 2.25577e-5 * 160 * 0.3048) ** 5.2559 / (287 * 293.15);
      const cfm = (kgPerS: number): number => Math.round(kgPerS / density / CFM);
      const steps = DAYS.flatMap((day) => ran.steps(day));
      for (const [mode, supply, outdoor] of [["heating", 1900 * 0.95, 600], ["fan_only", 1300, 370], ["cooling_stage_2", 1900, 320]] as const) {
        const calls = steps.filter((i) => ran.mode(i) === mode);
        expect(calls.length).toBeGreaterThan(0);
        const delivered = calls.map((i) => terminals.reduce((sum, node) => sum + ran.at(node, M, i), 0));
        expect(new Set(delivered.map(cfm))).toEqual(new Set([supply]));
        expect(new Set(calls.map((i) => cfm(ran.at(n.into, M, i))))).toEqual(new Set([supply]));
        expect(new Set(calls.map((i) => cfm(ran.at(n.outdoor, M, i))))).toEqual(new Set([outdoor]));
      }
    });

    it("follows a linked room sensor's room, and brings in the heating outdoor airflow while heating only", () => {
      const ran = simulate(withRoomSensor(withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, heating_outdoor_cfm: 600 } }))), {}, watchAll);
      const { zone } = controlRoom(ran.doc);
      expect(zone).not.toBe(controlRoom(main.doc).zone);
      const n = nodes(ran.doc);
      const outdoor = (mode: string) => new Set(ran.steps("WINTER").filter((i) => ran.mode(i) === mode).map((i) => Math.round(320 * (ran.at(n.outdoor, M, i) / main.at(nodes(main.doc).outdoor, M, main.steps("WINTER")[0] ?? 0)))));
      expect([outdoor("heating"), outdoor("fan_only")]).toEqual([new Set([600]), new Set([320])]);
      // The humidity that starts reheat, and the readings reported, are that room's.
      const humid = ran.steps("HUMID");
      const starts = humid.slice(1).filter((i) => ran.mode(i - 1) === "fan_only" && ran.mode(i).startsWith("hot_gas"));
      expect(starts.length).toBeGreaterThan(0);
      for (const i of starts) expect(ran.at(zone, "Zone Air Relative Humidity", i - 1)).toBeGreaterThanOrEqual(50);
      const [day, first] = [dayOf(ran.units, "HUMID"), humid.slice(0, 60)];
      expect(day.controlRoom).toMatch(/^S101/);
      expect(day.hours[0]?.relativeHumidityPct).toBeCloseTo(first.reduce((a, i) => a + ran.at(zone, "Zone Air Relative Humidity", i), 0) / 60, 1);
      expect(day.hours[0]?.temperatureC).toBeCloseTo(first.reduce((a, i) => a + ran.at(zone, "Zone Mean Air Temperature", i), 0) / 60, 2);
    });

    it("takes out what the published table gives, at every minute, in every mode", () => {
      const seen = againstTheTable(main, model, ["HUMID", "SUMMER", "DRY"]);
      expect(Object.keys(seen).sort()).toEqual(["cooling_stage_1", "cooling_stage_2", "hot_gas_reheat_stage_1", "hot_gas_reheat_stage_2", "subcooling_stage_1", "subcooling_stage_2"]);
      for (const [mode, x] of Object.entries(seen)) {
        // Of 6 to 20 kW. The hand wet bulb is within 0.001 °C of EnergyPlus's.
        expect([mode, x.minutes > 20, x.totalOff < 1, x.sensibleOff < 2, x.airOff < 0.01]).toEqual([mode, true, true, true, true]);
      }
      // Hot gas reheat puts back more sensible heat than it takes out: the air leaves warmer.
      expect(seen.hot_gas_reheat_stage_2!.leastSensible).toBeLessThan(-500);
      expect(seen.cooling_stage_1!.leastSensible).toBeGreaterThan(5000);
    });

    it("gives a stage just under its table the table's lowest airflow, moves its own air, and counts the hours", () => {
      // Stage 1's table is printed from 1,105 cfm, and the unit moves 1,090: 1.4% under.
      const low = withType(model, (d) => ({ ...d, typeValues: { ...d.typeValues, cooling_stage_1_airflow_cfm: 1090 } }));
      const ran = simulate(low, {}, watchAll);
      const seen = againstTheTable(ran, low, ["HUMID", "SUMMER"], 1105);
      const stage1 = Object.entries(seen).filter(([mode]) => mode.endsWith("_1"));
      expect(stage1.map(([mode]) => mode).sort()).toEqual(["cooling_stage_1", "hot_gas_reheat_stage_1", "subcooling_stage_1"]);
      for (const [mode, x] of stage1) expect([mode, x.minutes > 20, x.totalOff < 1, x.sensibleOff < 2, x.airOff < 0.01]).toEqual([mode, true, true, true, true]);
      const [n, was] = [nodes(ran.doc), nodes(main.doc)];
      const flow = (r: Ran, into: string): number => { const i = r.steps("SUMMER").find((step) => r.mode(step) === "cooling_stage_1"); return r.at(into, M, i ?? 0); };
      expect(flow(ran, n.into) / flow(main, was.into)).toBeCloseTo(1090 / 1300, 5);
      const summer = dayOf(ran.units, "SUMMER");
      const hours = Object.entries(summer.hoursByMode).reduce((sum, [mode, h]) => sum + (mode.endsWith("_stage_1") ? h : 0), 0);
      expect(summer.heldAtTableEdge.airflowHours).toBeCloseTo(hours, 2);
      expect(summer.heldAtTableEdge.hours).toBeGreaterThanOrEqual(summer.heldAtTableEdge.airflowHours ?? Infinity);
      expect(dayOf(main.units, "SUMMER").heldAtTableEdge).not.toHaveProperty("airflowHours");
    });

    /** The control room's water over each day: what is given off less what the unit takes, against what the room stores. Kilograms. */
    const water = (main: Ran, multiple: number) => {
      const [n, c] = [nodes(main.doc), controlRoom(main.doc)];
      return ["HUMID", "SUMMER", "DRY"].map((day) => {
        const steps = main.steps(day);
        let [given, taken, mixing] = [0, 0, 0];
        for (const i of steps) {
          const [t, w] = [main.at(c.zone, "Zone Mean Air Temperature", i), main.at(c.zone, "Zone Mean Air Humidity Ratio", i)];
          given += (main.at(c.zone, "Zone Total Internal Latent Gain Rate", i) / (2500940 + 1858.95 * t)) * 60;
          taken += main.at(c.terminal, M, i) * (w - main.at(c.terminal, W, i)) * 60;
          const [oa, all] = [main.at(n.outdoor, M, i), main.at(n.mixed, M, i)];
          mixing = Math.max(mixing, Math.abs(oa * main.at(n.outdoor, W, i) + (all - oa) * main.at(n.back, W, i) - all * main.at(n.mixed, W, i)));
        }
        const w = (i: number | undefined): number => main.at(c.zone, "Zone Mean Air Humidity Ratio", i ?? 0);
        const stored = multiple * c.volume * 1.18 * (w(steps.at(-1)) - w(steps[0]));
        return { day, given, left: given - taken, stored, mixing };
      });
    };

    it("balances the water in the control room and across the mixing box", () => {
      for (const { day, given, left, stored, mixing } of water(main, 1)) {
        // Over 5 kg given off in the day.
        expect([day, given > 5, Math.abs(left - stored) / given < 0.015, mixing < 1e-9]).toEqual([day, true, true, true]);
      }
    });

    it("steadies the rooms by the heat and moisture they hold, and takes out about the same", () => {
      const run = (heat: number, moisture = heat): Ran => simulate(model, { roomCapacitance: { heat, moisture } }, watchAll);
      const assumed = simulate(model, { roomCapacitance: undefined as unknown as { heat: number } }, watchAll);
      expect(assumed.units[0]?.roomCapacitance).toMatchObject({ heat: { multiple: 3, source: "assumed" }, moisture: { multiple: 10, source: "assumed" }, rooms: [] });
      const runs = [main, run(3), run(6), run(10), assumed];
      const [bare, three, six, ten] = runs;
      for (const day of ["HUMID", "SUMMER"]) {
        const starts = runs.map((r) => dayOf(r.units, day).compressors[1]!.starts);
        const swing = runs.map((r) => { const d = dayOf(r.units, day); const t = d.rooms.find((x) => x.label === d.controlRoom)!.temperatureC; return t.most - t.least; });
        const cooled = runs.map((r) => dayOf(r.units, day).coilEnergyWh.total);
        // Fewer starts and a smaller swing at each step up. Between bare air and ten times it, stage 2 starts less than half as often.
        for (const [less, more] of [[bare, three], [three, six], [six, ten]] as const) {
          const [a, b] = [runs.indexOf(less!), runs.indexOf(more!)];
          expect([day, a, starts[b]! < starts[a]!, swing[b]! < swing[a]! + 0.05]).toEqual([day, a, true, true]);
        }
        expect(starts[3]!).toBeLessThan(starts[0]! / 2);
        expect(swing[3]!).toBeLessThan(swing[0]! * 0.8);
        // The same rooms on the same day: the energy moves by less than 3%, however much they hold.
        for (const e of cooled) expect(Math.abs(e / cooled[0]! - 1)).toBeLessThan(0.03);
      }
      // The room keeps ten times the moisture its air would, so its water balances with ten times the storage, and not with its air's.
      const balance = (multiple: number): readonly number[] => water(assumed, multiple).map((d) => Math.abs(d.left - d.stored) / d.given);
      expect(Math.max(...balance(10))).toBeLessThan(0.015);
      expect(Math.max(...balance(1))).toBeGreaterThan(0.02);
      // A room's own number reaches that room: the meeting room, which the unit doesn't follow, swings less.
      const meeting = (r: Ran): number => { const t = dayOf(r.units, "SUMMER").rooms.find((x) => x.label.startsWith("S101"))!.temperatureC; return t.most - t.least; };
      const own = simulate(model, { roomCapacitance: { ...BARE_AIR, rooms: { S101: { heat: 10 } } } });
      expect(meeting(own)).toBeLessThan(meeting(main) * 0.9);
    });

    it("keeps every compressor's minimum run and off times", () => {
      for (const day of ["HUMID", "SUMMER", "DRY"] as const) {
        for (const stage of [1, 2]) {
          const of = spells(main, main.steps(day), (mode) => Number(/_stage_(\d)$/.exec(mode)?.[1] ?? 0) >= stage);
          const least = (on: boolean): number | null => { const m = of.filter((s) => s.on === on).map((s) => s.minutes); return m.length > 0 ? Math.min(...m) : null; };
          const [on, off] = [least(true), least(false)];
          expect([day, stage, on === null || on >= 4, off === null || off >= 5]).toEqual([day, stage, true, true]);
          // The report says the same as this count.
          expect(dayOf(main.units, day).compressors[stage - 1]).toMatchObject({ shortestRunMinutes: on, shortestOffMinutes: off });
        }
      }
      // On the humid day the times are what holds it: it runs the least it may.
      expect(dayOf(main.units, "HUMID").compressors[1]).toMatchObject({ shortestRunMinutes: 4, shortestOffMinutes: 5 });
    });

    it("starts each mode on the settings of the sequence, and free cooling first", () => {
      const { zone } = controlRoom(main.doc);
      const room = (i: number): number => F(main.at(zone, "Zone Mean Air Temperature", i));
      const humidity = (i: number): number => main.at(zone, "Zone Air Relative Humidity", i);
      let [reheats, cools] = [0, 0];
      for (const i of ["HUMID", "SUMMER"].flatMap((d) => main.steps(d).slice(1))) {
        const [was, now] = [main.mode(i - 1), main.mode(i)];
        // 75 °F cooling setpoint, 55% humidity setpoint, released at 50%.
        if (was === "fan_only" && now.startsWith("hot_gas")) { reheats += 1; expect(humidity(i - 1)).toBeGreaterThanOrEqual(50); expect(room(i - 1)).toBeLessThanOrEqual(75.01); }
        if (was === "fan_only" && /^(sub)?cooling/.test(now)) { cools += 1; expect(room(i - 1)).toBeGreaterThan(74); }
        if (was.startsWith("subcooling") && now.startsWith("cooling") && now.endsWith("1")) expect(humidity(i - 1)).toBeLessThanOrEqual(50.01);
      }
      expect([reheats > 5, cools > 5]).toEqual([true, true]);

      const dry = main.steps("DRY");
      const open = (i: number): boolean => readStagedState(main.at("EMS", "Staged1_State_Output", i)).freeCooling;
      const starts = dry.filter((i) => open(i) && /stage/.test(main.mode(i)) && !/stage/.test(main.mode(i - 1)));
      expect(starts.length).toBeGreaterThan(0);
      for (const i of starts) expect([1, 2, 3, 4, 5].map((back) => open(i - back))).toEqual([true, true, true, true, true]);
      for (const i of dry.filter(open)) expect(F(main.at("Environment", "Site Outdoor Air Drybulb Temperature", i))).toBeLessThanOrEqual(65.01);
      expect(dayOf(main.units, "DRY").freeCoolingHours).toBeGreaterThan(1);
      expect(dayOf(main.units, "DRY").compressors[1]?.hours).toBe(0);
    });

    it("keeps the damper at its minimum on cool, damp air once the sequence states an outdoor enthalpy limit", async () => {
      // 64 °F to 72 °F and near saturation: under a 75 °F dry bulb limit all day, and wetter than a room held at 55% RH.
      const damp = await example((s) => s
        .replace("economizerHighLimitF: 65", "economizerHighLimitF: 75")
        .replace(/dryBulb: degF\(78\), wetBulb: degF\(75\)/, "dryBulb: degF(72), wetBulb: degF(70.6)"));
      const alone = withSettings(damp, { "economizer.high_limit_enthalpy": null });
      const [open, held] = [simulate(alone, {}, watchAll), simulate(damp, {}, watchAll)];
      const day = (ran: Ran) => dayOf(ran.units, "HUMID");
      expect(day(open).freeCoolingHours).toBeGreaterThan(3);
      // The air it let in was wetter than the return air it took the place of.
      const n = nodes(open.doc);
      const wetter = open.steps("HUMID").filter((i) => /free/.test(open.mode(i)) && open.at(n.outdoor, W, i) > open.at(n.back, W, i));
      expect(wetter.length).toBeGreaterThan(60);
      expect(day(held).freeCoolingHours).toBe(0);
      // A dry day keeps its free cooling.
      expect(dayOf(held.units, "DRY").freeCoolingHours).toBeGreaterThan(1);
    });

    it("holds minimum outdoor air on an eligible humidity call and resumes free cooling on release", async () => {
      // All outdoor conditions permit free cooling, including the humid hours.
      const damp = await example((s) => s
        .replace("economizerHighLimitF: 65", "economizerHighLimitF: 75")
        .replace("dryBulb: degF(78), wetBulb: degF(75)", "dryBulb: degF(72), wetBulb: degF(70.6)"));
      const base = driesAtStage2(withSettings(damp, { "economizer.high_limit_enthalpy": null }));
      const ordinary = simulate(base, {}, watchAll);
      const priority = simulate(withType(base, (d) => ({ ...d, typeValues: { ...d.typeValues, dehumidification_priority: "humidity" } })), {}, watchAll);
      const humidFree = (r: Ran) => {
        const { zone } = controlRoom(r.doc);
        return r.steps("HUMID").slice(1).filter((i) => /free/.test(r.mode(i)) && r.at(zone, "Zone Air Relative Humidity", i - 1) >= 55);
      };
      expect(humidFree(ordinary).length).toBeGreaterThan(10);
      expect(humidFree(priority)).toHaveLength(0);
      const drying = priority.steps("HUMID").filter((i) => priority.mode(i) === "subcooling_stage_2");
      expect(drying.length).toBeGreaterThan(10);
      const n = nodes(priority.doc);
      for (const i of drying) expect(priority.at(n.outdoor, M, i) / priority.at(n.into, M, i)).toBeCloseTo(320 / 1900, 4);
      expect(dayOf(priority.units, "DRY").freeCoolingHours).toBeGreaterThan(1);
      expect(dayOf(priority.units, "HUMID").limits.join(" ")).toMatch(/Drying takes priority/);
    });

    it("dries a room an ordinary run leaves humid, at about the same temperature", () => {
      const plain = simulate(model, { stagedUnits: undefined as unknown as readonly string[], timestepsPerHour: 60 }, (doc, zones) => [
        ...Object.keys(doc["Coil:Cooling:DX"] ?? {}).flatMap((k) => ["Cooling Coil Total Cooling Rate", "Cooling Coil Sensible Cooling Rate"].map((v) => [k, v] as const)),
        ...zones.flatMap((z) => ["Zone Mean Air Temperature", "Zone Air Relative Humidity"].map((v) => [z, v] as const)),
      ]);
      const { zone } = controlRoom(main.doc);
      const [coil = ""] = Object.keys(plain.doc["Coil:Cooling:DX"] ?? {});
      const mean = (ran: Ran, day: string, key: string, variable: string): number => { const steps = ran.steps(day); return steps.reduce((a, i) => a + ran.at(key, variable, i), 0) / steps.length; };
      const day = (name: string) => ({
        temperature: [plain, main].map((r) => mean(r, name, zone, "Zone Mean Air Temperature")), humidity: [plain, main].map((r) => mean(r, name, zone, "Zone Air Relative Humidity")),
        sensible: [mean(plain, name, coil, "Cooling Coil Sensible Cooling Rate"), mean(main, name, "EMS", "Staged1_Sensible_Output")], total: [mean(plain, name, coil, "Cooling Coil Total Cooling Rate"), mean(main, name, "EMS", "Staged1_Total_Output")],
      });
      for (const name of ["HUMID", "SUMMER"]) {
        const d = day(name);
        expect(Math.abs(d.temperature[1]! - d.temperature[0]!)).toBeLessThan(0.3);
        // The same rooms on the same day need about the same sensible cooling, however it is staged.
        expect(Math.abs(d.sensible[1]! / d.sensible[0]! - 1)).toBeLessThan(0.12);
        expect(d.total[1]!).toBeGreaterThan(d.total[0]!);
      }
      const [ordinary, staged] = day("HUMID").humidity;
      expect(ordinary!).toBeGreaterThan(65);
      expect(staged!).toBeLessThan(56);
    });

    const scheduleLibrary = { unit_hours: { id: "unit_hours", name: "Unit hours", valueType: "on_off" as const, rules: [{ dayTypes: ["all_days" as const], periods: [{ untilHour: 7, value: 0 }, { untilHour: 12, value: 1 }, { untilHour: 24, value: 0 }] }] } };
    it("closes the damper and stops outside its schedule, and cycles on the night setpoints", () => {
      const scheduled = withSettings(withType(model, (d) => ({ ...d, scheduleKey: "unit_hours" })), { "unit.unoccupied_cooling_setpoint": "76" });
      const ran = simulate(scheduled, { hvacOptions: { scheduleLibrary }, roomCapacitance: FURNISHED }, watchAll, true);
      const n = nodes(ran.doc);
      const off = (day: string): readonly number[] => ran.steps(day).filter((_, m) => m < 7 * 60 || m >= 12 * 60);
      const night = off("SUMMER");
      // The afternoon of the cool and dry day calls for cooling too, with outdoor air that would do. The damper stays closed.
      expect(off("DRY").filter((i) => /cooling/.test(ran.mode(i))).length).toBeGreaterThan(5);
      expect(ran.steps("DRY").some((i) => readStagedState(ran.at("EMS", "Staged1_State_Output", i)).freeCooling)).toBe(true);
      for (const i of off("DRY")) expect(ran.at(n.outdoor, M, i)).toBe(0);
      for (const i of night) {
        expect(ran.at(n.outdoor, M, i)).toBe(0);
        if (ran.mode(i) === "off") expect(ran.at(n.into, M, i)).toBe(0);
        expect(["off", "cooling_stage_1", "cooling_stage_2"]).toContain(ran.mode(i));
      }
      expect(night.filter((i) => ran.mode(i) === "off").length).toBeGreaterThan(300);
      expect(night.filter((i) => ran.mode(i).startsWith("cooling")).length).toBeGreaterThan(10);
      // A night call moves air: every minute counted as cooling or heating has the airflow of its mode, and the coil cools it.
      const flow = (i: number): number => ran.at(n.into, M, i);
      // By mode, from the same unit with no schedule.
      const usual = Object.fromEntries(["SUMMER", "WINTER"].flatMap((d) => main.steps(d)).map((i) => [main.mode(i), main.at(nodes(main.doc).into, M, i)]));
      const calls = [...off("SUMMER"), ...off("DRY"), ...off("WINTER")].filter((i) => /^(cooling|heating)/.test(ran.mode(i)));
      expect([...new Set(calls.map((i) => ran.mode(i)))]).toEqual(expect.arrayContaining(["cooling_stage_1", "heating"]));
      for (const i of calls) {
        expect(flow(i)).toBeCloseTo(usual[ran.mode(i)]!, 2);
        if (ran.mode(i).startsWith("cooling")) expect(ran.at("EMS", "Staged1_Total_Output", i)).toBeGreaterThan(1000);
      }
      // So the night setpoints hold the control room: 76 °F cooling and 62 °F heating, with 1 °F differentials.
      const { zone } = controlRoom(ran.doc);
      const warmth = (i: number): number => F(ran.at(zone, "Zone Mean Air Temperature", i));
      expect(Math.min(...off("WINTER").map(warmth))).toBeGreaterThan(60);
      expect(Math.max(...off("SUMMER").slice(0, 7 * 60).map(warmth))).toBeLessThan(79);
      const day = dayOf(ran.units, "SUMMER");
      expect(day.hoursByMode.off).toBeGreaterThan(5);
      expect(day.limits).toContainEqual(expect.stringMatching(/no warm-up or cool-down before occupancy/));
      // Outdoor air is counted while the fan runs, so a night call with the damper closed is short of the need.
      expect(day.outdoorAir?.leastM3PerS).toBe(0);
      // Each room over the whole day and over the 5 hours the unit is scheduled, counted here from its one-minute series and the clock.
      let differ = 0;
      for (const name of ["SUMMER", "HUMID"]) {
        const [result, steps] = [dayOf(ran.units, name), ran.steps(name)];
        expect([steps.length, result.occupiedHours]).toEqual([1440, 5]);
        const zones = Object.fromEntries(ran.rooms.map((r) => [r.spaceId, r.zoneName]));
        for (const room of result.rooms) {
          const of = (some: readonly number[]) => {
            const [t, rh] = ["Zone Mean Air Temperature", "Zone Air Relative Humidity"].map((v) => some.map((i) => ran.at(zones[room.spaceId]!, v, i))) as [number[], number[]];
            return { t: [Math.min(...t), Math.max(...t)], rh: [Math.min(...rh), Math.max(...rh)], above: rh.filter((v) => v > 55).length / 60 };
          };
          const [whole, open] = [of(steps), of(steps.slice(7 * 60, 12 * 60))];
          for (const [said, counted] of [[room, whole], [room.occupied!, open]] as const) {
            expect(said.hoursAboveHumiditySetpoint).toBeCloseTo(counted.above, 2);
            expect(said.temperatureC.least).toBeCloseTo(counted.t[0]!, 1);
            expect(said.temperatureC.most).toBeCloseTo(counted.t[1]!, 1);
            expect(said.relativeHumidityPct.least).toBeCloseTo(counted.rh[0]!, 0);
            expect(said.relativeHumidityPct.most).toBeCloseTo(counted.rh[1]!, 0);
          }
          if (whole.above - open.above > 1) differ += 1;
        }
      }
      expect(differ).toBeGreaterThan(0);

      // A heating coil that states the unit's schedule for itself stays off at night, though the unit still calls for heat.
      const COIL = "Coil:Heating:Electric";
      const watchCoil = (doc: Doc) => Object.keys(doc[COIL] ?? {}).map((k) => [k, "Heating Coil Heating Rate"] as const);
      const kept = withType(scheduled, (d) => ({ ...d, sections: d.sections?.map((s) => (s.role === "heating_coil" ? { ...s, scheduleKey: "unit_hours" } : s)) ?? [] }));
      const heat = (from: ModelState) => {
        const run = simulate(from, { hvacOptions: { scheduleLibrary }, roomCapacitance: FURNISHED }, watchCoil, true);
        const coil = Object.keys(run.doc[COIL] ?? {})[0]!;
        const heating = run.steps("WINTER").filter((i, m) => (m < 7 * 60 || m >= 12 * 60) && run.mode(i) === "heating");
        return { calls: heating.length, most: Math.max(...heating.map((i) => run.at(coil, "Heating Coil Heating Rate", i))) };
      };
      const [free, held] = [heat(scheduled), heat(kept)];
      expect(free.calls).toBeGreaterThan(10);
      expect(free.most).toBeGreaterThan(1000);
      expect(held.calls).toBeGreaterThan(10);
      expect(held.most).toBe(0);
    });

    it("dries recirculated air outside unit hours and respects the outdoor lockout", () => {
      // The humid day crosses 75°F. Infiltration brings in moisture even with the damper closed.
      const scheduled = withType(model, (d) => ({ ...d, scheduleKey: "unit_hours", typeValues: {
        ...d.typeValues, unoccupied_dehumidification_setpoint_rh_pct: 50, dehumidification_outdoor_low_limit_f: 75,
      } }));
      const ran = simulate(scheduled, { hvacOptions: { scheduleLibrary }, roomCapacitance: FURNISHED, infiltrationAch: 0.2 }, watchAll, true);
      const { zone } = controlRoom(ran.doc);
      const n = nodes(ran.doc);
      const night = DAYS.flatMap((day) => ran.steps(day).filter((_, m) => m < 7 * 60 || m >= 12 * 60));
      const reheat = (i: number): boolean => ran.mode(i).startsWith("hot_gas_reheat");
      const outdoorF = (i: number): number => F(ran.at("Environment", "Site Outdoor Air Drybulb Temperature", i));
      const rh = (i: number): number => ran.at(zone, "Zone Air Relative Humidity", i);
      expect(dayOf(ran.units, "HUMID").occupiedHours).toBe(5);
      expect(new Set(night.map((i) => ran.at(n.outdoor, M, i)))).toEqual(new Set([0]));
      const drying = night.filter(reheat);
      expect(drying.length).toBeGreaterThan(5);
      // The fan delivers air and the coil removes water. A mode indication alone would prove neither.
      expect(drying.every((i) => ran.at(n.into, M, i) > 0 && ran.at(n.out, W, i) < ran.at(n.into, W, i))).toBe(true);
      // The five-point differential is shared with the 55% occupied call.
      expect(drying.some((i) => rh(i - 1) < 50 && rh(i - 1) > 45 && reheat(i - 1))).toBe(true);
      // Allow a compressor already on to finish its minimum run. None starts below the lockout.
      const locked = ran.steps("HUMID").filter((i, m) => m > 0 && m < 7 * 60 && outdoorF(i) < 74 && rh(i - 1) > 50);
      expect(locked.length).toBeGreaterThan(5);
      expect(locked.some((i) => /^(hot_gas|subcooling)/.test(ran.mode(i)))).toBe(false);
    });

    it("dries with both compressors on a cooling call when only stage 2 has a subcooling table", () => {
      const ran = simulate(driesAtStage2(model), {}, watchAll);
      const { zone } = controlRoom(ran.doc);
      const humidity = (i: number): number => ran.at(zone, "Zone Air Relative Humidity", i);
      const steps = ["HUMID", "SUMMER"].flatMap((d) => ran.steps(d).slice(1));
      const modes = new Set(steps.map((i) => ran.mode(i)));
      expect([...modes].filter((m) => /^(subcooling|hot_gas).*_1$/.test(m))).toEqual([]);
      expect(modes).toContain("subcooling_stage_2");
      // Once the room reaches the humidity setpoint on a cooling call it dries, and doesn't cool normally until the release.
      let [humid, missed, dried] = [false, 0, 0];
      for (const i of steps) {
        const [before, mode] = [humidity(i - 1), ran.mode(i)];
        humid = before >= 55 || (humid && before > 50);
        if (!humid) continue;
        if (mode.startsWith("subcooling")) dried += 1;
        if (mode.startsWith("cooling")) missed += 1;
      }
      expect(dried).toBeGreaterThan(20);
      expect(missed / dried).toBeLessThan(0.1);
      // It holds the room about as dry as the unit that can also dry at stage 1.
      const most = (r: Ran): number | undefined => dayOf(r.units, "HUMID").rooms[0]?.relativeHumidityPct.most;
      expect(most(ran)).toBeLessThan((most(main) ?? 0) + 3);
      const seen = againstTheTable(ran, driesAtStage2(model), ["HUMID", "SUMMER"]);
      for (const [mode, x] of Object.entries(seen)) expect([mode, x.totalOff < 1, x.sensibleOff < 2]).toEqual([mode, true, true]);
    });

    it("runs a blow-through unit in its own order, with the fan's heat in the air entering the coil", async () => {
      const blow = await example((s) => s.replace('fan: "draw_through"', 'fan: "blow_through"'));
      const ran = simulate(blow, {}, watchAll);
      const [components] = Object.entries(ran.doc.Branch ?? {}).filter(([name]) => name.endsWith("_SupplyBranch")).map(([, b]) => (b.components as { component_object_type: string }[]).map((c) => c.component_object_type));
      expect(components?.slice(-3)).toEqual(["Fan:ConstantVolume", "Coil:UserDefined", "Coil:Heating:Electric"]);
      const n = nodes(ran.doc);
      const [noon = 0] = ran.steps("SUMMER").slice(720);
      expect(ran.at(n.into, T, noon)).toBeGreaterThan(ran.at(n.mixed, T, noon) + 0.1);
      const seen = againstTheTable(ran, blow, ["HUMID", "SUMMER"]);
      for (const [mode, x] of Object.entries(seen)) expect([mode, x.totalOff < 1, x.sensibleOff < 2]).toEqual([mode, true, true]);
    });

    it("runs a cooling-only unit whose table has one outdoor temperature, and says where it was held", async () => {
      const plain = await example((s) => s
        .replace('economizer: true, economizerHighLimitF: 65, reheat: "hot_gas", heat: "electric"', "economizer: false")
        .replace('heating: "electric_resistance"', 'heating: "none"').replace("heatingBtuh: 51_200, ", "")
        .replace(", subcooling: { rows: rows(stage, 0.25) }, hotGasReheat: { rows: rows(stage, 0.8) }", "")
        .replace("[65, 75, 85, 95, 105]", "[95]")
        .replace(/setpoints: \{.*?\} \}/, 'setpoints: { ucsp: "84", cdif: "1", cs2t: "300", cs2d: "2", con: "240", coff: "300" } }'));
      const ran = simulate(plain);
      const day = dayOf(ran.units, "SUMMER");
      expect(Object.keys(day.hoursByMode)).toEqual(expect.arrayContaining(["cooling_stage_1", "fan_only"]));
      expect(Object.keys(day.hoursByMode).filter((m) => /reheat|subcooling|heating|free/.test(m))).toEqual([]);
      expect(day.heldAtTableEdge.outdoorHours).toBeGreaterThan(5);
      expect(day.rooms.every((r) => r.hoursAboveHumiditySetpoint === null)).toBe(true);
    });

    it("matches the Showcase's recorded run to a fresh one", () => {
      const showcase = createShowcaseDemoModel("energyplus-staged-recorded");
      const run = (from: ModelState, name: string) => {
        const compiled = compileModelToEpJson(from, { hvacMode: "auto", stagedUnits: [RECORDED_STAGED_MARK] });
        const input = join(dir, `${name}.epJSON`);
        writeFileSync(input, compiled.jsonText);
        expect(spawnSync(BIN, ["--design-day", "-d", join(dir, name), input], { encoding: "utf8", timeout: 300_000 }).status).toBe(0);
        expect(readFileSync(join(dir, name, "eplusout.err"), "utf8")).toMatch(/Completed Successfully-- \d+ Warning; 0 Severe Errors/);
        const result = readStagedUnitsResult(compiled.stagedUnits, readFileSync(join(dir, name, "eplusout.eso"), "utf8"));
        expect(result?.notes).toEqual([]);
        expect(result?.units).toHaveLength(3);
        return result;
      };
      const fresh = run(showcase, "showcase");
      // RTU-81 has no schedule, so its occupied hours are the whole day.
      for (const day of fresh?.units ?? []) {
        expect(day.occupiedHours).toBe(24);
        for (const { occupied, temperatureC, relativeHumidityPct, hoursAboveHumiditySetpoint } of day.rooms) expect(occupied).toEqual({ temperatureC, relativeHumidityPct, hoursAboveHumiditySetpoint });
      }
      const nightOff = stagedNightOffTrial(showcase).reduce((m, command) => {
        const next = withUpgradePolicy(() => true, () => executeCommand(m, command));
        if (!next.ok) throw new Error(JSON.stringify(next));
        return next.model;
      }, showcase);
      const trial = run(nightOff, "showcase-night-off")?.units ?? [];
      for (const day of trial) {
        expect(day.occupiedHours).toBe(11);
        // Off for most of the night, and its night setpoints (60 and 82 °F) hold the room.
        expect(day.hoursByMode.off).toBeGreaterThan(11);
        expect(F(day.rooms[0]!.temperatureC.least)).toBeGreaterThan(58);
        expect(F(day.rooms[0]!.temperatureC.most)).toBeLessThan(84);
      }
      if (process.env.RECORD_SHOWCASE_ENERGY === "1") {
        const days = (fresh?.units ?? []).map(({ hours, ...rest }) => `    {\n      ...${JSON.stringify(rest)},\n      hours: [\n${hours.map((h) => `        ${JSON.stringify(h)},\n`).join("")}      ],\n    },\n`).join("");
        const tried = trial.map(({ designDay, occupiedHours, rooms }) => `    ${JSON.stringify({ designDay, occupiedHours, rooms })},\n`).join("");
        writeFileSync(
          join(REPO_ROOT, "packages/bim-first-party/src/seed/showcase-staged-unit.recorded.ts"),
          `// SPDX-License-Identifier: Apache-2.0\n// Recorded from a real EnergyPlus run of the Showcase by the energyplus-staged-units test. Don't edit it by hand.\nimport type { RecordedStagedDay, RecordedTrialDay } from "./showcase-staged-unit";\n\nexport const RECORDED_STAGED_UNIT: { readonly engineVersion: string; readonly ranAt: string; readonly timestepsPerHour: number; readonly days: readonly RecordedStagedDay[]; /** RTU-81 on night setpoints from 6 pm to 7 am: a trial, not saved on it. */ readonly nightOffTrial: readonly RecordedTrialDay[] } = {\n  engineVersion: "26.1.0",\n  ranAt: "${new Date().toISOString()}",\n  timestepsPerHour: 60,\n  days: [\n${days}  ],\n  nightOffTrial: [\n${tried}  ],\n};\n`,
        );
        return;
      }
      const [first] = fresh?.units ?? [];
      const saved = savedStagedRun(showcase, first!.equipmentId);
      expect(saved.status).toBe("current");
      fresh?.units.forEach((day, i) => {
        const was = saved.days[i]!;
        // A compressor's minutes move with the last digit of a load, so the day's shape is compared, not each minute.
        for (const [mode, hours] of Object.entries(day.hoursByMode)) expect(Math.abs(hours - (was.values[`hours_${mode}`] ?? 0))).toBeLessThan(0.75);
        day.hours.forEach((h, n) => {
          expect(Math.abs(h.temperatureC - (was.hours[n]?.temperature ?? 0))).toBeLessThan(0.5);
          expect(Math.abs(h.relativeHumidityPct - (was.hours[n]?.relative_humidity ?? 0))).toBeLessThan(5);
        });
      });
      expect(RECORDED_STAGED_UNIT.nightOffTrial).toHaveLength(3);
      trial.forEach((day, i) => {
        const was = RECORDED_STAGED_UNIT.nightOffTrial[i]!;
        expect([day.designDay, day.occupiedHours]).toEqual([was.designDay, was.occupiedHours]);
        const [now, then] = [day.rooms[0]!, was.rooms[0]!];
        for (const [a, b] of [[now, then], [now.occupied!, then.occupied!]] as const) {
          expect(Math.abs((a.hoursAboveHumiditySetpoint ?? 0) - (b.hoursAboveHumiditySetpoint ?? 0))).toBeLessThan(1);
          for (const end of ["least", "most"] as const) {
            expect(Math.abs(a.temperatureC[end] - b.temperatureC[end])).toBeLessThan(0.5);
            expect(Math.abs(a.relativeHumidityPct[end] - b.relativeHumidityPct[end])).toBeLessThan(5);
          }
        }
      });
    }, 600_000);

    it("comes back from the thermal worker well inside its limits, and is saved", async () => {
      let sent = 0;
      const handler = createEnergyPlusAnalysisHandler({
        workerUrl: "http://worker.invalid",
        fetchImpl: (_url: unknown, init?: { readonly body?: unknown }) => {
          const { epJson } = JSON.parse(String(init?.body)) as { epJson: unknown };
          const text = typeof epJson === "string" ? epJson : JSON.stringify(epJson);
          sent += 1;
          const out = join(dir, "worker");
          writeFileSync(join(dir, "worker.epJSON"), text);
          const began = Date.now();
          const run = spawnSync(BIN, ["--design-day", "-d", out, join(dir, "worker.epJSON")], { encoding: "utf8", timeout: 300_000 });
          // The worker stops a run at 60 s and returns up to 4 MB of time series.
          expect((Date.now() - began) / 1000).toBeLessThan(30);
          const variablesEso = readFileSync(join(out, "eplusout.eso"), "utf8");
          expect(variablesEso.length).toBeLessThan(3 * 1024 * 1024);
          const answer = {
            ok: run.status === 0, status: run.status === 0 ? "succeeded" : "failed", engine: "energyplus_native", engineVersion: "26.1.0", runMode: "design_day", durationMs: 1, warnings: [], exitCode: run.status,
            inputDigest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
            tabularCsv: readFileSync(join(out, "eplustbl.csv"), "utf8"), variablesEso, errText: readFileSync(join(out, "eplusout.err"), "utf8"),
          };
          return Promise.resolve(new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } }));
        },
      });
      const done = await handler.execute({ extra: undefined, projectId: "p", model, dryRun: false, request: { engine: "energyplus_native", options: { hvacMode: "auto", stagedUnits: [STAGED_UNIT] }, writeback: true } });
      expect(sent).toBe(1);
      expect(done).toMatchObject({ status: "completed", summary: { stagedUnits: { timestepsPerHour: 60, notes: [] } } });
      expect(JSON.stringify(done.summary)).not.toContain("minutes_");
      let saved = model;
      for (const command of done.writebackCommands ?? []) {
        const next = withUpgradePolicy(() => true, () => executeCommand(saved, command));
        if (!next.ok) throw new Error(JSON.stringify(next));
        saved = next.model;
      }
      const [unit] = elementsOfKind(saved.elements, "part").filter((p) => p.mark === STAGED_UNIT);
      const read = savedStagedRun(saved, unit!.id);
      expect([read.status, read.days.map((d) => [d.designDay, d.hours.length])]).toEqual(["current", [["SUMMER", 24], ["HUMID", 24], ["DRY", 24], ["WINTER", 24]].sort()]);
    }, 300_000);
  });
});
