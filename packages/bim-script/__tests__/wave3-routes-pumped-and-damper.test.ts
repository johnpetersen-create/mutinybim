/**
 * @jest-environment node
 *
 * Wave 3 Slice M1 script-kit end-to-end tests (with first-party packs loaded):
 * - #839: `routes.along({ ..., pumped: true })`, auto-detected `routes.along`,
 *   and `routes.connectInto({ ..., pumped })` lifting discharge from a below-main
 *   pump into a sloped overhead gravity main with real plumbing drainage checks.
 * - #871: `mechanical.placeDamper` inline on a supply duct preserves downstream
 *   diffuser airflow upstream through the damper.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS,
  PUMPED_SEGMENT_KEY,
  builtinPartType,
  executeCommand,
  isPumpedSegment,
  validateModel,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type RunSegment,
} from "@permitzip/bim-kernel";
import {
  defineScript,
  equipment,
  mechanical,
  parts,
  routes,
  runScript,
  sliceModel,
  units,
  type ScriptDefinition,
  type ScriptOutput,
} from "../src";

installFirstPartyAddOns();

function baseModel(modelId = "wave3-script-m1"): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  return withUpgradePolicy(
    () => true,
    () => {
      const r = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    },
  );
}

async function runAndApply(model: ModelState, script: ScriptDefinition): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const output = await runScript(script, { slice, values: {}, scriptHash: "sha256:wave3-m1" });
  if (output.kind !== "edits") return { output, model };
  let cur = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const r = executeCommand(cur, cmd);
          if (!r.ok) throw new Error(`Command ${cmd.type} failed: ${r.error.message}`);
          cur = r.model;
        }
      }
    },
  );
  return { output, model: cur };
}

function seg(model: ModelState, id: string): RunSegment {
  const el = model.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`Expected run_segment ${id}, got ${el?.kind ?? "missing"}`);
  return el;
}

describe("Wave 3 M1 script kit (#839 pumped routing + #871 damper flow pass-through)", () => {
  it("routes.along and routes.connectInto lift sump pump discharge to an overhead gravity storm main under real drainage checks", async () => {
    const sumpType = builtinPartType("builtin:plumbing-sump-pump@1");
    expect(sumpType).not.toBeNull();

    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "run_fitting"] },
      run(ctx) {
        // Overhead 4" sloped storm main along y = 12 ft at 10 ft elevation, falling east at 1/8"/ft.
        const main = routes.along(ctx, {
          id: "stm",
          level: "L1",
          domain: "pipe",
          size: routes.pipe(units.in(4), "cast_iron"),
          system: { id: "sys-stm", kind: "storm", name: "Storm 1" },
          height: units.ft(10),
          slope: { rise: units.in(0.125), per: units.ft(1) },
          flow: "with_points",
          points: [
            { x: units.ft(0), y: units.ft(12) },
            { x: units.ft(30), y: units.ft(12) },
          ],
        });

        // Built-in Storm sump pump at floor elevation (top discharge faces +Z at 30")
        const sp1 = equipment.place(ctx, {
          id: "sp-1",
          type: "builtin:plumbing-sump-pump@1",
          level: "L1",
          at: { x: units.ft(10), y: units.ft(3) },
          mark: "SP-1",
        });

        // Auto-detected pumped connectInto rising up into the overhead storm main
        routes.connectInto(ctx, {
          id: "ci-auto",
          from: [{ elementId: sp1.id, port: "out" }],
          into: main.segment(1),
        });

        // Explicit pumped: true routes.along rising up from a second location into the overhead main
        routes.along(ctx, {
          id: "fm-explicit",
          level: "L1",
          domain: "pipe",
          size: routes.pipe(units.in(2), "cast_iron"),
          system: { id: "sys-stm", kind: "storm", name: "Storm 1" },
          height: units.ft(2),
          pumped: true,
          to: { kind: "run_branch", segmentId: main.segment(1) },
          points: [
            { x: units.ft(22), y: units.ft(3), height: units.ft(9.77) },
            { x: units.ft(22), y: units.ft(12) },
          ],
        });
      },
    });

    const { model } = await runAndApply(baseModel("wave3-839-script"), script);
    const autoSegs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("ci-auto-"));
    const explicitSegs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.id.startsWith("fm-explicit-"));
    expect(autoSegs.length).toBeGreaterThanOrEqual(2);
    expect(explicitSegs.length).toBeGreaterThanOrEqual(2);
    for (const s of [...autoSegs, ...explicitSegs]) {
      expect(s.values?.[PUMPED_SEGMENT_KEY]).toBe(true);
      expect(isPumpedSegment(s)).toBe(true);
    }
    expect(isPumpedSegment(seg(model, "stm-s1"))).toBe(false);
    expect(validateModel(model)).toEqual([]);
  });

  it("mechanical.placeDamper preserves downstream diffuser airflow upstream through the damper (#871)", async () => {
    const script = defineScript({
      kind: "layout",
      parameters: {},
      reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "run_fitting"] },
      run(ctx) {
        const ahuPart = parts.part("Air Handler", { type: "AHU-1", category: "mechanical_equipment" });
        ahuPart.box({ length: units.in(24), width: units.in(24), height: units.in(24) });
        ahuPart.connector("front", {
          id: "supply",
          label: "Supply",
          domain: "duct",
          systemKind: "supply_air",
          shape: "rect",
          width: units.in(20),
          height: units.in(12),
          flowDirection: "out",
        });

        const diffPart = parts.part("Supply Diffuser", { type: "20x12", category: "air_terminal" });
        diffPart.box({ length: units.in(12), width: units.in(20), height: units.in(24) });
        diffPart.connector("back", {
          id: "inlet",
          label: "Inlet",
          domain: "duct",
          systemKind: "supply_air",
          shape: "rect",
          width: units.in(20),
          height: units.in(12),
          flow: 600,
          flowDirection: "in",
        });

        ctx.edit({
          type: "save_part_types",
          label: "Wave 3 damper flow test parts",
          types: [
            { typeId: "test.wave3.ahu", definition: ahuPart.build() },
            { typeId: "test.wave3.diff", definition: diffPart.build() },
          ],
        });

        // 24" box placed at height 9 ft puts front/back connector centreline at 10 ft.
        const ahu = equipment.place(ctx, { id: "ahu-1", type: "test.wave3.ahu", level: "L1", at: { x: units.ft(0), y: units.ft(0) }, height: units.ft(9), mark: "AHU-1" });
        const diff = equipment.place(ctx, { id: "diff-1", type: "test.wave3.diff", level: "L1", at: { x: units.ft(16), y: units.ft(0) }, height: units.ft(9), mark: "SD-1" });

        const duct = routes.along(ctx, {
          id: "sa",
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(20), units.in(12)),
          system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
          height: units.ft(10),
          from: routes.atConnector(ahu.id, "supply"),
          to: routes.atConnector(diff.id, "inlet"),
          points: [],
        });

        mechanical.placeDamper(ctx, {
          id: "fd1",
          segment: duct.segment(1),
          at: units.ft(8),
          kind: "fire",
          mark: "FD-1",
        });
      },
    });

    const { model } = await runAndApply(baseModel("wave3-871-script"), script);
    expect(seg(model, "sa-s1").flow).toBe(600);
    expect(seg(model, "fd1-cut-s1").flow).toBe(600);
    expect(validateModel(model)).toEqual([]);
  });
});
