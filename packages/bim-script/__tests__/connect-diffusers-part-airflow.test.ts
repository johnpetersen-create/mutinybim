/**
 * @jest-environment node
 *
 * #1245: `mechanical.connectDiffusers` with `cfm` on a part-based air terminal
 * (class `mep.air_terminal`) whose type has no `airflow` instance parameter was
 * refused: "mechanical.airflow isn't a parameter of Part E1's class". The
 * Mechanical add-on now declares `mechanical.airflow` on `mep.air_terminal`
 * (one airflow key for its own terminal kind and for library parts), and a
 * part's connector with no declared flow carries it up the duct run.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { AIR_DEVICE_SCHEDULE } from "@permitzip/bim-pack-mechanical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  asElementId,
  builtinPartType,
  DEFAULT_SETTINGS,
  executeCommand,
  GLOBAL_PARTITION,
  loadPointId,
  type Command,
  scheduleV2Paper,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { defineScript, equipment, mechanical, parts, routes, runScript, sliceModel, units, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const GRILLE = "type:exhaust-grille-6x6";

/** A library exhaust grille drawn without an `airflow` instance parameter or a connector flow. */
function bareGrille(): PartTypeDefinition {
  const base = builtinPartType("builtin:exhaust-grille-12@1")?.definition;
  if (!base) throw new Error("no built-in exhaust grille");
  return {
    ...base,
    typeName: "6x6, 4\" neck",
    instanceParams: base.instanceParams.filter((p) => p.name !== "airflow"),
    connectors: base.connectors.map(({ flow: _flow, ...c }) => c),
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

/** The same grille whose type fixes 75 CFM at its neck (no instance parameter to change it). */
function fixedGrille(): PartTypeDefinition {
  const base = bareGrille();
  return { ...base, typeName: "6x6, fixed 75 CFM", connectors: base.connectors.map((c) => ({ ...c, flow: 75 })) };
}

const FIXED = "type:exhaust-grille-fixed";
const METRIC = "type:metric-airflow";
const SCALED = "type:scaled-airflow";
const UNBOUND = "type:unbound-airflow";
const FIXED_WITH_PARAM = "type:fixed-with-param";
const INDIRECT = "type:indirect-airflow";
const BOUND = "type:bound-airflow";
const WC = "builtin:water-closet-floor@1";

function model(): ModelState {
  let m: ModelState = { modelId: "issue-1245", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = withUpgradePolicy(
    () => true,
    () => {
      const r = executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    },
  );
  const type = (id: string, definition: PartTypeDefinition) => ({ id, kind: "part_type", version: 1, authoredRev: {}, partition: GLOBAL_PARTITION, definition }) as unknown as BimElement;
  const wc = builtinPartType(WC)?.definition;
  if (!wc) throw new Error("no built-in water closet");
  const bound = builtinPartType("builtin:exhaust-grille-12@1")?.definition;
  if (!bound) throw new Error("no built-in exhaust grille");
  const instanceParams = bound.instanceParams;
  return { ...m, elements: {
    ...m.elements, [GRILLE]: type(GRILLE, bareGrille()), [FIXED]: type(FIXED, fixedGrille()), [WC]: type(WC, wc),
    [BOUND]: type(BOUND, bound),
    [INDIRECT]: type(INDIRECT, {
      ...bound,
      instanceParams: [...instanceParams, { name: "neck_load", label: "Neck load", kind: "number", unit: "cfm", formula: "airflow" }],
      connectors: bound.connectors.map((c) => ({ ...c, flow: { param: "neck_load" } })),
    }),
    [METRIC]: type(METRIC, { ...bareGrille(), instanceParams: instanceParams.map((p) => p.name === "airflow" ? { ...p, unit: "L/s" } : p) }),
    [SCALED]: type(SCALED, {
      ...bound,
      instanceParams: [...instanceParams, { name: "neck_load", label: "Neck load", kind: "number", unit: "cfm", formula: "airflow * 2" }],
      connectors: bound.connectors.map((c) => ({ ...c, flow: { param: "neck_load" } })),
    }),
    [UNBOUND]: type(UNBOUND, { ...bareGrille(), instanceParams }),
    [FIXED_WITH_PARAM]: type(FIXED_WITH_PARAM, { ...fixedGrille(), instanceParams }),
  } };
}

function apply(m: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return m;
  let cur = m;
  withUpgradePolicy(
    () => true,
    () => {
      for (const b of output.batches) {
        for (const cmd of b.commands) {
          const r = executeCommand(cur, cmd);
          if (!r.ok) throw new Error(`${cmd.type}: ${r.error.message}`);
          cur = r.model;
        }
      }
    },
  );
  return cur;
}

const script = (cfm: number | undefined, typeId: string = GRILLE) =>
  defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["part_type", "part", "run_segment", "run_branch", "mep_system"] },
    parameters: {},
    run(ctx) {
      const ea = routes.along(ctx, {
        level: "L1",
        domain: "duct",
        size: routes.round(units.in(6)),
        system: { id: "ea-1245", kind: "exhaust_air", name: "Bath exhaust" },
        height: units.ft(10),
        points: [
          { x: units.ft(0), y: units.ft(0) },
          { x: units.ft(20), y: units.ft(0) },
        ],
      });
      const grilles = [8, 14].map((x, i) =>
        equipment.place(ctx, { level: "L1", type: typeId, at: { x: units.ft(x), y: units.ft(4) }, height: units.ft(9), mark: `E${i + 1}` }),
      );
      mechanical.connectDiffusers(ctx, {
        from: grilles.map((g) => ({ elementId: g.id, ...(cfm !== undefined ? { cfm } : {}) })),
        into: ea.segment(1),
      });
      ctx.report("grilles", grilles.map((g) => g.id));
    },
  });

async function run(cfm: number | undefined, typeId: string = GRILLE): Promise<{ output: ScriptOutput; model: ModelState }> {
  const m = model();
  const s = script(cfm, typeId);
  const output = await runScript(s, { slice: sliceModel(m, s.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"5".repeat(64)}` });
  return { output, model: apply(m, output) };
}

function grilleIds(output: ScriptOutput): string[] {
  return output.report?.find((r) => r.label === "grilles")?.value as string[];
}

function ductFlows(m: ModelState): number[] {
  return Object.values(m.elements)
    .filter((e): e is RunSegment => e.kind === "run_segment" && e.domain === "duct")
    .map((s) => s.flow)
    .sort((a, b) => b - a);
}

describe("connectDiffusers cfm on part air terminals without an airflow parameter (#1245)", () => {
  it("stores the design airflow as mechanical.airflow on each grille", async () => {
    const { output, model: m } = await run(50);
    for (const id of grilleIds(output)) {
      const part = m.elements[id] as BimElement & { values?: Record<string, unknown> };
      expect(part.kind).toBe("part");
      expect(part.values?.["mechanical.airflow"]).toBe(50);
    }
  });

  it("carries the grilles' airflow up the exhaust run", async () => {
    const { model: m } = await run(50);
    // The trunk upstream of both grilles carries both; nothing carries more.
    expect(Math.max(...ductFlows(m))).toBe(100);
  });

  it("moves the run's flow when a connected grille's airflow changes", async () => {
    const { output, model: m } = await run(50);
    const [first] = grilleIds(output);
    const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "set_element_values", elementIds: [first!], values: { "mechanical.airflow": 80 } }));
    if (!r.ok) throw new Error(r.error.message);
    expect(Math.max(...ductFlows(r.model))).toBe(130);
  });

  it("refuses, before any edit, a cfm on a grille whose type fixes its airflow at the neck", async () => {
    await expect(run(50, FIXED)).rejects.toThrow(/airflow fixed by its type at the neck connector/);
  });

  it("does not mistake a same-named instance parameter for control of a fixed connector", async () => {
    await expect(run(50, FIXED_WITH_PARAM)).rejects.toThrow(/airflow fixed by its type at the neck connector/);
  });

  it.each([BOUND, UNBOUND, INDIRECT])("carries the instance airflow into the run and schedule on %s", async (typeId) => {
    const { model: m, output } = await run(50, typeId);
    expect(Math.max(...ductFlows(m))).toBe(100);
    const paper = (model: ModelState) => JSON.stringify(scheduleV2Paper(model, AIR_DEVICE_SCHEDULE));
    expect(paper(m)).toContain('"100 CFM"');
    const id = grilleIds(output)[0]!;
    const edit = withUpgradePolicy(() => true, () => executeCommand(m, { type: "set_parameters", id, scope: "instance", values: { airflow: 80 } }));
    if (!edit.ok) throw new Error(edit.error.message);
    expect(Math.max(...ductFlows(edit.model))).toBe(130);
    expect(paper(edit.model)).toContain('"130 CFM"');
  });

  it("converts CFM to the grille's L/s parameter and back to the duct and schedule", async () => {
    const { model: m, output } = await run(50, METRIC);
    const grille = m.elements[grilleIds(output)[0]!];
    expect(grille?.kind === "part" && grille.values?.airflow).toBeCloseTo(23.59737, 5);
    expect(Math.max(...ductFlows(m))).toBeCloseTo(100);
    expect(JSON.stringify(scheduleV2Paper(m, AIR_DEVICE_SCHEDULE))).toContain('"100 CFM"');
  });

  it("rejects an override when the neck formula changes the requested CFM", async () => {
    await expect(run(50, SCALED)).rejects.toThrow(/connector.*50 CFM/);
  });

  it("refuses a negative cfm in words", async () => {
    await expect(run(-5)).rejects.toThrow(/give a design airflow of 0 CFM or more/);
  });

  it("control: a part that isn't an air terminal still refuses mechanical.airflow", () => {
    const m = model();
    const placed = withUpgradePolicy(() => true, () => executeCommand(m, { type: "place_part", partId: "wc-1", typeId: WC, levelId: "L1", position: { x: 0, y: 3000 }, mark: "WC-1" }));
    if (!placed.ok) throw new Error(placed.error.message);
    const r = withUpgradePolicy(() => true, () => executeCommand(placed.model, { type: "set_element_values", elementIds: ["wc-1"], values: { "mechanical.airflow": 50 } }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/mechanical\.airflow isn't a parameter of/);
  });

  it("control: grilles with no design airflow add nothing to the run", async () => {
    const { model: m } = await run(undefined);
    expect(Math.max(0, ...ductFlows(m))).toBe(0);
  });
});

function edit(m: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

async function revise(m: ModelState, terminals: { id: string; cfm: number; port?: string }[], reads: Parameters<typeof sliceModel>[1] = { all: true }, uncertified = false) {
  const s = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.report("revised", mechanical.setTerminalAirflow(ctx, { terminals }).terminals);
    },
  });
  const slice = sliceModel(m, s.manifest.reads, [], SERVER_FEATURES);
  const output = await runScript(s, { slice: uncertified ? { ...slice, complete: undefined } : slice, values: {}, scriptHash: `sha256:${"6".repeat(64)}` });
  if (output.kind !== "edits") throw new Error("Expected airflow edits");
  return { commands: output.batches.flatMap((b) => b.commands), rows: output.report?.[0]?.value, after: apply(m, output) };
}

describe("setTerminalAirflow on already routed terminals (#1340)", () => {
  it.each([[GRILLE, "set_element_values"], [BOUND, "set_parameters"], [METRIC, "set_parameters"]])("updates %s without reconnecting", async (type, command) => {
    const { output, model: before } = await run(50, type);
    const [id] = grilleIds(output);
    const { commands, rows, after } = await revise(before, [{ id: id!, cfm: 80 }]);
    expect(commands.map((c) => c.type)).toEqual([command]);
    expect(rows).toEqual([{ id, cfm: 80, upstream: { segmentId: expect.any(String), cfm: 130 } }]);
    const trunk = Object.values(after.elements).find((e) => e.kind === "run_segment" && e.flow === 130);
    expect(rows).toMatchObject([{ upstream: { segmentId: trunk?.id } }]);
    expect(Object.keys(after.elements).sort()).toEqual(Object.keys(before.elements).sort());
    expect(after.connections).toEqual(before.connections);
    for (const el of Object.values(before.elements)) {
      if (el.kind === "part" || el.kind === "run_segment") expect(after.elements[el.id]).toMatchObject({ links: el.links });
    }
  });

  it("reads the Mechanical add-on's terminal tree", async () => {
    const { rows } = await revise(createDemoModel("issue-1340"), [{ id: "sd-1", cfm: 410 }]);
    expect(rows).toEqual([{ id: "sd-1", cfm: 410, upstream: { segmentId: "seg-trunk", cfm: 710 } }]);
  });

  it("counts another grille's demand from the catalog and refuses a shadowed edit", async () => {
    const { output, model: m } = await run(50);
    const [first, second] = grilleIds(output);
    const catalog = edit(m, { type: "save_connection_type", entry: { designator: "EG-70", trade: "mechanical", quantities: { cfm: 70 } } });
    const linked = edit(catalog, { type: "set_parameters", id: second!, scope: "instance", values: { connection_type: "EG-70" } });
    const kinds = ["part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point"];
    const changes = [{ id: first!, cfm: 80 }];
    // A read of every run and part brings the connection types, so the other grille's 70 CFM counts whether or not the script names them.
    for (const read of [kinds, [...kinds, "service_catalog"]]) {
      const { rows, after } = await revise(linked, changes, { kinds: read });
      expect(rows).toMatchObject([{ upstream: { cfm: 150 } }]);
      expect(ductFlows(after)[0]).toBe(150);
    }
    await expect(revise(linked, [{ id: second!, cfm: 120 }])).rejects.toThrow(/connection type EG-70/i);
  });

  it("refuses an attached load point that replaces a grille's flow, but lets a sibling change", async () => {
    const { output, model: m } = await run(50);
    const [first, second] = grilleIds(output);
    const trunk = Object.values(m.elements).find((e) => e.kind === "run_segment" && e.flow === 100)!;
    const point = edit(m, { type: "create_load_point", points: [{ hostId: trunk.id, port: "end", values: { cfm: 30 } }] });
    const attached = edit(point, { type: "attach_part_to_load_point", loadPointId: loadPointId(trunk.id, "end"), partId: first! });
    await expect(revise(attached, [{ id: first!, cfm: 90 }])).rejects.toThrow(/load point.*lp:/i);
    const reads = { ids: [second!], levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point", "service_catalog"] };
    const { rows } = await revise(attached, [{ id: second!, cfm: 90 }], reads, true);
    expect(rows).toMatchObject([{ upstream: { cfm: 120 } }]);
  });

  it("requires a certified native tree and explains its registered CFM limit", async () => {
    const m = createDemoModel("native");
    await expect(revise(m, [{ id: "sd-1", cfm: 410 }], { all: true }, true)).rejects.toThrow(/complete duct tree/);
    await expect(revise(m, [{ id: "sd-1", cfm: 25000 }])).rejects.toThrow(/sd-1.*20000 CFM/);
  });

  it("refuses a cycle before editing a native terminal", async () => {
    const m = createDemoModel("cycle");
    const tap = m.elements["tap-1"];
    const run = m.elements["seg-run-1"];
    if (tap?.kind !== "tap" || !run) throw new Error("Missing branch");
    const elements = { ...m.elements, [tap.id]: { ...tap, hostId: run.id } };
    await expect(revise({ ...m, elements }, [{ id: "sd-1", cfm: 60 }])).rejects.toThrow(/contains a cycle/);
  });

  it("refuses a dangling host before editing a native terminal", async () => {
    const m = createDemoModel("dangling-host");
    const tap = m.elements["tap-1"];
    if (tap?.kind !== "tap") throw new Error("Missing branch");
    const elements = { ...m.elements, [tap.id]: { ...tap, hostId: asElementId("missing-trunk") } };
    await expect(revise({ ...m, elements }, [{ id: "sd-1", cfm: 60 }])).rejects.toThrow(/incomplete duct tree.*missing-trunk/i);
  });

  it("never reports a branch as the trunk when the host segment is missing, and stages no edits if caught", async () => {
    const { output, model: m } = await run(50);
    const [first, second] = grilleIds(output);
    const elements = { ...m.elements };
    for (const e of Object.values(elements)) if (e.kind === "run_segment" && e.flow === 100) delete elements[e.id];
    const broken = { ...m, elements };
    await expect(revise(broken, [{ id: first!, cfm: 80 }])).rejects.toThrow(/incomplete.*run/i);
    const caught = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        let message = "";
        try {
          mechanical.setTerminalAirflow(ctx, { terminals: [{ id: second!, cfm: 90 }, { id: first!, cfm: 80 }] });
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        ctx.report("caught", message);
      },
    });
    const res = await runScript(caught, { slice: sliceModel(broken, { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"7".repeat(64)}` });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("Expected caught incomplete run to return an empty edit output");
    expect(res.batches).toEqual([]);
    expect(String(res.report?.[0]?.value)).toMatch(/incomplete.*run/i);
  });

  it("refuses a source air terminal connector while letting the delivery connector change", async () => {
    const ft = units.ft;
    const inch = units.in;
    const setup = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type"] },
      parameters: {},
      run(ctx) {
        const grilles = (["out", "in"] as const).map((flowDirection, i) => {
          const type = `demo.transfer-${flowDirection}`;
          const g = parts.part("Transfer grille", { type, category: "air_terminal" });
          g.box({ length: inch(10), width: inch(10), height: inch(2) });
          g.connector("top", { id: "neck", label: "Neck", domain: "duct", systemKind: "mechanical.transfer_air", shape: "round", diameter: inch(6), flowDirection });
          g.terminalParams();
          ctx.edit({ type: "save_part_types", types: [{ typeId: type, definition: g.build() }] });
          return equipment.place(ctx, { type, level: "L1", mark: `TG-${i}`, at: { x: ft(2 + 6 * i), y: ft(4) }, height: ft(8), values: { airflow: 75 } });
        });
        routes.along(ctx, {
          level: "L1",
          domain: "duct",
          size: routes.round(inch(6)),
          system: { id: "jumper", kind: "mechanical.transfer_air" },
          from: grilles[0]!.connector("neck"),
          to: grilles[1]!.connector("neck"),
          height: ft(10),
          points: [{ x: ft(2), y: ft(4) }, { x: ft(8), y: ft(4) }],
        });
      },
    });
    const base = model();
    const out = await runScript(setup, { slice: sliceModel(base, setup.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"8".repeat(64)}` });
    if (out.kind !== "edits") throw new Error("Expected transfer-air setup edits");
    const m = apply(base, out);
    const byMark = (mark: string) => Object.values(m.elements).find((e) => e.kind === "part" && e.mark === mark)!;
    await expect(revise(m, [{ id: byMark("TG-0").id, cfm: 90 }])).rejects.toThrow(/acts as a source/i);
    const { rows, after } = await revise(m, [{ id: byMark("TG-1").id, cfm: 90 }]);
    expect(rows).toMatchObject([{ id: byMark("TG-1").id, cfm: 90, upstream: { cfm: 90 } }]);
    expect(ductFlows(after)).toEqual([90, 90, 90]);
  });

  it("refuses native Mechanical terminals in connectDiffusers before staging CFM edits", async () => {
    const m = edit(createDemoModel("mixed-connect"), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    const placed = edit(m, { type: "place_part", partId: "lib-1", typeId: GRILLE, partType: bareGrille(), levelId: "L1", position: { x: 0, y: 0 }, mark: "E9" });
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        let message = "";
        try {
          mechanical.connectDiffusers(ctx, {
            from: [{ elementId: "lib-1", cfm: 60 }, { elementId: "sd-1", cfm: 410 }],
            into: "seg-trunk",
          });
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        ctx.report("caught", message);
      },
    });
    const res = await runScript(script, { slice: sliceModel(placed, { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"9".repeat(64)}` });
    expect(res.kind).toBe("edits");
    if (res.kind !== "edits") throw new Error("Expected mixed connectDiffusers refusal to return an empty edit output");
    expect(res.batches).toEqual([]);
    expect(String(res.report?.[0]?.value)).toMatch(/Mechanical terminal.*setTerminalAirflow/);
  });

  it("counts and retunes only new connections when a source was already connected", async () => {
    const { output, model: m } = await run(50);
    const first = grilleIds(output)[0]!;
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const third = equipment.place(ctx, { level: "L1", type: GRILLE, at: { x: units.ft(4), y: units.ft(4) }, height: units.ft(9), mark: "E3" });
        const result = mechanical.connectDiffusers(ctx, { from: [{ elementId: first, cfm: 88 }, { part: third, cfm: 60 }], into: "nearest", id: "extra" });
        ctx.report("new", result.connectedCount);
      },
    });
    const res = await runScript(script, { slice: sliceModel(m, { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"4".repeat(64)}` });
    expect(res.report?.find(r => r.label === "new")?.value).toBe(1);
    expect(res.report?.find(r => /not all connected/.test(r.label))?.value).toMatch(/already connected/);
    expect(Math.max(...ductFlows(apply(m, res)))).toBe(160);
  });

  it.each(["connect", "retune"])("rolls back a caught %s refusal without consuming the caller's trial", async (operation) => {
    const { output, model: before } = await run(50, BOUND);
    const [first, second] = grilleIds(output);
    const type = before.elements[BOUND];
    if (type?.kind !== "part_type") throw new Error("Missing type");
    const instanceParams = type.definition.instanceParams.map((p) => p.name === "airflow" ? { ...p, max: 100 } : p);
    const m = { ...before, elements: { ...before.elements, [BOUND]: { ...type, definition: { ...type.definition, instanceParams } } } };
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        ctx.history.begin();
        try {
          if (operation === "connect") {
            mechanical.connectDiffusers(ctx, { from: [{ elementId: first!, cfm: 88 }], into: "missing-branch" });
          } else {
            mechanical.setTerminalAirflow(ctx, { terminals: [{ id: first!, cfm: 88 }, { id: second!, cfm: 101 }] });
          }
        } catch (err) {
          ctx.report("caught", err instanceof Error ? err.message : String(err));
        }
        ctx.report("retry", mechanical.setTerminalAirflow(ctx, { terminals: [{ id: second!, cfm: 60 }] }).terminals);
        ctx.history.commit();
      },
    });
    const res = await runScript(script, { slice: sliceModel(m, { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: `sha256:${"7".repeat(64)}` });
    if (res.kind !== "edits") throw new Error("Expected retry");
    expect(String(res.report?.[0]?.value)).toMatch(operation === "connect" ? /missing-branch|connect_into/ : /100|set_parameters/);
    expect(res.report?.[1]?.value).toMatchObject([{ upstream: { cfm: 110 } }]);
    expect(res.batches.flatMap((b) => b.commands)).toHaveLength(1);
    expect(Math.max(...ductFlows(apply(m, res)))).toBe(110);
  });

  it("identifies an unresolved formula and rejects a scaled neck even at zero", async () => {
    const { model: m, output } = await run(undefined, SCALED);
    const id = grilleIds(output)[0]!;
    await expect(revise(m, [{ id, cfm: 0 }])).rejects.toThrow(/neck.*formula/i);
    const type = m.elements[SCALED];
    if (type?.kind !== "part_type") throw new Error("Missing type");
    const def = type.definition;
    const instanceParams = def.instanceParams.map((p) => p.name === "neck_load" ? { ...p, formula: "airflow + extra" } : p);
    const broken = { ...m, elements: { ...m.elements, [SCALED]: { ...type, definition: { ...def, instanceParams } } } };
    await expect(revise(broken, [{ id, cfm: 60 }])).rejects.toThrow(/E1.*neck.*extra/);
  });

  it("reports the final shared trunk for every row, including zero CFM", async () => {
    const { output, model: m } = await run(50);
    const terminals = grilleIds(output).map((id, i) => ({ id, cfm: i * 72.5 }));
    const { rows, after } = await revise(m, terminals);
    expect(rows).toMatchObject(terminals.map((t) => ({ ...t, upstream: { cfm: 72.5 } })));
    expect(Math.max(...ductFlows(after))).toBe(72.5);
  });

  it("does not report a partial run or silently accept conflicting edits", async () => {
    const { output, model: m } = await run(50);
    const id = grilleIds(output)[0]!;
    const entry = { id, cfm: 80 };
    await expect(revise(m, [entry], { kinds: ["part"] })).rejects.toThrow(/reads.kinds/);
    await expect(revise(m, [entry, { id, cfm: 90 }])).rejects.toThrow(/only one design airflow/);
    await expect(revise(m, [{ id, cfm: -1 }])).rejects.toThrow(/0 CFM or more/);
    await expect(revise(m, [])).rejects.toThrow(/at least one terminal/);
  });

  it("sets an unrouted grille without creating a branch or inventing a run flow", async () => {
    const r = withUpgradePolicy(() => true, () => executeCommand(model(), {
      type: "place_part", partId: "loose", typeId: GRILLE, levelId: "L1", position: { x: 0, y: 3000 }, mark: "E3",
    }));
    if (!r.ok) throw new Error(r.error.message);
    const { rows, after } = await revise(r.model, [{ id: "loose", cfm: 60 }]);
    expect(rows).toEqual([{ id: "loose", cfm: 60, upstream: null }]);
    expect(ductFlows(after)).toEqual([]);
  });

  it("refuses fixed necks even when the family exposes an airflow field", async () => {
    const { output, model: m } = await run(undefined, FIXED_WITH_PARAM);
    const id = grilleIds(output)[0]!;
    await expect(revise(m, [{ id, cfm: 80 }])).rejects.toThrow(/airflow fixed by its type.*instance parameter\.$/);
    await expect(revise(m, [{ id, port: "wrong", cfm: 80 }])).rejects.toThrow(/duct connector/);
  });
});
