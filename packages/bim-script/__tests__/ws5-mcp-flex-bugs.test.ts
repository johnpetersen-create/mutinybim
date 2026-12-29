/**
 * @jest-environment node
 *
 * Regression & integration tests for all 7 live MCP flex bugs (#209) and
 * script-exposed configurable plumbing code rules (#206) using self-contained
 * commercial plumbing & HVAC test fixtures matching every Showcase failure mode.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS,
  builtinPartType,
  elementsOfKind,
  executeCommand,
  len3,
  levelElevationOf,
  sub3,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ParamDef,
  type PartTypeDefinition,
  type Revision,
} from "@permitzip/bim-kernel";
import {
  defineScript,
  documents,
  kitDeclarations,
  markups,
  mechanical,
  plumbing,
  routes,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
} from "@permitzip/bim-script";
import commercialKitchenDwvExample from "../examples/commercial-kitchen-dwv-grease";
import domesticWaterRecircExample from "../examples/domestic-water-recirc-pressure-loss";
import fuelGasHybridExample from "../examples/fuel-gas-hybrid-pressure";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const textParam = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const cmd of cmds) {
        const res = executeCommand(cur, cmd);
        if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
        cur = res.model;
      }
    },
  );
  return cur;
}

function emptyModel(modelId = "ws5-flex-test"): ModelState {
  const base: ModelState = {
    modelId,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return runCmds(base, [{ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }]);
}

function applyOutput(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return model;
  return runCmds(model, output.batches);
}

function reportValue<T>(output: ScriptOutput, label: string): T {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}'`);
  return row.value as T;
}

async function execScript(
  model: ModelState,
  script: ScriptDefinition,
): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(
    () => true,
    () =>
      runScript(script, {
        slice,
        values: {},
        scriptHash: "sha256:ws5-flex-test",
      }),
  );
  return { output, model: applyOutput(model, output) };
}

function buildFlexFixtureModel(): ModelState {
  let m = emptyModel("ws5-flex-commercial");

  const meterType: PartTypeDefinition = {
    familyName: "Water Meter",
    typeName: '2"',
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: "MTR" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "domestic_cold_water", position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "domestic_cold_water", position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 150, 150] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [300, 150] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  const etType: PartTypeDefinition = {
    familyName: "Thermal Expansion Tank",
    typeName: "10 gal",
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: "ET" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "Inlet", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 0.75 * IN, flowDirection: "in" },
    ],
    geometry: [{ kind: "cylinder", center: [0, 0, 300], radius: 150, height: 600, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 150 }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  const wcType: PartTypeDefinition = {
    familyName: "Water Closet (Flush Valve)",
    typeName: "1.28 GPF",
    category: "plumbing_fixture",
    typeParams: [numParam("wsfu_cold", "WSFU Cold"), numParam("dfu", "DFU")],
    typeValues: { wsfu_cold: 10, dfu: 25 },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "cw", label: "CW", domain: "pipe", systemKind: "domestic_cold_water", position: [0, 0, 400], direction: [0, 0, -1], shape: "round", diameter: 1 * IN, flowDirection: "in" },
      { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 500, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 500] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  const gasMeterType: PartTypeDefinition = {
    familyName: "Gas Meter",
    typeName: "Commercial",
    category: "pipe_accessory",
    typeParams: [textParam("plumbing_source", "Plumbing Source"), textParam("default_connection_type", "Starter Code")],
    typeValues: { plumbing_source: "gas_meter", default_connection_type: "GR" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "out", label: "Gas Out", domain: "pipe", systemKind: "natural_gas", position: [150, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 2 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [300, 200, 300] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [300, 200] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  const gasWhType: PartTypeDefinition = {
    familyName: "Gas Water Heater",
    typeName: "199 MBH",
    category: "plumbing_fixture",
    typeParams: [numParam("gas_input_mbh", "Gas Input MBH"), textParam("heater_kind", "Heater Kind")],
    typeValues: { gas_input_mbh: 199, heater_kind: "gas_tankless" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", position: [-150, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 0.75 * IN, flowDirection: "in" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [400, 400, 1000] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  const cleanoutType: PartTypeDefinition = {
    familyName: "Floor Cleanout",
    typeName: '4"',
    category: "pipe_accessory",
    typeParams: [textParam("default_connection_type", "Starter Code")],
    typeValues: { default_connection_type: "FCO" },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "sanitary", position: [-120, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 4 * IN, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "sanitary", position: [120, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 4 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 80, height: 200, axis: "z" }],
    symbol: [{ kind: "circle", center: [0, 0], radius: 80 }],
    source: { kind: "builtin", libraryVersion: "test" },
  };

  // 1. DCW system with MTR-1 (water meter source), ET-1 (expansion tank), and two WCs (20 WSFU)
  m = runCmds(m, [
    { type: "place_part", partId: "mtr-1", typeId: "pt-mtr", partType: meterType, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "MTR-1", values: {} },
    { type: "place_part", partId: "et-1", typeId: "pt-et", partType: etType, levelId: "lvl-1", position: { x: 10 * FT, y: 5 * FT }, offsetMm: 2 * FT, rotationDeg: 0, mark: "ET-1", values: {} },
    { type: "place_part", partId: "wc-1", typeId: "pt-wc", partType: wcType, levelId: "lvl-1", position: { x: 20 * FT, y: 4 * FT }, offsetMm: 0, rotationDeg: 0, mark: "WC-1", values: {} },
    { type: "place_part", partId: "wc-2", typeId: "pt-wc", levelId: "lvl-1", position: { x: 26 * FT, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "WC-2", values: {} },
    {
      type: "route_run",
      idPrefix: "dcw-in",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" },
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
      points: [{ x: -5 * FT, y: 0, elevationMm: 0 }],
      to: { kind: "part", partId: "mtr-1", connectorId: "in" },
    },
    {
      type: "route_run",
      idPrefix: "dcw-main",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 1.5 * IN, material: "copper" },
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
      from: { kind: "part", partId: "mtr-1", connectorId: "out" },
      points: [{ x: 26 * FT, y: 0, elevationMm: 0 }],
      to: { kind: "part", partId: "wc-2", connectorId: "cw" },
    },
    {
      type: "set_system_design",
      systemId: "sys-dcw",
      design: { pipe: { supplyPressurePsi: 65, minFixturePressurePsi: 25, demandCurve: "ipc_e_valve" } },
    },
  ]);
  const dcwMainSeg = elementsOfKind(m.elements, "run_segment").find((s) => s.id.startsWith("dcw-main") && Math.abs(s.end.x - s.start.x) > 10 * FT)!;
  m = runCmds(m, [
    {
      type: "route_run",
      idPrefix: "dcw-wc1",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 1 * IN, material: "copper" },
      elevationMm: 0,
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
      from: { kind: "run_branch", segmentId: dcwMainSeg.id },
      points: [
        { x: 20 * FT, y: 0 },
        { x: 20 * FT, y: 4 * FT },
      ],
      to: { kind: "part", partId: "wc-1", connectorId: "cw" },
    },
    {
      type: "route_run",
      idPrefix: "dcw-et",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 0.75 * IN, material: "copper" },
      elevationMm: 0,
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic Cold Water" },
      from: { kind: "run_branch", segmentId: dcwMainSeg.id },
      points: [
        { x: 10 * FT, y: 0 },
        { x: 10 * FT, y: 5 * FT },
      ],
      to: { kind: "part", partId: "et-1", connectorId: "in" },
    },
  ]);

  // 2. Fuel Gas system drawn oversized at 2" -> sizing proposes downsizing (regression for Bug #3 apply=0!)
  m = runCmds(m, [
    { type: "place_part", partId: "gm-1", typeId: "pt-gm", partType: gasMeterType, levelId: "lvl-1", position: { x: 0, y: 20 * FT }, offsetMm: 0, rotationDeg: 0, mark: "GM-1", values: {} },
    { type: "place_part", partId: "wh-1", typeId: "pt-wh", partType: gasWhType, levelId: "lvl-1", position: { x: 30 * FT, y: 20 * FT }, offsetMm: 0, rotationDeg: 0, mark: "WH-1", values: {} },
    {
      type: "route_run",
      idPrefix: "gas-main",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 2 * IN, material: "black_steel" },
      system: { id: "sys-gas", kind: "natural_gas", name: "Natural Gas" },
      from: { kind: "part", partId: "gm-1", connectorId: "out" },
      points: [
        { x: 15 * FT, y: 20 * FT, elevationMm: 0 },
        { x: 15 * FT, y: 24 * FT, elevationMm: 0 },
        { x: 28 * FT, y: 24 * FT, elevationMm: 0 },
        { x: 28 * FT, y: 20 * FT, elevationMm: 0 },
      ],
      to: { kind: "part", partId: "wh-1", connectorId: "gas" },
    },
    {
      type: "set_system_design",
      systemId: "sys-gas",
      design: { pipe: { inletPressureInWc: 7, allowableDropInWc: 0.5, gasType: "natural" } },
    },
  ]);

  // 3. Sanitary system with:
  //    - a short 1.3 ft horizontal stub between two elbows (fits 2" elbows needing 1.18 ft, refuses 4" elbows when upsizing — exact Bug #4a!)
  //    - a long 40 ft + 39 ft bend with an existing cleanout 250 mm away (Bug #5 cleanout overlap!)
  m = runCmds(m, [
    {
      type: "route_run",
      idPrefix: "san-stub",
      levelId: "lvl-1",
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 2 * IN, material: "pvc" },
      elevationMm: -2 * FT,
      system: { id: "sys-san", kind: "sanitary", name: "Sanitary" },
      from: { kind: "part", partId: "wc-1", connectorId: "waste" },
      points: [
        { x: 21.3 * FT, y: 4 * FT }, // 1.3 ft short stub between elbows!
        { x: 21.3 * FT, y: 40 * FT },
        { x: 60 * FT, y: 40 * FT },
      ],
    },
    {
      type: "place_part",
      partId: "fco-1",
      typeId: "pt-fco",
      partType: cleanoutType,
      levelId: "lvl-1",
      position: { x: 21.3 * FT, y: 40 * FT - 250 },
      offsetMm: -2 * FT,
      rotationDeg: 0,
      mark: "FCO-1",
      values: {},
    },
  ]);

  // 4. Supply Air duct system with a short 1.75 ft segment between elbows (fits 10"x8", refuses 16"x12") AND a long contiguous duct stretch (Bug #4b!)
  m = runCmds(m, [
    {
      type: "route_run",
      idPrefix: "sa-run",
      levelId: "lvl-1",
      domain: "duct",
      size: { shape: "rect", width: 10 * IN, height: 8 * IN },
      elevationMm: 9 * FT,
      system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
      points: [
        { x: 0, y: 50 * FT },
        { x: 15 * FT, y: 50 * FT },
        { x: 15 * FT, y: 51.75 * FT }, // 1.75 ft short stub between elbows!
        { x: 35 * FT, y: 51.75 * FT },
        { x: 35 * FT, y: 65 * FT },
      ],
    },
  ]);
  // Give the supply duct segments 1200 CFM flow so duct sizing proposes upsizing!
  const nextEls = { ...m.elements };
  for (const s of elementsOfKind(m.elements, "run_segment")) {
    if (s.systemId === "sys-sa") nextEls[s.id] = { ...s, flow: 1200 };
  }
  m = { ...m, elements: nextEls };

  return m;
}

describe("WS-5 (#209): 7 live MCP flex bugs + configurable code rules", () => {
  const model = buildFlexFixtureModel();

  test("Bugs #1 & #2: waterReport('sys-dcw') returns real non-zero totalWsfu, recognizes MTR-1 as source, and excludes MTR-1 & ET-1 from fixture-unit warnings", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "room", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        // The raw calc runs repeat every basis line per value, which passes the 16 KB a script may report.
        const { sizingRaw: _sizing, hydraulicsRaw: _hydraulics, ...summary } = plumbing.waterReport(ctx, "sys-dcw");
        ctx.report("dcw", summary);
      },
    });
    const { output } = await execScript(model, script);
    const dcw = reportValue<ReturnType<typeof plumbing.waterReport>>(output, "dcw");

    expect(dcw.designGpm).not.toBeNull();
    expect(dcw.designGpm ?? 0).toBeGreaterThan(0);
    expect(dcw.totalWsfu).toBe(20);

    const msgs = dcw.issues.map((i) => i.message);
    expect(msgs.some((msg) => /No water source is connected/i.test(msg))).toBe(false);
    expect(msgs.some((msg) => /MTR-1.*no water supply fixture units/i.test(msg))).toBe(false);
    expect(msgs.some((msg) => /ET-1.*no water supply fixture units/i.test(msg))).toBe(false);
  });

  test("Bug #3: plumbing.sizeSystem('sys-gas', { fuelGasEdition: '2021', apply: true }) applies proposed gas pipe sizes (appliedCount > 0)", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        const { raw: _raw, ...summary } = plumbing.sizeSystem(ctx, "sys-gas", { fuelGasEdition: "2021", apply: true });
        ctx.report("out", summary);
      },
    });
    const { output } = await execScript(model, script);
    const out = reportValue<ReturnType<typeof plumbing.sizeSystem>>(output, "out");
    expect(out.calcId).toBe("plumbing.gas_system");
    expect(out.changes.length).toBeGreaterThan(0);
    expect(out.applied).toBe(true);
    expect(out.appliedCount).toBeGreaterThan(0);
    expect(out.changes.some((c) => c.applied)).toBe(true);
    expect(
      output.kind === "edits" &&
        output.batches.some((b) => b.commands.some((c) => c.type === "set_pipe_sizes")),
    ).toBe(true);
  });

  test("Bug #4a: plumbing.sizeSystem('sys-san', { apply: true }) survives short 1 ft stubs without crashing and skips unresizable stubs cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        const { raw: _raw, ...summary } = plumbing.sizeSystem(ctx, { system: "sys-san", plumbingEdition: "2021", apply: true });
        ctx.report("out", summary);
      },
    });
    const { output } = await execScript(model, script);
    const out = reportValue<ReturnType<typeof plumbing.sizeSystem>>(output, "out");
    expect(out.calcId).toBe("plumbing.size_system");
    expect(Array.isArray(out.skipped)).toBe(true);
    if (out.appliedCount === 0) throw new Error(`Sanitary 0 applied: ${JSON.stringify({ changes: out.changes, skipped: out.skipped, issues: out.issues, findings: out.findings })}`);
    expect(out.appliedCount).toBeGreaterThan(0);
  });

  test.each(["ducts", "cleanouts"] as const)("an empty segment selection cannot apply %s across the system", async (task) => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        try {
          if (task === "ducts") {
            ctx.report("unexpected", mechanical.sizeDucts(ctx, { system: "sys-sa", segments: [], cfm: 1200, apply: true }));
          } else {
            ctx.report("unexpected", plumbing.proposeCleanouts(ctx, { segments: [], spacing: units.ft(20), apply: true }));
          }
        } catch (error) {
          ctx.report("refusal", String(error));
        }
      },
    });
    const { output, model: updated } = await execScript(model, script);
    expect(output.report).toEqual([expect.objectContaining({ label: "refusal", value: expect.stringMatching(/segments.*empty/i) })]);
    expect(updated).toBe(model);
  });

  test("Bug #4b: mechanical.sizeDucts({ system: 'sys-sa', apply: true }) groups contiguous stretches and survives short stubs without crashing", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        ctx.report("out", mechanical.sizeDucts(ctx, { system: "sys-sa", apply: true }));
      },
    });
    const { output } = await execScript(model, script);
    const out = reportValue<ReturnType<typeof mechanical.sizeDucts>>(output, "out");
    expect(out.systemId).toBe("sys-sa");
    expect(out.segments.length).toBeGreaterThan(0);
    expect(out.appliedCount).toBeGreaterThan(0);
    expect(out.appliedCount + out.skipped.length).toBeGreaterThan(0);
  });

  test("Bug #5: plumbing.proposeCleanouts({ system: 'sys-san', apply: true }) deduplicates overlaps with existing cleanouts and between proposals", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "part_type", "service_catalog"] },
      run(ctx) {
        ctx.report("out", plumbing.proposeCleanouts(ctx, { system: "sys-san", apply: true }));
      },
    });
    const { output, model: updated } = await execScript(model, script);
    const out = reportValue<ReturnType<typeof plumbing.proposeCleanouts>>(output, "out");
    expect(out.spots.length).toBeGreaterThanOrEqual(0);

    const cleanoutPositions: Array<{ id: string; pt: { x: number; y: number; z: number } }> = [];
    for (const p of elementsOfKind(updated.elements, "part")) {
      const pt = updated.elements[p.typeId];
      const name = pt?.kind === "part_type" ? `${pt.definition.familyName} ${pt.definition.typeName}` : "";
      if (/cleanout/i.test(name) || /cleanout/i.test(p.typeId) || /^(FCO|WCO|CO)(?:[-_\s]|\d|$)/i.test(p.mark)) {
        cleanoutPositions.push({
          id: p.id,
          pt: { x: p.position.x, y: p.position.y, z: levelElevationOf(updated.elements, p.levelId) + p.offsetMm },
        });
      }
    }
    for (const f of elementsOfKind(updated.elements, "run_fitting")) {
      if (/cleanout/i.test(f.family ?? "")) {
        cleanoutPositions.push({
          id: f.id,
          pt: { x: f.position.x, y: f.position.y, z: levelElevationOf(updated.elements, f.levelId) + f.position.z },
        });
      }
    }
    for (let i = 0; i < cleanoutPositions.length; i += 1) {
      for (let j = i + 1; j < cleanoutPositions.length; j += 1) {
        const d = len3(sub3(cleanoutPositions[i]!.pt, cleanoutPositions[j]!.pt));
        expect(d).toBeGreaterThanOrEqual(550);
      }
    }
  });

  test("Bug #6: searchReference('plumbing.') and searchReference('mechanical.') return all functions in those namespaces", () => {
    const plumbingHits = searchReference("plumbing.");
    expect(plumbingHits.length).toBeGreaterThanOrEqual(10);
    expect(plumbingHits.some((h) => h.kind === "function" && h.name === "plumbing.sizeSystem")).toBe(true);
    expect(plumbingHits.some((h) => h.kind === "function" && h.name === "plumbing.waterReport")).toBe(true);
    expect(plumbingHits.some((h) => h.kind === "function" && h.name === "plumbing.getCodeRules")).toBe(true);
    expect(plumbingHits.some((h) => h.kind === "function" && h.name === "plumbing.configureCodeRules")).toBe(true);

    const mechanicalHits = searchReference("mechanical.");
    expect(mechanicalHits.length).toBeGreaterThanOrEqual(5);
    expect(mechanicalHits.some((h) => h.kind === "function" && h.name === "mechanical.sizeDucts")).toBe(true);

    const wildcardHits = searchReference("plumbing.*");
    expect(wildcardHits.length).toBeGreaterThanOrEqual(10);
  });

  test("Bug #7a: sliceModel auto-hydrates referenced part_type elements when reads.kinds omits 'part_type'", async () => {
    const sliced = sliceModel(model, {
      kinds: ["level", "mep_system", "run_segment", "run_fitting", "part"],
    });
    const partsInSlice = elementsOfKind(sliced.elements, "part");
    expect(partsInSlice.length).toBeGreaterThan(0);
    for (const p of partsInSlice) {
      expect(sliced.elements[p.typeId]?.kind).toBe("part_type");
    }

    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "mep_system", "run_segment", "run_fitting", "part", "service_catalog"] },
      run(ctx) {
        const { raw: _raw, ...summary } = plumbing.sizeSystem(ctx, { system: "sys-gas", fuelGasEdition: "2021", apply: true });
        ctx.report("out", summary);
      },
    });
    const { output } = await execScript(model, script);
    const out = reportValue<ReturnType<typeof plumbing.sizeSystem>>(output, "out");
    expect(out.applied).toBe(true);
  });

  test("Bug #7b: plumbing.setInsulationSchedule throws a crisp ScriptRunError when rows are missing or empty", async () => {
    const m = emptyModel();
    const emptyRowsScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["service_catalog"] },
      run(ctx) {
        plumbing.setInsulationSchedule(ctx, { rows: [] });
      },
    });
    await expect(execScript(m, emptyRowsScript)).rejects.toThrow(/non-empty `rows` array/i);

    const missingRowsScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["service_catalog"] },
      run(ctx) {
        plumbing.setInsulationSchedule(ctx, {} as unknown as Parameters<typeof plumbing.setInsulationSchedule>[1]);
      },
    });
    await expect(execScript(m, missingRowsScript)).rejects.toThrow(/non-empty `rows` array/i);
  });

  test("Item #8: plumbing.getCodeRules & plumbing.configureCodeRules persist jurisdiction rules and preserve existing settings", async () => {
    const m = emptyModel();
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["service_catalog", "mep_system", "run_segment"] },
      run(ctx) {
        const before = plumbing.getCodeRules(ctx);
        plumbing.setInsulationSchedule(ctx, {
          rows: [{ systemKinds: ["domestic_hot_water"], belowNominal: units.in(1.5), thickness: units.in(1), material: "fiberglass" }],
          source: "IECC 2021",
        });
        const after = plumbing.configureCodeRules(ctx, {
          codeBasis: "UPC 2021",
          cleanouts: { maxSpacingFt: 75, maxDirectionChangeDeg: 135 },
          venting: { circuitVentMaxFixtures: 6, wetVentMaxDfuBySizeIn: { "2": 3 } },
          water: { maxColdVelocityFps: 6, maxHotVelocityFps: 4, maxStaticPressurePsi: 75 },
          drainage: { vtrIntakeHorizClearanceFt: 12 },
        });
        const reloaded = plumbing.getCodeRules(ctx);
        ctx.report("before", before);
        ctx.report("after", after);
        ctx.report("reloaded", reloaded);
      },
    });

    const { output, model: afterModel } = await execScript(m, script);
    const before = reportValue<ReturnType<typeof plumbing.getCodeRules>>(output, "before");
    const after = reportValue<ReturnType<typeof plumbing.getCodeRules>>(output, "after");
    const reloaded = reportValue<ReturnType<typeof plumbing.getCodeRules>>(output, "reloaded");

    expect(before.configured).toBe(false);
    expect(before.codeBasis).toBe("IPC 2021");
    expect(before.cleanouts.maxSpacingFt).toBe(100);
    expect(before.cleanouts.maxDirectionChangeDeg).toBe(45);
    expect(before.venting.circuitVentMaxFixtures).toBe(8);
    expect(before.water.maxColdVelocityFps).toBe(8);

    expect(after.configured).toBe(true);
    expect(after.codeBasis).toBe("UPC 2021");
    expect(after.cleanouts.maxSpacingFt).toBe(75);
    expect(after.cleanouts.maxDirectionChangeDeg).toBe(135);
    expect(after.venting.circuitVentMaxFixtures).toBe(6);
    expect(after.venting.wetVentMaxDfuBySizeIn["2"]).toBe(3);
    expect(after.water.maxColdVelocityFps).toBe(6);
    expect(after.water.maxHotVelocityFps).toBe(4);
    expect(after.water.maxStaticPressurePsi).toBe(75);
    expect(after.drainage.vtrIntakeHorizClearanceFt).toBe(12);
    expect(reloaded).toEqual(after);

    const settingsEntry = elementsOfKind(afterModel.elements, "service_catalog").find(
      (c) => (c.entry as { type?: string }).type === "plumbing_settings",
    )?.entry as Record<string, unknown> | undefined;
    expect(Array.isArray(settingsEntry?.pipeInsulation)).toBe(true);

    const decls = kitDeclarations();
    expect(decls).toContain("getCodeRules(ctx: ScriptContext): PlumbingCodeRulesResolved");
    expect(decls).toContain("configureCodeRules(ctx: ScriptContext, spec: PlumbingCodeRulesSpec): PlumbingCodeRulesResolved");
  });

  test("Batch 4 MCP Catch #1: searchReference('markups.') indexes all 7 OSS rich markup & revision helpers", () => {
    const hits = searchReference("markups.");
    const byName = new Map(hits.map((h) => [h.name, h] as const));
    const required = [
      "markups.callout",
      "markups.arrow",
      "markups.cloud",
      "markups.highlight",
      "markups.comment",
      "markups.attachRevision",
      "markups.setRevisionStatus",
    ];
    for (const name of required) {
      const entry = byName.get(name);
      expect(entry).toBeDefined();
      expect(entry?.kind).toBe("function");
      if (entry?.kind === "function") {
        expect(entry.signature.length).toBeGreaterThan(10);
        expect(entry.summary.length).toBeGreaterThan(15);
        expect(entry.example).toContain(name);
      }
    }
  });

  test("Batch 4 MCP Catch #2: plumbing.placeAccessory omits conflicting inline partType when builtin typeId already exists in model", async () => {
    let m = emptyModel();
    const builtinRpz = builtinPartType("builtin:plumbing-rpz@1");
    expect(builtinRpz).toBeDefined();
    // Simulate a populated model that customized builtin:plumbing-rpz@1 (e.g. extra cut_sheet param)
    const customizedDef: PartTypeDefinition = {
      ...builtinRpz!.definition,
      instanceParams: [
        ...builtinRpz!.definition.instanceParams,
        { name: "cut_sheet", label: "Cut sheet URL", kind: "text" },
      ],
    };
    const saveRes = executeCommand(m, {
      type: "save_part_types",
      types: [{ typeId: "builtin:plumbing-rpz@1", definition: customizedDef }],
    });
    expect(saveRes.ok).toBe(true);
    if (saveRes.ok) m = saveRes.model;

    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["part_type"] },
      run(ctx) {
        const L1 = ctx.model.levels()[0]!.id;
        const main = routes.along(ctx, {
          level: L1,
          domain: "pipe",
          size: routes.pipe(units.in(2), "copper"),
          system: { id: "dcw-main", kind: "domestic_cold_water", name: "Domestic Cold Water" },
          height: units.ft(3),
          points: [
            { x: units.ft(0), y: units.ft(10) },
            { x: units.ft(16), y: units.ft(10) },
          ],
        });
        const placed = plumbing.placeAccessory(ctx, {
          segment: main.segment(1),
          at: units.ft(6),
          kind: "rpz",
          mark: "RPZ-TEST",
        });
        ctx.report("placed", placed);
      },
    });

    const { output, model: afterModel } = await execScript(m, script);
    // Verify no emitted place_part command carries a conflicting inline partType definition
    expect(output.kind).toBe("edits");
    if (output.kind === "edits") {
      for (const batch of output.batches) {
        for (const step of batch.commands) {
          if (step.type === "place_part" && step.typeId === "builtin:plumbing-rpz@1") {
            expect("partType" in step && step.partType !== undefined).toBe(false);
          }
        }
      }
    }
    const rpzParts = elementsOfKind(afterModel.elements, "part").filter((p) => p.mark === "RPZ-TEST");
    expect(rpzParts).toHaveLength(1);
  });

  test("Batch 4 MCP Catch #3: all 3 commercial plumbing examples apply cleanly on both blank models and populated models with existing P-101 & views", async () => {
    // 1. Blank model
    for (const ex of [commercialKitchenDwvExample, domesticWaterRecircExample, fuelGasHybridExample]) {
      const { model: afterBlank } = await execScript(emptyModel(), ex);
      expect(elementsOfKind(afterBlank.elements, "sheet").length).toBeGreaterThanOrEqual(1);
    }

    // 2. Populated model with pre-existing P-101 sheet, conflicting view names, and customized builtin RPZ part type
    let populated = emptyModel();
    const builtinRpz = builtinPartType("builtin:plumbing-rpz@1")!;
    const setupCmds: Command[] = [
      {
        type: "save_part_types",
        types: [
          {
            typeId: "builtin:plumbing-rpz@1",
            definition: {
              ...builtinRpz.definition,
              instanceParams: [
                ...builtinRpz.definition.instanceParams,
                { name: "cut_sheet", label: "Cut sheet URL", kind: "text" },
              ],
            },
          },
        ],
      },
      { type: "create_sheet", sheetId: "sheet-p101", number: "P-101", name: "EXISTING WATER PLAN", discipline: "plumbing" },
      { type: "create_view", viewId: "v-existing-riser", name: "Domestic Water & DHWR Riser Diagram", viewType: "detail", props: { discipline: "plumbing" } },
      { type: "create_view", viewId: "v-existing-sched", name: "Plumbing Fixture Schedule", viewType: "detail", props: { discipline: "plumbing" } },
    ];
    for (const cmd of setupCmds) {
      const r = executeCommand(populated, cmd);
      expect(r.ok).toBe(true);
      if (r.ok) populated = r.model;
    }

    // commercial-kitchen-dwv-grease picks free P-201 when P-101 is occupied
    const { model: afterDwv } = await execScript(populated, commercialKitchenDwvExample);
    const dwvSheets = elementsOfKind(afterDwv.elements, "sheet").map((s) => s.number);
    expect(dwvSheets).toContain("P-101");
    expect(dwvSheets).toContain("P-201");

    // domestic-water-recirc-pressure-loss applies cleanly on populated model with customized builtin:plumbing-rpz@1 and existing view names
    const { model: afterWater } = await execScript(populated, domesticWaterRecircExample);
    const waterSheets = elementsOfKind(afterWater.elements, "sheet").map((s) => s.number);
    expect(waterSheets).toContain("P-101");
    expect(waterSheets).toContain("P-201");

    // fuel-gas-hybrid-pressure also applies cleanly on populated model
    const { model: afterGas } = await execScript(populated, fuelGasHybridExample);
    expect(elementsOfKind(afterGas.elements, "sheet").length).toBeGreaterThanOrEqual(2);
  });

  test("documents.placeLegend, documents.placeCalcBlock, and documents.inspectSheetLayout work end-to-end and are documented in searchReference()", async () => {
    const hits = searchReference("documents.");
    const byName = new Map(hits.map((e) => [e.name, e] as const));
    for (const name of ["documents.placeLegend", "documents.placeCalcBlock", "documents.inspectSheetLayout"]) {
      const entry = byName.get(name);
      expect(entry).toBeDefined();
      expect(entry?.kind).toBe("function");
    }
    const decls = kitDeclarations();
    expect(decls).toContain("placeLegend(");
    expect(decls).toContain("placeCalcBlock(");
    expect(decls).toContain("inspectSheetLayout(");

    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["level", "sheet", "view", "viewport", "drawing_item", "part", "part_type", "mep_system", "run_segment", "run_fitting", "load_point", "space", "zone", "determination"] },
      run(ctx) {
        const gasSys = ctx.model
          .ofKind("mep_system")
          .find((s) => s.kind === "mep_system" && s.systemKind === "natural_gas");
        if (!gasSys) throw new Error("expected a natural_gas system");
        const sh = documents.sheet(ctx, { number: "P-901", name: "Legend & Gas Sizing", discipline: "plumbing" });
        const legId = documents.placeLegend(
          ctx,
          sh,
          { x: units.mm(45), y: units.mm(45) },
          { id: "legend-test", discipline: "plumbing", title: "PLUMBING LEGEND", excludeSystemIds: ["study-water"] },
        );
        documents.updateLegend(ctx, legId, { showQuantities: true });
        const calcId = documents.placeCalcBlock(
          ctx,
          sh,
          "gas_sizing",
          { x: units.mm(450), y: units.mm(45) },
          { id: "calc-test", subjectId: gasSys.id, title: "IFGC GAS PIPE SIZING CALCULATION", useBuiltinFallback: true },
        );
        const layout = documents.inspectSheetLayout(ctx, "P-901");
        ctx.report("layout", { legId, calcId, layout });
      },
    });

    // Run on a model with a real fuel gas system so calc-test evaluates via builtin IFGC fallback
    const { model: gasModel } = await execScript(emptyModel(), fuelGasHybridExample);
    const { output, model: afterModel } = await execScript(gasModel, script);
    expect(output.kind).toBe("edits");
    const report = reportValue<{
      legId: string;
      calcId: string;
      layout: {
        sheetNumber: string;
        items: Array<{ id: string; kind: string; box: { xMm: number; yMm: number; widthMm: number; heightMm: number } }>;
        overlaps: Array<{ a: string; b: string; overlapAreaMm2: number }>;
        outOfBounds: Array<{ id: string; reason: string }>;
      };
    }>(output, "layout");
    expect(report.legId).toBe("legend-test");
    expect(report.calcId).toBe("calc-test");
    expect(report.layout.sheetNumber).toBe("P-901");
    expect(report.layout.items.some((i) => i.id === "legend-test" && i.kind === "legend" && i.box.widthMm > 50)).toBe(true);
    expect(report.layout.items.some((i) => i.id === "calc-test" && i.kind === "calc" && i.box.widthMm > 50)).toBe(true);
    expect(report.layout.overlaps).toEqual([]);
    expect(report.layout.outOfBounds).toEqual([]);

    // Confirm field_block items landed cleanly on the model with legend + useBuiltinFallback options
    const legEl = afterModel.elements["legend-test"];
    expect(legEl?.kind === "drawing_item" && legEl.block?.table?.kind).toBe("legend");
    expect(legEl?.kind === "drawing_item" && legEl.block?.table?.kind === "legend" && legEl.block.table.excludeSystemIds).toEqual(["study-water"]);
    const calcEl = afterModel.elements["calc-test"];
    expect(calcEl?.kind === "drawing_item" && calcEl.block?.calc?.options?.useBuiltinFallback).toBe(true);
  });

  test("Live MCP regressions: strictProvenance ignores incidental derived recomputation, inspectSheetLayout skips viewport-internal text, and markups lifecycle accepts single IDs", async () => {
    // 1. Build a gas model + add a confirmed determination governing the gas system + turn on strictProvenance
    const { model: gasModel } = await execScript(emptyModel(), fuelGasHybridExample);
    const gasSys = elementsOfKind(gasModel.elements, "mep_system")[0]!;
    expect(gasSys).toBeDefined();

    let strictModel: ModelState = {
      ...gasModel,
      settings: { ...gasModel.settings, strictProvenance: true },
    };
    const rec = withUpgradePolicy(() => true, () =>
      executeCommand(strictModel, {
        type: "record_determination",
        determinationId: "det-gas-locked",
        subject: { kind: "element", id: gasSys.id },
        key: "gas.pressure_basis",
        value: "2 PSI -> 7 in. w.c.",
        reasoning: "Basis for IFGC sizing",
        publicNote: "Hybrid 2 PSI -> 7 in. w.c.",
        decidedBy: "PE",
        decidedAt: "2026-11-29T00:00:00Z",
        confidence: "high",
        governs: [gasSys.id],
      }),
    );
    expect(rec.ok).toBe(true);
    if (rec.ok) strictModel = rec.model;

    // 2. Direct edit to the governed gas system MUST be refused under strictProvenance
    const refused = executeCommand(strictModel, {
      type: "set_system_design",
      systemId: gasSys.id,
      design: { pipe: { gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5 } },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toMatch(/Strict provenance enforcement refused/i);
    }

    // 3. Unrelated DCW route + supersede det-gas-locked followed by set_system_design in same script + inspectSheetLayout + single-string markups lifecycle MUST succeed
    const gasSheet = elementsOfKind(strictModel.elements, "sheet")[0]!;
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: {
        levels: true,
        kinds: ["sheet", "view", "viewport", "drawing_item", "part", "part_type", "mep_system", "run_segment", "run_fitting", "load_point", "determination"],
      },
      run(ctx) {
        const lvl = ctx.model.levels()[0]!;
        routes.along(ctx, {
          id: "dcw-unrelated",
          level: lvl.id,
          domain: "pipe",
          size: routes.pipe(units.in(2), "copper"),
          system: { id: "sys-dcw-unrel", kind: "domestic_cold_water", name: "Domestic Cold Water" },
          height: units.ft(3),
          points: [{ x: units.ft(40), y: units.ft(10) }, { x: units.ft(55), y: units.ft(10) }],
        });
        const newDetId = ctx.decisions.supersede({
          determinationId: "det-gas-locked",
          value: "Updated 2 PSI -> 7 in. w.c.",
          reasoning: "Verified IFGC sizing before updating system design",
          publicNote: "Updated gas pressure basis",
          decidedBy: "PE",
        });
        ctx.edit({
          type: "set_system_design",
          systemId: gasSys.id,
          design: { pipe: { gasType: "natural", inletPressureInWc: 55.4, allowableDropInWc: 27.7 } },
        });
        const layout = documents.inspectSheetLayout(ctx, gasSheet.number);
        const mkId = markups.cloud(ctx, gasSheet.number, {
          id: "mk-single-id",
          min: { x: 40, y: 40 },
          max: { x: 160, y: 110 },
          note: "Single ID check",
        });
        markups.markAddressed(ctx, mkId, { note: "Addressed" });
        markups.resolve(ctx, mkId, { note: "Resolved" });
        markups.reopen(ctx, mkId);
        ctx.report("checked", { overlaps: layout.overlaps, mkId, newDetId });
      },
    });
    const { output, model: afterModel } = await execScript(strictModel, script);
    expect(output.kind).toBe("edits");
    const checked = reportValue<{ overlaps: unknown[]; mkId: string; newDetId: string }>(output, "checked");
    expect(checked.overlaps).toEqual([]);
    if (output.kind === "edits") {
      expect(output.decisionImpacts?.some((d) => d.id === "det-gas-locked" && d.superseded === true && d.supersededBy === checked.newDetId)).toBe(true);
    }
    const mk = afterModel.elements[checked.mkId];
    expect(mk?.kind === "drawing_item" && mk.markup?.status).toBe("open");
  });

  test("Storybook & Knowledge Graph closeout: progressive disclosure caps, enforced script Storybook updates, auto-recorded change notes, rich refusal notes, and service_link slice hydration", async () => {
    // 1. Build a strictProvenance gas model with a locked determination carrying BOTH publicNote and privateNote
    const { model: gasModel } = await execScript(emptyModel(), fuelGasHybridExample);
    const gasSys = elementsOfKind(gasModel.elements, "mep_system")[0]!;
    let strictModel: ModelState = {
      ...gasModel,
      settings: { ...gasModel.settings, strictProvenance: true },
    };
    const rec = withUpgradePolicy(() => true, () =>
      executeCommand(strictModel, {
        type: "record_determination",
        determinationId: "det-gas-basis-1",
        subject: { kind: "element", id: gasSys.id },
        key: "gas_pressure_architecture",
        title: "Hybrid 2 PSI -> 7 in. w.c.",
        value: "2 PSI -> 7 in. w.c.",
        reasoning: "Keeps main trunk at 1-1/4 in. black steel",
        publicNote: "Hybrid 2 psi main to interior line regulator per IFGC 402.4.",
        privateNote: "INTERNAL-SECRET-MARGIN-DO-NOT-LEAK",
        decidedBy: "K. Engineer, PE",
        decidedAt: "2026-11-29T00:00:00Z",
        confidence: "high",
      }),
    );
    expect(rec.ok).toBe(true);
    if (rec.ok) strictModel = rec.model;

    // 2. Direct unsuperseded edit refusal MUST surface publicNote & decidedBy, and NEVER leak privateNote
    const refused = executeCommand(strictModel, {
      type: "set_system_design",
      systemId: gasSys.id,
      design: { pipe: { gasType: "natural", inletPressureInWc: 7, allowableDropInWc: 0.5 } },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.message).toContain("Hybrid 2 psi main to interior line regulator per IFGC 402.4.");
      expect(refused.error.message).toContain("K. Engineer, PE");
      expect(refused.error.message).not.toContain("INTERNAL-SECRET-MARGIN-DO-NOT-LEAK");
    }

    // 3. Under strictProvenance, mutating script WITHOUT ctx.note / ctx.decisions.record MUST be refused
    const noNoteScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["mep_system"] },
      run(ctx) {
        const lvl = ctx.model.levels()[0]!;
        routes.along(ctx, {
          id: "dcw-no-note",
          level: lvl.id,
          domain: "pipe",
          size: routes.pipe(units.in(1.5), "copper"),
          system: { id: "sys-dcw-note-test", kind: "domestic_cold_water", name: "DCW" },
          height: units.ft(3),
          points: [{ x: units.ft(10), y: units.ft(10) }, { x: units.ft(20), y: units.ft(10) }],
        });
      },
    });
    await expect(execScript(strictModel, noNoteScript)).rejects.toThrow(/must update the Storybook/i);

    // 4. Mutating script WITH ctx.note({ publicNote }) MUST succeed AND auto-append an advisory `script.change_note` chapter
    const withNoteScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["mep_system"] },
      run(ctx) {
        ctx.note({ publicNote: "Added 1-1/2 in. copper DCW branch for breakroom.", privateNote: "PRIVATE-SCRIPT-NOTE" });
        const lvl = ctx.model.levels()[0]!;
        routes.along(ctx, {
          id: "dcw-with-note",
          level: lvl.id,
          domain: "pipe",
          size: routes.pipe(units.in(1.5), "copper"),
          system: { id: "sys-dcw-note-test", kind: "domestic_cold_water", name: "DCW" },
          height: units.ft(3),
          points: [{ x: units.ft(10), y: units.ft(10) }, { x: units.ft(20), y: units.ft(10) }],
        });
      },
    });
    const { output: out1, model: afterNote1 } = await execScript(strictModel, withNoteScript);
    expect(out1.kind).toBe("edits");
    if (out1.kind === "edits") expect(out1.publicNote).not.toContain("PRIVATE-SCRIPT-NOTE");
    const changeNotes = elementsOfKind(afterNote1.elements, "determination").filter(
      (d) => d.determination.key === "script.change_note",
    );
    expect(changeNotes.length).toBeGreaterThanOrEqual(2);
    expect(changeNotes.some((d) => d.determination.publicNote?.includes("breakroom"))).toBe(true);
    // #275: the private note is saved with the change note in the model.
    expect(changeNotes.some((d) => d.determination.privateNote === "PRIVATE-SCRIPT-NOTE")).toBe(true);

    // 5. Follow-up script on the SAME DCW system MUST NOT be deadlocked by the advisory `script.change_note`
    const followUpScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["mep_system", "run_segment"] },
      run(ctx) {
        ctx.note({ publicNote: "Extended DCW branch 6 ft east." });
        const lvl = ctx.model.levels()[0]!;
        routes.along(ctx, {
          id: "dcw-follow-up",
          level: lvl.id,
          domain: "pipe",
          size: routes.pipe(units.in(1), "copper"),
          system: { id: "sys-dcw-note-test", kind: "domestic_cold_water", name: "DCW" },
          height: units.ft(3),
          points: [{ x: units.ft(20), y: units.ft(10) }, { x: units.ft(26), y: units.ft(10) }],
        });
      },
    });
    const { output: out2, model: afterNote2 } = await execScript(afterNote1, followUpScript);
    expect(out2.kind).toBe("edits");

    // 6. Progressive Storybook & Knowledge Graph queries (`storybook`, `why`, `dependsOn`) respect caps and strip privateNote
    const inspectScript = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["mep_system", "determination"] },
      run(ctx) {
        const page = ctx.decisions.storybook({ limit: 1 });
        const gasOnly = ctx.decisions.storybook({ subjectId: gasSys.id, limit: 10 });
        const whyAns = ctx.decisions.why(gasSys.id, { limit: 5 });
        const depAns = ctx.decisions.dependsOn(gasSys.id, { limit: 5 });
        ctx.report("graph", { page, gasOnly, whyAns, depAns });
      },
    });
    const { output: outInspect } = await execScript(afterNote2, inspectScript);
    const graphReport = reportValue<{
      page: { strictProvenance: boolean; returned: number; more: number; entries: Array<{ id: string }> };
      gasOnly: { entries: Array<{ id: string; publicNote?: string }> };
      whyAns: { target: { id: string }; storybook: Array<{ id: string }> };
      depAns: { targetIds: string[]; decisions: Array<{ id: string }> };
    }>(outInspect, "graph");
    expect(graphReport.page.strictProvenance).toBe(true);
    expect(graphReport.page.returned).toBe(1);
    expect(graphReport.page.more).toBeGreaterThanOrEqual(1);
    expect(graphReport.gasOnly.entries.some((e) => e.id === "det-gas-basis-1")).toBe(true);
    expect(JSON.stringify(graphReport)).not.toContain("INTERNAL-SECRET-MARGIN-DO-NOT-LEAK");
    expect(graphReport.whyAns.target.id).toBe(gasSys.id);
    expect(graphReport.whyAns.storybook.some((e) => e.id === "det-gas-basis-1")).toBe(true);
    expect(graphReport.depAns.decisions.some((d) => d.id === "det-gas-basis-1")).toBe(true);

    // 7. Reference docs index all new progressive Storybook & Knowledge Graph helpers
    const refNames = searchReference("storybook").map((r) => (r.kind === "function" ? r.name : ""));
    expect(refNames).toContain("ctx.decisions.storybook");
    expect(refNames).toContain("ctx.note");
    const graphRefNames = searchReference("knowledge graph").map((r) => (r.kind === "function" ? r.name : ""));
    expect(graphRefNames).toContain("ctx.decisions.why");
    expect(graphRefNames).toContain("ctx.decisions.dependsOn");
  });
});
