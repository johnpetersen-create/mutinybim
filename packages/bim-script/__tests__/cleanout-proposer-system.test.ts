/**
 * @jest-environment node
 *
 * MutinyBench FR-15: "Check cleanout spacing on the sanitary, 50 ft max
 * between cleanouts, and add whatever's missing" on the plumbing-riser
 * example. `plumbing.proposeCleanouts(ctx, { system: "san-1", spacing: 50 ft })`
 * proposed one cleanout at the upper end of the Level 2 branch and none on
 * the 59 ft building drain under the requested 50 ft limit. After the proposer
 * applies its cleanouts, the check has nothing left to flag, and no cleanout
 * lands on a fixture's own short drain (its trap is the way in).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { serverProtocol } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type PartInstance, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, plumbing, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import plumbingRiserExample from "../examples/plumbing-riser";
import { bindWorking } from "../src/working";

installFirstPartyAddOns();

const FT = 304.8;

function applyOutput(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") return model;
  let current = model;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(current, cmd);
          if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
          current = res.model;
        }
      }
    },
  );
  return current;
}

async function run(model: ModelState, script: ScriptDefinition): Promise<{ output: ScriptOutput; model: ModelState }> {
  const output = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sha256:cleanout-system" })) as ScriptOutput;
  return { output, model: applyOutput(model, output) };
}

function cleanoutChecks(model: ModelState): string[] {
  const engine = new LintEngine(activeLintRules());
  engine.build(model);
  return engine
    .check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } })
    .filter((f) => f.rule === "cleanout-required-missing")
    .map((f) => f.message);
}

const proposeOnSanitary = defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type", "service_catalog"], partTypes: ["*"] },
  parameters: {},
  run(ctx) {
    const res = plumbing.proposeCleanouts(ctx, { system: "san-1", spacing: units.ft(50), apply: true });
    ctx.report("Cleanouts", { spots: res.spots, placed: res.placedIds, notes: res.notes });
  },
});

describe("FR-15: plumbing.proposeCleanouts on a system proposes what the cleanout check flags", () => {
  it("plumbing-riser: the 59 ft building drain gets its cleanout, the stack its base one, and the check is then clear", async () => {
    const empty: ModelState = { modelId: "fr15", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const { model: drawn } = await run(empty, plumbingRiserExample);
    // The IPC 2021 default has a 100 ft interval (708.1.1) and no stack-base requirement (#1303).
    expect(cleanoutChecks(drawn).some((m) => /Base of drainage stack/.test(m))).toBe(false);
    expect(cleanoutChecks(drawn).some((m) => /runs 59'-[\d /"]+ without a cleanout/.test(m))).toBe(false);
    // A per-call 50 ft interval still proposes a cleanout without changing the project profile.
    const requested = await run(drawn, proposeOnSanitary);
    expect(requested.output.report?.find((r) => r.label === "Cleanouts")?.value).toMatchObject({
      spots: expect.arrayContaining([expect.objectContaining({ spot: "spacing" })]),
      notes: [],
    });
    expect(cleanoutChecks(requested.model)).toEqual([]);
    // An IPC 2015 project (708.3.4) asks for the stack's base too.
    const saved = executeCommand(drawn, { type: "save_catalog_entry", entry: { type: "plumbing_settings", name: "Project", sizingMode: "check", codeRules: { codeBasis: "IPC 2015" } } });
    if (!saved.ok) throw new Error(saved.error.message);
    const riser = saved.model;
    const before = cleanoutChecks(riser);
    // The check flags the 59 ft drain, and the base of the stack (drawn in pieces across the Level 1 floor).
    expect(before.some((m) => /runs 59'-[\d /"]+ without a cleanout/.test(m))).toBe(true);
    expect(before.some((m) => /Base of drainage stack/.test(m))).toBe(true);

    const { output, model } = await run(riser, proposeOnSanitary);
    const report = output.report?.find((r) => r.label === "Cleanouts")?.value as { spots: { spot: string; segmentId: string }[]; placed: string[]; notes: string[] };
    expect(report.spots.map((s) => s.spot)).toContain("spacing");
    // Every cleanout proposed went in, none skipped.
    expect(report.notes).toEqual([]);
    expect(cleanoutChecks(model)).toEqual([]);

    // Every cleanout placed is on the branch or the building drain (y = 2 ft), none on a fixture's drain (they run from y = 4 ft).
    const placed = Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part" && /cleanout/i.test(e.typeId));
    expect(placed.length).toBe(report.placed.length);
    expect(placed.length).toBeLessThanOrEqual(3);
    // All in line on the pipe (plumbing.cleanout_inline), none as the hosted wye accessory the kit falls back to.
    for (const p of placed) expect(p.typeId).toMatch(/^plumbing\.cleanout_inline\./);
    for (const p of placed) expect({ id: p.id, y: Math.round(p.position.y) }).toEqual({ id: p.id, y: Math.round(2 * FT) });
    // The building drain is still one system end to end.
    const drainEnd = Object.values(model.elements).find((e): e is RunSegment => e.kind === "run_segment" && e.systemId === "san-1" && Math.abs(Math.max(e.start.x, e.end.x) - 60 * FT) < 30);
    expect(drainEnd).toBeDefined();
  }, 120_000);
});

it("reports a skipped cleanout station in the display units and retains the canonical station", () => {
  const original: ModelState = { modelId: "cleanout-skip", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const flip = executeCommand(original, { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" });
  if (!flip.ok) throw new Error(flip.error.message);
  const ghost = {
    key: "removed-drain#1",
    roomId: "removed-drain",
    typeId: "builtin:plumbing-cleanout-inline@1",
    position: { x: 1500, y: 0 },
    heightMm: 0,
    rotationDeg: 0,
    reason: "Synthetic proposal on a removed segment",
    atMm: 1500,
  };
  const propose: ScriptContext["propose"] = () => ({
    ghosts: [ghost],
    notes: [],
    passes: true,
    summary: "One cleanout proposed",
  });
  const edit = jest.fn();
  const ctx = { propose, edit } as unknown as ScriptContext;
  const runOn = (model: ModelState) => {
    bindWorking(ctx, { model: () => model, packs: undefined });
    return plumbing.proposeCleanouts(ctx, { segments: ["removed-drain"], apply: true, idPrefix: "co" });
  };

  const imperial = runOn(original);
  const metric = runOn(flip.model);
  expect(imperial.notes).toEqual([`Skipped cleanout on removed-drain at 4'-11 1/16": segment removed-drain no longer exists.`]);
  expect(metric.notes).toEqual(["Skipped cleanout on removed-drain at 1 500 mm: segment removed-drain no longer exists."]);
  expect(metric.spots[0]?.atMm).toBe(1500);
  expect({ ...metric, notes: imperial.notes }).toEqual(imperial);
  expect(metric).toMatchObject({ applied: false, placedIds: [] });
  expect(edit).not.toHaveBeenCalled();
});
