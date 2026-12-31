/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import designOptionsExample from "../examples/design-options-side-by-side";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { checks, defineScript, documents, runScript, sliceModel, units, type ScenarioOverlay, type ScriptContext, type ScriptDefinition } from "../src";

const empty: ModelState = { modelId: "design-options", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });
const run = (fn: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }, model: ModelState = empty) =>
  execute(model, defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => fn(ctx) }));

const option = (id: string, extra: Partial<ScenarioOverlay> = {}): ScenarioOverlay => ({ scenario: { id, label: id, kind: "alternative" }, selectors: [{ where: { classId: "arch.window" }, values: { "architecture.shgc": 0.25 } }], ...extra });

describe("checks.compareOptions", () => {
  it("refuses input in words: omitted, empty, five, repeated, reserved, an empty metric list, an unknown key", async () => {
    const cmp = (spec: unknown) => run((ctx) => void checks.compareOptions(ctx, spec as never));
    await expect(cmp({})).rejects.toThrow("checks.compareOptions: options is required: one to four ScenarioOverlay options.");
    await expect(cmp({ options: [] })).rejects.toThrow(/options is empty/);
    await expect(cmp({ options: ["a", "b", "c", "d", "e"].map((id) => option(id)) })).rejects.toThrow(/5 entries; at most 4/);
    await expect(cmp({ options: [option("a"), option("a")] })).rejects.toThrow(/options\[1\] repeats the id "a"/);
    await expect(cmp({ options: [option("baseline")] })).rejects.toThrow(/uses the id "baseline"/);
    await expect(cmp({ options: [option("a")], metrics: [] })).rejects.toThrow(/metrics is empty/);
    await expect(cmp({ options: [option("a")], metric: ["cost"] })).rejects.toThrow(/metric/);
    await expect(cmp({ options: [option("a")], cost: { source: { id: "x" } } })).rejects.toThrow(/cost\.source must be a CostSourceDef/);
    await expect(cmp({ options: [option("a")], cost: { source: { id: "x", rates: () => [] }, reader: "" } })).rejects.toThrow(/cost\.reader is a party id/);
    await expect(cmp({ options: [option("a")], carbon: { bad: 1 } })).rejects.toThrow(/"bad"/);
    await expect(cmp({ options: [option("a")], carbon: { source: { id: "c", factors: [{ typeId: "w", measure: "qto.count", per: "ea", kgCo2ePerUnit: 10 }] } } })).rejects.toThrow(/\.source is required/);
    await expect(cmp({ options: [option("a")], maintenance: { currency: "USD" } })).rejects.toThrow(/requires maintenance\.rates/);
    await expect(cmp({ options: [option("a")], maintenance: { rates: [] } })).rejects.toThrow(/requires maintenance\.currency/);
    await expect(cmp({ options: [option("a")], maintenance: { bogus: true } })).rejects.toThrow(/"bogus"/);
  });

  it("needs the whole model, and says so", async () => {
    const leveled = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!leveled.ok) throw new Error(leveled.error.message);
    // The level is outside a slice of openings only, so the read is incomplete.
    await expect(run((ctx) => void checks.compareOptions(ctx, { options: [option("a")] }), { kinds: ["opening"] }, leveled.model)).rejects.toThrow(/compares the whole model.*reads: \{ all: true \}/);
  });

  it("on a model with no climate and no price book, every metric it can't run is not compared, with the reason", async () => {
    const out = await run((ctx) => ctx.report("Options", checks.compareOptions(ctx, { options: [option("a")] })));
    if (out.kind !== "edits") throw new Error("Expected a report.");
    const table = out.report?.find((r) => r.label === "Options")?.value as { baseline: { notCompared: { metric: string; reason: string }[] }; rows: { changedIds: string[]; quantities: unknown[] }[]; warnings: string[] };
    expect(table.baseline.notCompared.map((n) => n.metric)).toEqual(["energy", "cost"]);
    expect(table.rows[0]).toMatchObject({ changedIds: [], quantities: [] });
    expect(table.warnings).toContain('Option "a" changes nothing in this model.');
  });
});

describe("documents.placeOptionComparison", () => {
  it("stores each option as JSON on a live block, and refuses one too long to hold", async () => {
    const out = await run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "M-1", name: "Options" });
      documents.placeOptionComparison(ctx, sheet, { options: [option("a"), option("b")], at: { x: units.mm(20), y: units.mm(20) }, id: "blk" });
    });
    if (out.kind !== "edits") throw new Error("Expected edits.");
    const commands = (out.batches as readonly { type: string; commands?: { type: string }[] }[]).flatMap((b) => (b.type === "batch_edits" ? (b.commands ?? []) : [b]));
    const add = commands.find((e) => e.type === "add_field_block") as { block: { title: string; calc: { template: string; options: Record<string, string> } } } | undefined;
    expect(add?.block.title).toBe("DESIGN OPTIONS SIDE BY SIDE");
    expect(add?.block.calc.template).toBe("mech.design_option_comparison");
    expect(Object.keys(add?.block.calc.options ?? {})).toEqual(["option1", "option2"]);
    expect(JSON.parse(add?.block.calc.options.option2 ?? "{}")).toEqual(option("b"));

    const long = option("long", { overrides: Array.from({ length: 12 }, (_, i) => ({ elementId: `window-number-${i}`, values: { "architecture.shgc": 0.25 } })) });
    await expect(run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "M-1", name: "Options" });
      documents.placeOptionComparison(ctx, sheet, { options: [long], at: { x: units.mm(20), y: units.mm(20) } });
    })).rejects.toThrow(/option "long" is \d+ characters as JSON; a block option holds 400\. Use selectors/);
    await expect(run((ctx) => void documents.placeOptionComparison(ctx, "M-1", { options: [option("a")] } as never))).rejects.toThrow(/at is \{ x, y \}/);
  });
});

it.each([{ stationId: "722020" }, { weatherAssetRef: "tmyx:1A:miami" }])("the example keeps a pinned weather reference %j without replacing the climate", async (climate) => {
  installFirstPartyAddOns();
  const seeded = withUpgradePolicy(() => true, () => executeCommand(empty, { type: "set_site_location", climate }));
  if (!seeded.ok) throw new Error(seeded.error.message);
  const out = await execute(seeded.model, designOptionsExample);
  if (out.kind !== "edits") throw new Error("Expected the option example to build an office.");
  const commands = (out.batches as readonly { type: string; commands?: { type: string }[] }[]).flatMap((b) => (b.type === "batch_edits" ? (b.commands ?? []) : [b]));
  expect(commands.some((c) => c.type === "create_sheet")).toBe(true);
  expect(commands.some((c) => c.type === "set_site_location")).toBe(false);
});
