/**
 * @jest-environment node
 *
 * A script sees only the slice its `reads` name. Two answers from MutinyBench
 * v3.3 (#220) blamed the model for what the slice left out:
 *
 * - LT-01, DL-02: an edit to a part whose reads omit levels was refused
 *   "This edit changes an element with an open issue: "OS-1 is hosted on
 *   level …, which does not exist"". The level exists; the slice didn't carry
 *   it. A part in the slice now brings its level, as a run does its system.
 * - GV-03: with only `reads: { levels: true }`, `ctx.decisions.storybook` and
 *   `query` filtered by a subject or a key returned nothing for sys-gas, which
 *   has two versions of its pressure decision. They now stop with words naming
 *   what to add to `reads`, as `ctx.model.get` does.
 *
 * The scripts below are the agents' own, from the traces (part ids found by
 * mark, since the bench model's ids are seeded).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { DEFAULT_SETTINGS, asRevision, executeCommand, gatedRecordFeatures, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, equipment, plumbing, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import smallOffice from "../examples/small-office";

installFirstPartyAddOns();
const freshShowcase = withShowcaseFixture();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function commit(model: ModelState, batches: readonly Command[]): ModelState {
  let cur = model;
  for (const cmd of batches) {
    const res = withUpgradePolicy(
      () => true,
      () => executeCommand(cur, cmd),
    );
    if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

function run(model: ModelState, def: ScriptDefinition): Promise<ScriptOutput> {
  return withUpgradePolicy(
    () => true,
    () => runScript(def, { slice: sliceModel(model, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:read-scope-says-what-to-add" }),
  );
}

async function build(model: ModelState, def: ScriptDefinition): Promise<ModelState> {
  const out = await run(model, def);
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  return commit(model, out.batches);
}

const parts = (model: ModelState) => Object.values(model.elements).filter((e): e is Extract<BimElement, { kind: "part" }> => e.kind === "part");

/** The small office with LT-01's setup: four troffers and OS-1 in office 103, not zoned. */
async function lt01Model(): Promise<ModelState> {
  const empty: ModelState = { modelId: "small-office", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const office = await build(empty, smallOffice);
  const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["part", "part_type"] },
    parameters: {},
    run(ctx) {
      for (const [x, y] of [
        [28, 19],
        [36, 19],
        [28, 26],
        [36, 26],
      ] as const)
        equipment.place(ctx, { level: "Level 1", type: "builtin:troffer-2x4-led@1", at: at(x, y), height: units.ft(9) });
      equipment.place(ctx, { level: "Level 1", type: "builtin:occupancy-sensor-ceiling@1", at: at(32, 22.5), height: units.ft(9), mark: "OS-1" });
    },
  });
  return build(office, setup);
}

describe("an edit to a part whose script's reads leave out levels (LT-01, DL-02)", () => {
  it("LT-01: zoning OS-1 and the four troffers with reads: { kinds: [\"part\"] } is no longer refused for a level the slice left out", async () => {
    const model = await lt01Model();
    const sensor = parts(model).find((p) => p.mark === "OS-1");
    const troffers = parts(model).filter((p) => p.typeId === "builtin:troffer-2x4-led@1");
    expect(sensor).toBeDefined();
    expect(troffers).toHaveLength(4);
    // The agent's script, as sent (sonnet, LT-01 rep 1).
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["part"] },
      parameters: {},
      run(ctx) {
        equipment.controlZone(ctx, { leg: "a", controllers: [sensor!.id], loads: troffers.map((t) => t.id), protocol: "0-10v" });
      },
    });
    const out = await run(model, script);
    expect(out.kind).toBe("edits");
    const after = commit(model, out.kind === "edits" ? out.batches : []);
    expect(after.elements[sensor!.id]).toMatchObject({ values: { switch_leg: "a", control_type: "0-10v" } });
    for (const t of troffers) expect(after.elements[t.id]).toMatchObject({ values: { switch_leg: "a" } });
  });

  it("DL-02: moving GCO-1 (fco-1) 6 ft south with reads: { kinds: [\"part\", \"view\", \"drawing_item\"] } is no longer refused", async () => {
    const model = freshShowcase("showcase");
    const fco = model.elements["fco-1"];
    expect(fco).toMatchObject({ kind: "part", levelId: "L1" });
    // The agent's script after its own fix (move_elements for move_equipment), without the callout edit (#329 covers that).
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["part", "view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "move_elements", ids: ["fco-1"], delta: { x: 0, y: units.in_(units.ft(-6), "mm") } });
        ctx.note({ publicNote: "GCO-1 moved 6 ft south into the new drive aisle; cleanout detail callout now calls for a heavy-duty traffic rated cover." });
        ctx.label("Move GCO-1 6 ft south; traffic-rated cover callout");
      },
    });
    const out = await run(model, script);
    expect(out.kind).toBe("edits");
  });

  it("a slice still carries no level the script didn't touch: a part outside the reads brings nothing", () => {
    const model = freshShowcase("showcase");
    const slice = sliceModel(model, { kinds: ["view"] }, [], FEATURES);
    expect(Object.values(slice.elements).some((e) => e.kind === "level")).toBe(false);
  });
});

it("previews edits to connected Showcase parts when reads omit runs (#870)", async () => {
  const model = freshShowcase("showcase");
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["part"] },
    parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Check the fan and diffuser connections." });
      ctx.edit({ type: "move_elements", ids: ["sd-1"], delta: { x: 100, y: 0 } });
      ctx.edit({ type: "move_elements", ids: ["ef-1"], delta: { x: 0, y: 0 }, dzMm: 50 });
    },
  });
  expect((await run(model, script)).kind).toBe("edits");
});

it("can raise a fan read by ID when its discharge ends at another part (#870)", async () => {
  const model = freshShowcase("showcase");
  const script = defineScript({
    kind: "layout", reads: { ids: ["ef-1"] }, parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Raise the exhaust fan." });
      ctx.edit({ type: "move_elements", ids: ["ef-1"], delta: { x: 0, y: 0 }, dzMm: 50 });
    },
  });
  expect((await run(model, script)).kind).toBe("edits");
  const slice = sliceModel(model, script.manifest.reads);
  expect(slice.elements["gv-1"]?.kind).toBe("part");
  expect(slice.elements["ea-l2-s2"]).toBeUndefined();
});

it("keeps deleted runs out of part reads and still refuses a broken link (#870)", async () => {
  const model = freshShowcase("showcase");
  const duct = model.elements["ea-l2-s1"];
  if (duct?.kind !== "run_segment") throw new Error("Missing exhaust duct.");
  const broken = { ...model, elements: { ...model.elements, [duct.id]: { ...duct, deleted: true as const } } };
  const reads = { ids: ["ef-1"] };
  expect(sliceModel(broken, reads).elements[duct.id]).toBeUndefined();
  await expect(run(broken, defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) {
      ctx.note({ publicNote: "Check fan connection." });
      ctx.edit({ type: "move_elements", ids: ["ef-1"], delta: { x: 0, y: 0 } });
    },
  }))).rejects.toThrow(/ea-l2-s1, which is no longer there/);
});

it("flags partial clash counts and leaves whole-model reports alone (#870)", async () => {
  const model = freshShowcase("showcase");
  const count = (reads: ScriptDefinition["manifest"]["reads"]) => run(model, defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.report("Summary", checks.clashReport(ctx, { detail: "summary" }));
      checks.clashes(ctx);
      ctx.report("Count", checks.clashes(ctx).length);
    },
  }));
  const partial = await count({ kinds: ["part"] });
  expect(partial.report?.[0]?.value).toMatchObject({ warning: expect.stringContaining("reads: { all: true }") });
  expect(partial.report?.filter(r => r.label === "Clash check scope")).toHaveLength(1);
  expect(partial.report).toContainEqual({ label: "Clash check scope", value: expect.stringContaining("reads: { all: true }") });
  const full = await count({ all: true });
  expect(full.report?.[0]?.value).not.toHaveProperty("warning");
  expect(full.report?.map(r => r.label)).toEqual(["Summary", "Count"]);
});

describe("an edit to a run whose script's reads leave out run_fitting", () => {
  it("brings the fitting at a segment's end, so the Showcase cold-water branch isn't refused for dcw-wc1-f1 'no longer there'", () => {
    const model = freshShowcase("showcase");
    expect(model.elements["dcw-wc1-s1"]).toMatchObject({ kind: "run_segment" });
    expect(model.elements["dcw-wc1-f1"]).toMatchObject({ kind: "run_fitting" });
    const slice = sliceModel(model, { levels: true, kinds: ["part", "run_segment"] }, [], FEATURES);
    expect(slice.elements["dcw-wc1-f1"]).toBeDefined();
    // One hop only: a slice of views still brings no run pieces.
    const views = sliceModel(model, { kinds: ["view"] }, [], FEATURES);
    expect(Object.values(views.elements).some((e) => e.kind === "run_fitting")).toBe(false);
  });

  it("the agent's insulation script with reads: { kinds: [\"part\", \"run_segment\"] } previews instead of stopping", async () => {
    const model = freshShowcase("showcase");
    const script = defineScript({
      kind: "route",
      reads: { levels: true, kinds: ["part", "run_segment", "view", "organization"] },
      parameters: {},
      run(ctx) {
        ctx.note({ publicNote: "Project pipe insulation schedule per IECC 2021 Table C403.12.3." });
        plumbing.setInsulationSchedule(ctx, {
          rows: [{ systemKinds: ["domestic_cold_water"], belowNominal: units.in(2), thickness: units.in(0.5), material: "fiberglass" }],
          applyToSystems: true,
        });
      },
    });
    const out = await run(model, script);
    expect(out.kind).toBe("edits");
  });
});

describe("an edit refused for a record outside the slice says what to add, not that it doesn't exist", () => {
  it("names the missing id and reads.ids", async () => {
    // A sheet edited by a script that reads sheets only: the views it places are outside the slice.
    const model = freshShowcase("showcase");
    const sheet = Object.values(model.elements).find((e): e is Extract<BimElement, { kind: "sheet" }> => e.kind === "sheet" && e.viewIds.length > 0);
    expect(sheet).toBeDefined();
    const view = sheet!.viewIds[0]!;
    expect(model.elements[view]).toBeDefined();
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        ctx.edit({ type: "set_sheet_properties", sheetId: sheet!.id, name: "Renamed" });
        ctx.note({ publicNote: "Renamed a sheet." });
      },
    });
    const err = await run(model, script).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).not.toBeNull();
    expect(err!.message).not.toMatch(/does not exist/);
    expect(err!.message).toContain(`${view} isn't in what this script reads`);
    expect(err!.message).toContain(`Add "${view}" to reads.ids`);
  });
});

describe("ctx.decisions readers on a slice that doesn't hold the decisions asked for (GV-03)", () => {
  let model: ReturnType<typeof freshShowcase>;
  beforeAll(() => { model = freshShowcase("showcase"); });

  it("the showcase has both versions of the gas pressure decision on sys-gas", () => {
    expect(model.elements["det-gas-pressure-v1"]).toMatchObject({ kind: "determination", determination: { status: "superseded", subject: { id: "sys-gas" } } });
    expect(model.elements["det-gas-pressure-v2"]).toMatchObject({ kind: "determination", determination: { subject: { id: "sys-gas" } } });
  });

  const stops = async (body: (ctx: ScriptContext) => void, reads: ScriptDefinition["manifest"]["reads"] = { levels: true }): Promise<string> => {
    const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
    const err = await run(model, script).then(
      (out) => new Error(`no error; report: ${JSON.stringify(out.report)}`),
      (e: unknown) => e as Error,
    );
    return err.message;
  };

  it("storybook({ subjectId: \"sys-gas\" }) with reads: { levels: true } names what to add instead of answering nothing", async () => {
    // The agent's script (sonnet, GV-03 rep 1), first line.
    const msg = await stops((ctx) => ctx.report("story", ctx.decisions.storybook({ subjectId: "sys-gas", limit: 25 })));
    expect(msg).toContain("sys-gas");
    expect(msg).toContain('Add "sys-gas" to reads.ids, or "determination" to reads.kinds');
  });

  it("query({ key }) with reads: { levels: true } names what to add instead of answering []", async () => {
    const msg = await stops((ctx) => ctx.report("q", ctx.decisions.query({ key: "gas_pressure_architecture" })));
    expect(msg).toContain('"determination" to reads.kinds');
  });

  it("storybook({ key }) with reads: { levels: true } names what to add", async () => {
    expect(await stops((ctx) => ctx.report("byKey", ctx.decisions.storybook({ key: "gas_pressure_architecture", limit: 25 })))).toContain('"determination" to reads.kinds');
  });

  it("superseded versions need the decisions themselves: includeSuperseded on sys-gas read by id names \"determination\"", async () => {
    const msg = await stops((ctx) => ctx.report("gas2", ctx.decisions.storybook({ subjectId: "sys-gas", includeSuperseded: true, limit: 25 })), { ids: ["sys-gas"] });
    expect(msg).toContain('"determination" to reads.kinds');
  });

  it("with \"determination\" in reads.kinds the same calls answer, both versions included", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["determination"] },
      parameters: {},
      run(ctx) {
        ctx.report("story", ctx.decisions.storybook({ subjectId: "sys-gas", includeSuperseded: true, limit: 25 }));
        ctx.report("q", ctx.decisions.query({ key: "gas_pressure_architecture" }));
      },
    });
    const out = await run(model, script);
    const story = out.report?.find((r) => r.label === "story")?.value as { entries: { id: string }[] };
    expect(story.entries.map((e) => e.id).sort()).toEqual(["det-gas-pressure-v1", "det-gas-pressure-v2"]);
    const q = out.report?.find((r) => r.label === "q")?.value as { id: string }[];
    expect(q.map((d) => d.id)).toContain("det-gas-pressure-v2");
  });

  it("reading sys-gas by id answers its decision in force, and a filter on the model's code of record needs nothing more", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { ids: ["sys-gas"] },
      parameters: {},
      run(ctx) {
        ctx.report("story", ctx.decisions.storybook({ subjectId: "sys-gas", limit: 25 }));
        ctx.report("code", ctx.decisions.storybook({ key: "code_of_record.", limit: 25 }));
        ctx.report("all", ctx.decisions.storybook({ limit: 25 }));
      },
    });
    const out = await run(model, script);
    const story = out.report?.find((r) => r.label === "story")?.value as { entries: { id: string }[] };
    expect(story.entries.map((e) => e.id)).toEqual(["det-gas-pressure-v2"]);
  });
});
