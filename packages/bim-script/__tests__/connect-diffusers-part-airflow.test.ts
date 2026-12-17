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
import { AIR_DEVICE_SCHEDULE } from "@permitzip/bim-pack-mechanical";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  builtinPartType,
  DEFAULT_SETTINGS,
  executeCommand,
  GLOBAL_PARTITION,
  scheduleV2Paper,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { defineScript, equipment, mechanical, routes, runScript, sliceModel, units, type ScriptOutput } from "../src";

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
