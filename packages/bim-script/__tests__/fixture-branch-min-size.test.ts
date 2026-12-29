/**
 * @jest-environment node
 *
 * IPC Table 604.5 gives each fixture's supply a minimum size, and 604.5 has
 * that supply reach to within 30 in. of the fixture: every pipe that serves
 * only that fixture, from the main it tees off to the fixture, is at least the
 * table's size. `plumbing.size_system` held the minimum only on the piece that
 * ends at the fixture. On domestic-water-recirc-pressure-loss the three-
 * compartment sink's branch (connect_into draws it in three pieces, through two
 * elbows) came out 1/2" at the sink and 3/8" for the two pieces back to the
 * main, on cold and hot water.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, runNeighbours, withUpgradePolicy, type ModelState, type PartInstance, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, type ScriptOutput } from "@permitzip/bim-script";
import waterExample from "../examples/domestic-water-recirc-pressure-loss";

installFirstPartyAddOns();

const IN = 25.4;

async function build(): Promise<ModelState> {
  const empty: ModelState = { modelId: "fixture-min", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = (await runScript(waterExample, { slice: sliceModel(empty, waterExample.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:fixture-min" })) as ScriptOutput;
  return applyEdits(empty, output);
}

function applyEdits(empty: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") throw new Error("the example made no edits");
  let model = empty;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(model, cmd);
          if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
          model = res.model;
        }
      }
    },
  );
  return model;
}

/** The pieces connect_into drew from a fixture's connector to the main: every segment sharing the id prefix of the one on the fixture. */
function branchTo(model: ModelState, mark: string, systemId: string): RunSegment[] {
  const fixture = Object.values(model.elements).find((e): e is PartInstance => e.kind === "part" && e.mark === mark);
  const segs = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment" && e.systemId === systemId);
  // The fixture's connector joins a pipe directly, or through a fitting (an adapter to the connector's size).
  const port = `${fixture?.id}#${systemId === "dcw-1" ? "cw" : "hw"}`;
  const near = runNeighbours(model.elements, port).flatMap((id) => (model.elements[id]?.kind === "run_fitting" ? [id, ...runNeighbours(model.elements, id)] : [id]));
  const atFixture = segs.find((s) => near.includes(s.id));
  if (!atFixture) throw new Error(`no ${systemId} pipe on ${mark}`);
  const prefix = atFixture.id.replace(/-s\d+$/, "-s");
  return segs.filter((s) => s.id.startsWith(prefix));
}

const inches = (s: RunSegment) => Math.round((s.size.shape === "pipe" ? s.size.nominalMm : 0) / IN * 1000) / 1000;

describe("Table 604.5: a fixture's minimum supply size holds back to the main", () => {
  let model: ModelState;
  beforeAll(async () => {
    model = await build();
  }, 120_000);

  it("the three-compartment sink's cold and hot branches are 1/2\" or more on every piece, not only at the sink", () => {
    for (const sys of ["dcw-1", "dhw-1"]) {
      const branch = branchTo(model, "SK-3", sys);
      expect(branch.length).toBeGreaterThanOrEqual(2);
      for (const s of branch) expect({ sys, id: s.id, inches: inches(s) >= 0.5 }).toEqual({ sys, id: s.id, inches: true });
    }
  });

  it("the measured supply requires a larger cold branch without imposing that size on the hot branch", () => {
    for (const s of branchTo(model, "L-1", "dcw-1")) expect(inches(s)).toBe(0.5);
    for (const s of branchTo(model, "L-1", "dhw-1")) expect(inches(s)).toBe(0.375);
  });

  it("a lavatory with the original fixed 65 psi supply still sizes down to its own 3/8-inch minimum", async () => {
    // Control for pressure. The worked example now uses the hydrant curve and its safety margin.
    const fixedSupply = defineScript({
      kind: "layout",
      parameters: {},
      reads: { kinds: ["mep_system", "service_catalog", "part_type"], calc: ["plumbing.size_system"] },
      run(ctx) {
        plumbing.setSystemDesign(ctx, "dcw-1", { staticPressurePsi: 65 });
        plumbing.sizeSystem(ctx, { system: "dcw-1", apply: true, plumbingEdition: "2021" });
      },
    });
    const out = await runScript(fixedSupply, { slice: sliceModel(model, fixedSupply.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:fixed-pressure" });
    const fixed = applyEdits(model, out as ScriptOutput);
    for (const sys of ["dcw-1", "dhw-1"]) {
      for (const s of branchTo(fixed, "L-1", sys)) expect(inches(s)).toBe(0.375);
      for (const s of branchTo(fixed, "SK-3", sys)) expect(inches(s)).toBeGreaterThanOrEqual(0.5);
    }
  }, 120_000);
});
