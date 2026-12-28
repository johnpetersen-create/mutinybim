/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision, type RunSegment } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, equipment, mechanical, parts, plumbing, routes, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

let runs = 0;
async function run(model: ModelState, reads: ScriptReads, body: (ctx: ScriptContext) => void, areaOnly = false) {
  const slice = sliceModel(model, reads, [], SERVER_FEATURES, {}, { areaOnly });
  // The runner sends the slice as JSON.
  const output = await runScript(defineScript({ kind: "layout", parameters: {}, reads, run: (ctx) => { body(ctx); ctx.label("test"); } }), {
    slice: JSON.parse(JSON.stringify(slice)), values: {}, scriptHash: `run-${++runs}`,
  });
  const batches = output.kind === "edits" ? output.batches : [];
  let after = model;
  // The server decides the same edits on the whole model.
  for (const command of batches.flatMap((batch) => batch.commands)) {
    const saved = withUpgradePolicy(() => true, () => executeCommand(after, command));
    if (!saved.ok) throw new Error(saved.error.message);
    after = saved.model;
  }
  return { after, reports: Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value])) as Record<string, unknown> };
}

/** A supply main with a 400 CFM diffuser at its far end and two more on takeoffs: 1,200 CFM at the start. */
async function supplyMain(): Promise<ModelState> {
  const empty: ModelState = { modelId: "partial-read", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return (await run(empty, { levels: true }, (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const type = parts.part("Test diffuser", { type: "24x24, 10 in. neck", category: "air_terminal" });
    type.box({ length: inch(24), width: inch(24), height: inch(3) });
    type.connector("top", { id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", shape: "round", diameter: inch(10) });
    ctx.edit({ type: "save_part_types", label: "Test diffuser", types: [{ typeId: "test.diffuser", definition: type.build() }] });
    const main = routes.along(ctx, { id: "main", level, domain: "duct", size: routes.rect(inch(20), inch(14)), system: { id: "sa", kind: "supply_air", name: "Supply Air" }, height: ft(12), points: [at(0, 0), at(60, 0)] });
    const diffusers = [15, 30, 45].map((x, i) => equipment.place(ctx, { level, type: "test.diffuser", at: at(x, 8), height: ft(9), mark: `SD-${i + 1}` }));
    mechanical.connectDiffusers(ctx, { from: diffusers, into: main.segment(1) });
    mechanical.setTerminalAirflow(ctx, { terminals: diffusers.map(({ id }) => ({ id, cfm: 400 })) });
    routes.along(ctx, { id: "cw", level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "cw", kind: "domestic_cold_water", name: "Cold Water" }, height: ft(10), points: [at(0, 60), at(40, 60)] });
  })).after;
}

let model: ModelState;
let main: string;
let diffusers: string[];
beforeAll(async () => {
  model = await supplyMain();
  const ducts = Object.values(model.elements).filter((e): e is RunSegment => e.kind === "run_segment");
  main = ducts.reduce((a, b) => (b.flow > a.flow ? b : a)).id;
  diffusers = Object.values(model.elements).filter((e) => e.kind === "part").map((e) => e.id);
});

const duct = (m: ModelState) => m.elements[main] as RunSegment;
const wall = (ctx: ScriptContext) => building.wall(ctx, { level: "L1", from: at(0, 40), to: at(10, 40), thickness: inch(6), height: ft(10) });
const size = (ctx: ScriptContext) => mechanical.sizeDucts(ctx, { segments: [main], apply: true });
/** The main, and one diffuser of three: what a script that follows one branch by id reads. */
const oneBranch = (): ScriptReads => ({ levels: true, kinds: ["mep_system"], ids: [main, diffusers[0]!] });
const WHOLE_RUNS: ScriptReads = { levels: true, kinds: ["run_segment", "run_fitting", "part"] };

describe("a script that reads part of a duct system", () => {
  test("the main starts at 1,200 CFM", () => expect(duct(model).flow).toBe(1200));

  test("an unrelated edit leaves the flow the main came with", async () => {
    const { reports } = await run(model, oneBranch(), (ctx) => {
      wall(ctx);
      ctx.report("flow", (ctx.model.get(main) as RunSegment).flow);
      wall(ctx);
      ctx.report("flow after a second edit", (ctx.model.get(main) as RunSegment).flow);
    });
    expect(reports).toMatchObject({ flow: 1200, "flow after a second edit": 1200 });
  });

  test.each([
    ["with no edit first", () => {}],
    ["after an unrelated edit", (ctx: ScriptContext) => void wall(ctx)],
    ["after it changes a diffuser's airflow", (ctx: ScriptContext) => ctx.edit({ type: "set_element_values", elementIds: [diffusers[0]!], values: { "mechanical.airflow": 900 } })],
  ])("sizing the main is refused, %s", async (_name, edit) => {
    await expect(run(model, oneBranch(), (ctx) => { edit(ctx); size(ctx); })).rejects.toThrow(
      `mechanical.sizeDucts can't size Supply Air: this script read only part of the model, so what the system carries isn't known. Add "run_segment", "run_fitting", "part" to reads.kinds and run the script again.`,
    );
  });

  test("a null airflow from a script read cannot size from stale flow after a partial edit", async () => {
    await expect(run(model, oneBranch(), (ctx) => {
      ctx.edit({ type: "set_element_values", elementIds: [diffusers[0]!], values: { "mechanical.airflow": 2000 } });
      // A dynamic input can be null even though the typed kit only accepts numbers.
      mechanical.sizeDucts(ctx, { segments: [main], cfm: null as unknown as number, apply: true });
    })).rejects.toThrow(/mechanical\.sizeDucts can't size Supply Air.*read only part/);
  });

  test.each<[string, (ctx: ScriptContext, cfm: number) => void, RegExp]>([
    ["the duct size read", (ctx, cfm) => void ctx.read("mechanical.duct_size", { element_id: main, cfm }), /inputs don't fit: cfm/],
    ["connectDiffusers", (ctx, cfm) => void mechanical.connectDiffusers(ctx, { from: [{ elementId: diffusers[0]!, cfm }], into: main }), /cfm is null/],
    ["setTerminalAirflow", (ctx, cfm) => void mechanical.setTerminalAirflow(ctx, { terminals: [{ id: diffusers[0]!, cfm }] }), /cfm is null|include part, part_type/],
  ])("%s refuses a null airflow instead of falling back to another one", async (_name, body, words) => {
    for (const reads of [oneBranch(), WHOLE_RUNS]) await expect(run(model, reads, (ctx) => body(ctx, null as unknown as number))).rejects.toThrow(words);
  });

  test("the duct size read refuses too, and an airflow given by hand still sizes", async () => {
    await expect(run(model, oneBranch(), (ctx) => void ctx.read("mechanical.duct_size", { element_id: main }))).rejects.toThrow(/read only part of the system/);
    const { reports } = await run(model, oneBranch(), (ctx) => ctx.report("sized", mechanical.sizeDucts(ctx, { segments: [main], cfm: 1200 }).segments.length));
    expect(reports.sized).toBe(1);
  });

  test("a run on one level is refused even when it reads every kind there", async () => {
    await expect(run(model, { all: true }, (ctx) => void size(ctx), true)).rejects.toThrow("Run it again without a level or zone.");
    await expect(run(model, { all: true }, (ctx) => void plumbing.sizeSystem(ctx, { system: "cw", plumbingEdition: "2021", apply: true }), true)).rejects.toThrow(
      "plumbing.sizeSystem can't size Cold Water: this script read only part of the model, so what the system carries isn't known. Run it again without a level or zone.",
    );
  });

  describe("setTerminalAirflow on one level", () => {
    const change = (ctx: ScriptContext) => ctx.report("rows", mechanical.setTerminalAirflow(ctx, { terminals: [{ id: diffusers[0]!, cfm: 900 }] }).terminals);

    test("the whole model reports the main's new flow", async () => {
      const { after, reports } = await run(model, { all: true }, change);
      expect(reports.rows).toMatchObject([{ cfm: 900, upstream: { cfm: 1700 } }]);
      expect(duct(after).flow).toBe(1700);
    });

    test("is refused, not answered with the main's old flow", async () => {
      await expect(run(model, { all: true }, change, true)).rejects.toThrow(
        "mechanical.setTerminalAirflow can't report the airflow of Supply Air: this script read only part of the model, so what the system carries isn't known. Run it again without a level or zone.",
      );
    });

    test("is refused the same way when the script names kinds, as many as it likes", async () => {
      for (const kinds of [["part", "part_type"], ["part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point", "service_catalog"]]) {
        await expect(run(model, { levels: true, kinds }, change, true)).rejects.toThrow("Run it again without a level or zone.");
      }
    });

    test("says to drop the level when the main itself is on another one", async () => {
      const { [main]: _main, ...elements } = model.elements;
      await expect(run({ ...model, elements }, { all: true }, change, true)).rejects.toThrow("Run it again without a level or zone.");
    });

    test("is refused for a Mechanical terminal, whose tree can reach another level", async () => {
      const demo = createDemoModel("one-level");
      const set = (ctx: ScriptContext) => ctx.report("rows", mechanical.setTerminalAirflow(ctx, { terminals: [{ id: "sd-1", cfm: 410 }] }).terminals);
      expect((await run(demo, { all: true }, set)).reports.rows).toMatchObject([{ upstream: { cfm: 710 } }]);
      await expect(run(demo, { all: true }, set, true)).rejects.toThrow("on the full model, without a level or zone,");
    });

    test("still works for a loose diffuser and for a duct this script draws", async () => {
      const { reports } = await run(model, { all: true }, (ctx) => {
        const place = (x: number, y: number, mark: string) => equipment.place(ctx, { level: "L1", type: "test.diffuser", at: at(x, y), height: ft(9), mark });
        const loose = place(5, 120, "SD-8");
        ctx.report("loose", mechanical.setTerminalAirflow(ctx, { terminals: [{ id: loose.id, cfm: 150 }] }).terminals);
        const own = routes.along(ctx, { id: "own", level: "L1", domain: "duct", size: routes.rect(inch(12), inch(10)), system: { id: "sa-2", kind: "supply_air", name: "Supply Air 2" }, height: ft(12), points: [at(0, 80), at(40, 80)] });
        const sd = place(20, 88, "SD-9");
        mechanical.connectDiffusers(ctx, { from: [sd], into: own.segment(1) });
        ctx.report("own", mechanical.setTerminalAirflow(ctx, { terminals: [{ id: sd.id, cfm: 300 }] }).terminals);
      }, true);
      expect(reports.loose).toMatchObject([{ cfm: 150, upstream: null }]);
      expect(reports.own).toMatchObject([{ cfm: 300, upstream: { cfm: 300 } }]);
    });
  });

  test("a duct the script draws on its own system is still sized from its own diffusers", async () => {
    const { reports } = await run(model, { levels: true, kinds: ["part_type"], ids: [main] }, (ctx) => {
      const own = routes.along(ctx, { id: "own", level: "L1", domain: "duct", size: routes.rect(inch(12), inch(10)), system: { id: "sa-2", kind: "supply_air", name: "Supply Air 2" }, height: ft(12), points: [at(0, 80), at(40, 80)] });
      const sd = equipment.place(ctx, { level: "L1", type: "test.diffuser", at: at(20, 88), height: ft(9), mark: "SD-9" });
      mechanical.connectDiffusers(ctx, { from: [sd], into: own.segment(1) });
      ctx.edit({ type: "set_element_values", elementIds: [sd.id], values: { "mechanical.airflow": 300 } });
      ctx.report("cfm", mechanical.sizeDucts(ctx, { segments: [own.segment(1)] }).segments[0]?.cfm);
    });
    expect(reports.cfm).toBe(300);
  });
});

describe("a script that reads the whole system", () => {
  test("sizes the main for all it carries, the diffuser it just changed included", async () => {
    const { after, reports } = await run(model, WHOLE_RUNS, (ctx) => {
      wall(ctx);
      ctx.edit({ type: "set_element_values", elementIds: [diffusers[0]!], values: { "mechanical.airflow": 2000 } });
      const r = size(ctx);
      ctx.report("cfm", r.segments[0]?.cfm);
      ctx.report("applied", r.appliedCount);
    });
    expect(reports).toEqual({ cfm: 2800, applied: 1 });
    expect(duct(after).flow).toBe(2800);
    expect(duct(after).size).not.toEqual(duct(model).size);
  });

  test("gets the loads on the runs without naming them", () => {
    const point = { id: "lp", kind: "load_point" } as unknown as ModelState["elements"][string];
    const slice = sliceModel({ ...model, elements: { ...model.elements, lp: { ...point, version: 0, authoredRev: {} } as typeof point } }, WHOLE_RUNS);
    expect(slice.elements.lp).toBeDefined();
  });
});
