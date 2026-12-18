// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Unit tests for script-first EnergyPlus 26.1 compilation, epJSON export target,
 * `thermal.runEnergyPlus`, and `bim-mcp` `createAnalysisRunner` /
 * `createEnergyPlusAnalysisHandler` (permitzip/mutinybim#852).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SITE,
  SITE_ID,
  asElementId,
  asRevision,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type SiteElement,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import {
  ENERGYPLUS_NATIVE_ENGINE,
  createAnalysisRunner,
  createDefaultThermalAnalysisRunner,
  createEnergyPlusAnalysisHandler,
  type AnalysisEngineHandler,
} from "@permitzip/bim-mcp";
import { EPJSON_EXPORT_TARGET, registerEpJsonExportTarget } from "@permitzip/bim-pack-thermal";
import { ScriptRunError, defineScript, runScript, searchReference, sliceModel, thermal, type CompileEpJsonResult } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
  registerEpJsonExportTarget();
});

function buildSampleOfficeModel(trueNorthDeg = 30): ModelState {
  const site: SiteElement = {
    ...DEFAULT_SITE,
    id: asElementId(SITE_ID),
    version: 1,
    authoredRev: {},
    trueNorthDeg,
    location: {
      latitudeDeg: 37.54,
      longitudeDeg: -77.43,
      elevationMm: 50_000,
      timeZoneOffsetHours: -5,
      label: "demo-site",
    },
    climate: {
      climateZone: "4A",
      stationId: "DEMO-SITE",
      stationName: "Demo Site Weather Station",
    },
  };

  let model: ModelState = {
    modelId: "sample-office",
    revision: asRevision(0),
    elements: { [site.id]: site },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };

  const apply = (cmd: Command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };

  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({ type: "create_level", levelId: asElementId("L2"), name: "Level 2", elevationMm: 3600 });
  apply({
    type: "create_elements",
    idPrefix: "w",
    levelId: asElementId("L1"),
    kind: "wall",
    points: [
      { x: 0, y: 0 },
      { x: 8000, y: 0 },
      { x: 8000, y: 5000 },
      { x: 0, y: 5000 },
    ],
    closed: true,
    size: { thicknessMm: 250, heightMm: 3600 },
  });
  apply({
    type: "place_space_in_walls",
    spaceId: asElementId("sp-101"),
    levelId: asElementId("L1"),
    seed: { x: 4000, y: 2500 },
    number: "101",
    name: "Sample Office",
  });
  apply({
    type: "create_hosted",
    elementId: asElementId("win-101"),
    kind: "opening",
    openingType: "window",
    hostId: asElementId("w-1"),
    s: 4000,
    side: 1,
    size: { widthMm: 2400, heightMm: 1600 },
    values: { "architecture.thermal_transmittance": 1.98, "architecture.shgc": 0.34 },
  });

  return model;
}

describe("Script-first EnergyPlus 26.1 runner and epJSON export (#852)", () => {
  it.each(["interzone wall", "interzone walls"])("finds the EnergyPlus compiler first for %s", query => {
    expect(searchReference(query)[0]).toMatchObject({ kind: "function", name: "thermal.compileEpJson" });
  });

  it("thermal.compileEpJson compiles synchronously in-script with report-safe summary, assemblies, and true north", async () => {
    const model = buildSampleOfficeModel(30);
    let capturedFull: CompileEpJsonResult | undefined;
    let capturedCompact: CompileEpJsonResult | undefined;

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const compiled = thermal.compileEpJson(ctx);
        capturedFull = compiled;
        const compact = thermal.compileEpJson(ctx, { includeEpJson: false, maxAssemblies: 2 });
        capturedCompact = compact;
        ctx.report("Sample Office epJSON", {
          summary: compact.summary,
          buildingNorthAxisDeg: compact.buildingNorthAxisDeg,
          assemblyCount: Object.keys(compact.surfaceThermalAssemblies).length,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "test-compile-epjson",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    expect(out.report).toHaveLength(1);

    expect(capturedFull).toBeDefined();
    expect(capturedFull?.epJson).toBeDefined();
    expect(capturedFull?.summary.valid).toBe(true);
    expect(capturedFull?.summary.validationErrors).toEqual([]);
    expect(capturedFull?.summary.counts.zones).toBeGreaterThanOrEqual(1);
    expect(capturedFull?.summary.counts.surfaces).toBeGreaterThanOrEqual(4);
    expect(capturedFull?.summary.counts.fenestrations).toBeGreaterThanOrEqual(1);
    expect(capturedFull?.buildingNorthAxisDeg).toBe(330);
    expect(Object.keys(capturedFull?.surfaceThermalAssemblies ?? {}).length).toBeGreaterThanOrEqual(4);

    expect(capturedCompact?.epJson).toBeUndefined();
    expect(Object.keys(capturedCompact?.surfaceThermalAssemblies ?? {}).length).toBeLessThanOrEqual(2);
    expect(capturedCompact?.summary.truncatedAssemblies).toBe(true);
  });

  it("thermal.exportEpJson queues epjson export requests and EXPORT_TARGET_POINT writes deterministic epJSON bytes", async () => {
    const model = buildSampleOfficeModel(15);

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        thermal.exportEpJson(ctx, {
          label: "Sample Office EnergyPlus Export",
          fileName: "sample-office",
        });
        thermal.exportEpJson(ctx, {
          level: "Level 1",
          fileName: "sample-office-l1.epjson",
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "test-export-epjson",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    expect(out.exports).toHaveLength(2);
    expect(out.exports?.[0]).toEqual({
      target: "epjson",
      scope: { kind: "model" },
      label: "Sample Office EnergyPlus Export",
      fileName: "sample-office.epjson",
    });
    expect(out.exports?.[1]).toEqual({
      target: "epjson",
      scope: { kind: "level", levelId: "L1" },
      label: "Level 1 (EPJSON)",
      fileName: "sample-office-l1.epjson",
    });

    expect(EPJSON_EXPORT_TARGET.id).toBe("epjson");
    const first = exportTo("epjson", {
      model,
      project: { id: "demo-site", name: "Sample Office" },
      timeStamp: "2026-01-01T00:00:00.000Z",
      scope: { kind: "model" },
      fileName: "sample-office.epjson",
    });
    const second = exportTo("epjson", {
      model,
      project: { id: "demo-site", name: "Sample Office" },
      timeStamp: "2026-01-01T00:00:00.000Z",
      scope: { kind: "model" },
      fileName: "sample-office.epjson",
    });

    expect(first.row.mediaType).toBe("application/json");
    expect(first.row.fileName).toBe("sample-office.epjson");
    expect(first.row.digest).toBe(second.row.digest);

    const parsed = JSON.parse(new TextDecoder().decode(first.bytes)) as Record<string, Record<string, unknown>>;
    expect(parsed.Version).toBeDefined();
    expect(parsed.Zone).toBeDefined();
    expect(parsed["BuildingSurface:Detailed"]).toBeDefined();
  });

  it("thermal.runEnergyPlus queues energyplus_native ctx.analyze requests and validates runPeriod", async () => {
    const model = buildSampleOfficeModel(0);

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        thermal.runEnergyPlus(ctx, {
          label: "Annual Sample Office Run",
          weatherId: "demo-site-tmy3",
          designDayOnly: false,
          runPeriod: { beginMonth: 1, beginDay: 1, endMonth: 12, endDay: 31 },
          writeback: true,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads),
      values: {},
      scriptHash: "test-run-energyplus",
    });

    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    expect(out.analyses).toHaveLength(1);
    expect(out.analyses?.[0]).toEqual({
      engine: ENERGYPLUS_NATIVE_ENGINE,
      label: "Annual Sample Office Run",
      writeback: true,
      options: {
        designDayOnly: false,
        writeback: true,
        weatherId: "demo-site-tmy3",
        runPeriod: { beginMonth: 1, beginDay: 1, endMonth: 12, endDay: 31 },
      },
    });

    const invalidScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        thermal.runEnergyPlus(ctx, {
          runPeriod: { beginMonth: 13, beginDay: 1, endMonth: 12, endDay: 31 },
        });
      },
    });

    await expect(
      runScript(invalidScript, {
        slice: sliceModel(model, invalidScript.manifest.reads),
        values: {},
        scriptHash: "test-invalid-run-period",
      }),
    ).rejects.toThrow(ScriptRunError);
  });

  it("createAnalysisRunner dispatches to mocked EnergyPlus worker with Bearer auth and emits energyplus_native writeback commands", async () => {
    const model = buildSampleOfficeModel(20);
    const seenRequests: Array<{ url: string; auth: string | null; weatherId: string | null; body: Record<string, unknown> }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
      const headerMap = new Map(Object.entries(rawHeaders).map(([k, v]) => [k.toLowerCase(), v]));
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
      seenRequests.push({
        url,
        auth: headerMap.get("authorization") ?? null,
        weatherId: headerMap.get("x-weather-id") ?? null,
        body,
      });

      const payload = {
        engineVersion: "26.1.0",
        summaryJson: {
          spaces: [
            {
              spaceId: "sp-101",
              coolingSensibleW: 4200,
              coolingLatentW: 800,
              coolingTotalW: 5000,
              heatingTotalW: 3100,
              supplyAirflowM3PerS: 0.32,
              outdoorAirM3PerS: 0.05,
            },
          ],
        },
      };
      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      } as unknown as Response;
    };

    const runner = createAnalysisRunner([
      createEnergyPlusAnalysisHandler({
        workerUrl: "https://thermal-worker.example.test",
        workerApiKey: "cnsa-demo-secret",
        fetchImpl: mockFetch,
      }),
    ]);

    const requests = [
      {
        engine: ENERGYPLUS_NATIVE_ENGINE,
        label: "Design Day Writeback",
        options: { weatherId: "demo-site-tmy3", designDayOnly: true, writeback: true },
        writeback: true,
      },
    ];

    // dryRun: true must not return or execute writebackCommands
    const dryResults = await runner({
      extra: {},
      projectId: "demo-site",
      modelId: model.modelId,
      model,
      requests,
      dryRun: true,
    });
    expect(dryResults).toHaveLength(1);
    expect(dryResults[0]?.status).toBe("completed");
    expect(dryResults[0]?.summary?.calculationMethod).toBe("energyplus_native");
    expect(dryResults[0]?.writebackCommands).toBeUndefined();

    // dryRun: false returns deterministic writebackCommands tagged with energyplus_native
    const liveResults = await runner({
      extra: {},
      projectId: "demo-site",
      modelId: model.modelId,
      model,
      requests,
      dryRun: false,
    });

    expect(seenRequests.length).toBe(2);
    expect(seenRequests[0]?.url).toBe("https://thermal-worker.example.test/v1/run");
    expect(seenRequests[0]?.auth).toBe("Bearer cnsa-demo-secret");
    expect(seenRequests[0]?.weatherId).toBe("demo-site-tmy3");
    expect(seenRequests[0]?.body.epJson).toBeDefined();

    const live = liveResults[0];
    expect(live?.status).toBe("completed");
    expect(live?.summary?.calculationMethod).toBe("energyplus_native");
    expect(live?.writebackCommands?.length).toBeGreaterThan(0);

    // Apply emitted writeback commands to verify they are valid kernel commands
    let updated = model;
    for (const cmd of live?.writebackCommands ?? []) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(updated, cmd));
      expect(applied.ok).toBe(true);
      if (applied.ok) updated = applied.model;
    }

    const lp = updated.elements[asElementId("lp:thermal:sp-101")];
    expect(lp?.kind).toBe("load_point");
    if (lp?.kind === "load_point") {
      expect(lp.basis).toBe("calc");
      expect(lp.source?.ref).toContain("thermal:energyplus_native:");
    }

    // Verify optional writebackExecutor is invoked only when !dryRun && writeback
    const executorCalls: number[] = [];
    const runnerWithExecutor = createAnalysisRunner([
      createEnergyPlusAnalysisHandler({
        workerUrl: "https://thermal-worker.example.test",
        fetchImpl: mockFetch,
        writebackExecutor: async ({ commands }) => {
          executorCalls.push(commands.length);
          return { writtenBackCount: commands.length, writtenBackRevision: 4 };
        },
      }),
    ]);

    const execRes = await runnerWithExecutor({
      extra: {},
      projectId: "demo-site",
      modelId: model.modelId,
      model,
      requests,
      dryRun: false,
    });
    expect(executorCalls).toEqual([1]);
    expect(execRes[0]?.writtenBackCount).toBe(1);
    expect(execRes[0]?.writtenBackRevision).toBe(4);
  });

  it("fails closed when no EnergyPlus worker is configured or when an unregistered engine is requested", async () => {
    const model = buildSampleOfficeModel(0);

    const unconfigured = createDefaultThermalAnalysisRunner({ workerUrl: "" });
    const failed = await unconfigured({
      extra: {},
      projectId: "demo-site",
      modelId: model.modelId,
      model,
      requests: [{ engine: ENERGYPLUS_NATIVE_ENGINE, label: "Unconfigured Run", writeback: true }],
      dryRun: false,
    });

    expect(failed).toHaveLength(1);
    expect(failed[0]?.status).toBe("failed");
    expect(failed[0]?.error).toMatch(/MUTINYBIM_THERMAL_WORKER_URL/i);
    expect(failed[0]?.writebackCommands).toBeUndefined();

    const customHandler: AnalysisEngineHandler = {
      engine: "sample_custom_engine",
      async execute({ request }) {
        return {
          engine: request.engine,
          status: "completed",
          summary: { ok: true },
        };
      },
    };
    const registryRunner = createAnalysisRunner([customHandler]);

    const mixed = await registryRunner({
      extra: {},
      projectId: "demo-site",
      modelId: model.modelId,
      model,
      requests: [
        { engine: "sample_custom_engine" },
        { engine: "unregistered_cfd_v1" },
      ],
      dryRun: false,
    });

    expect(mixed[0]?.status).toBe("completed");
    expect(mixed[1]?.status).toBe("failed");
    expect(mixed[1]?.error).toContain("unregistered_cfd_v1");
  });
});
