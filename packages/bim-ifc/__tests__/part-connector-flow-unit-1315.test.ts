/**
 * @jest-environment node
 *
 * #1315: a part's pipe connector with a declared `flow` was exported as an `IfcDistributionPort` whose
 * `Pset_DistributionPortTypePipe.VolumetricFlowRate` was that number in gallons per minute, whatever the connector's
 * system. A gas connector's 300 (MBH, the boiler's gas input) came out as a 300 gpm gas port, and a cold water or
 * sanitary connector's fixture units as gallons per minute.
 *
 * A pipe connector now follows the rule a pipe on the same system does: only a system that counts gallons per minute
 * gives its port a `VolumetricFlowRate`. Fixture units go on the port in `MutinyBIM_FixtureUnits`, a gas load as the
 * power it is in `MutinyBIM_Run.GasLoad` (MBH in watts, through bim-units), and a system that names no unit leaves the
 * number out with a line in the report. Reading the file back gives each connector the number it had.
 */
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, resolveConnectors, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, equipment, parts, routes, runScript, sliceModel, units, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { fromSI, toSI } from "@permitzip/bim-units";
import { exportIfc, importIfc, readStep, type ReadEntity } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const PROJECT = { id: "6b1f2c8e-3d4a-4e59-9b7c-1a2d3e4f5a6b", name: "Synthetic connector flows" };
const TIME_STAMP = "2026-12-15T00:00:00";
const SOURCE = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["mechanical", "plumbing"] };
const EMPTY: ModelState = { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const GPM_M3_PER_S = 3.785411784e-3 / 60;

const { ft } = units;
const inch = units.in;

/** The issue's model: a boiler (gas 300 MBH, heating water 40 gpm) and a fixture (cold water 4 WSFU, waste 3 DFU), a gas pipe off the boiler. */
const repro = defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true },
  run(ctx) {
    const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const boiler = parts.part("Test boiler", { type: "300 MBH", category: "mechanical_equipment" });
    boiler.box({ length: inch(30), width: inch(24), height: inch(48) });
    boiler.connector("front", { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", shape: "round", diameter: inch(1), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 300, offset: [inch(-6), inch(0)] });
    boiler.connector("front", { id: "hws", label: "Heating water supply", domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: inch(1.5), flowDirection: "out", role: "source", endType: "plumbing_gas.threaded", flow: 40, offset: [inch(6), inch(0)] });
    const fixture = parts.part("Test fixture", { type: "one", category: "plumbing_fixture" });
    fixture.box({ length: inch(24), width: inch(20), height: inch(36) });
    fixture.connector("back", { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", shape: "round", diameter: inch(0.5), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 4, offset: [inch(-4), inch(0)] });
    fixture.connector("bottom", { id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: inch(2), flowDirection: "out", role: "load", endType: "plumbing_gas.no_hub", flow: 3 });
    // A connector on a system whose kind says no unit: its number is not guessed at.
    fixture.connector("back", { id: "x", label: "Process", domain: "pipe", systemKind: "compressed_air", shape: "round", diameter: inch(0.5), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 7, offset: [inch(4), inch(0)] });
    ctx.edit({ type: "save_part_types", label: "Test types", types: [{ typeId: "repro.boiler", definition: boiler.build() }, { typeId: "repro.fixture", definition: fixture.build() }] });
    const b = equipment.place(ctx, { level: L1, type: "repro.boiler", at: { x: ft(5), y: ft(5) }, mark: "B-1" });
    equipment.place(ctx, { level: L1, type: "repro.fixture", at: { x: ft(5), y: ft(20) }, mark: "F-1" });
    routes.along(ctx, { level: L1, domain: "pipe", size: routes.pipe(inch(1), "black_steel"), system: { id: "gas-1", kind: "natural_gas", name: "Natural gas" }, height: ft(2), from: b.connector("gas"), points: [{ x: ft(15), y: ft(4.5) }] });
    ctx.label("Connector flows on gas, heating water, cold water and sanitary connectors");
  },
});

async function build(def: ScriptDefinition): Promise<ModelState> {
  const m = new Log({ modelId: "connector-flows", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:part-connector-flow-unit-1315" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m.head;
}

describe("a part's pipe connector flow is written in its system's unit (#1315)", () => {
  let model: ModelState;
  let exported: ReturnType<typeof exportIfc>;
  let ports: Map<string, Record<string, Record<string, number | null>>>;

  beforeAll(async () => {
    model = await build(repro);
    exported = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(exported.text);
    const get = (n: number): ReadEntity => {
      const e = file.entities.get(n);
      if (!e) throw new Error(`no #${n}`);
      return e;
    };
    // Port name -> set name -> property -> the number as written (a bounded value's set point).
    ports = new Map();
    for (const port of ofType(file, "IFCDISTRIBUTIONPORT")) {
      const sets: Record<string, Record<string, number | null>> = {};
      for (const rel of ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(port.id))) {
        const set = get(ref(rel, 5));
        const props: Record<string, number | null> = {};
        for (const p of refs(set, 4).map(get)) {
          const v = p.type === "IFCPROPERTYSINGLEVALUE" ? p.args[2] : p.type === "IFCPROPERTYBOUNDEDVALUE" ? p.args[5] : undefined;
          props[text(p, 0) ?? "?"] = v?.kind === "typed" && v.value.kind === "number" ? v.value.value : null;
        }
        sets[text(set, 2) ?? "?"] = props;
      }
      ports.set(text(port, 2) ?? "?", sets);
    }
  });

  it("gives only the gallons-per-minute connector a VolumetricFlowRate", () => {
    expect(ports.get("Heating water supply")?.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeCloseTo(40 * GPM_M3_PER_S, 12);
    for (const name of ["Gas", "Cold water", "Waste", "Process"]) expect(ports.get(name)?.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
    // The size is still there.
    expect(ports.get("Gas")?.Pset_DistributionPortTypePipe?.NominalDiameter).toBeCloseTo(25.4, 6);
  });

  it("writes a gas connector's MBH as the gas load in watts, as the gas pipe off it carries it", () => {
    const watts = fromSI(toSI(300, "MBH"), "W");
    expect(ports.get("Gas")?.MutinyBIM_Run?.GasLoad).toBeCloseTo(watts, 6);
    expect(watts).toBeCloseTo(87921.3210516667, 6);
  });

  it("writes water supply and drainage fixture units in MutinyBIM_FixtureUnits", () => {
    expect(ports.get("Cold water")?.MutinyBIM_FixtureUnits).toEqual({ SupplyFixtureUnits: 4 });
    expect(ports.get("Waste")?.MutinyBIM_FixtureUnits).toEqual({ DrainageFixtureUnits: 3 });
  });

  it("leaves a number whose system names no unit out of the file and says so", () => {
    expect(ports.get("Process")?.MutinyBIM_Run).toBeUndefined();
    expect(ports.get("Process")?.MutinyBIM_FixtureUnits).toBeUndefined();
    expect(exported.report.warnings.filter((w) => w.includes("Process connector carries 7"))).toHaveLength(1);
  });

  it("reads each connector's number back as it was", () => {
    const plan = importIfc(exported.text, { model: EMPTY, ...SOURCE });
    const flows = new Map<string, number | undefined>();
    for (const type of plan.records.filter((e): e is Extract<BimElement, { kind: "part_type" }> => e.kind === "part_type")) {
      for (const c of resolveConnectors(type.definition, {})) flows.set(c.label, c.flow);
    }
    expect(flows.get("Gas")).toBeCloseTo(300, 4);
    expect(flows.get("Heating water supply")).toBeCloseTo(40, 4);
    expect(flows.get("Cold water")).toBe(4);
    expect(flows.get("Waste")).toBe(3);
    expect(flows.get("Process")).toBeUndefined();
  });
});
