/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, units, type ScenarioOverlay, type ScriptContext, type ScriptDefinition } from "../src";

const empty: ModelState = { modelId: "design-value", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });
const run = (fn: (ctx: ScriptContext) => void, reads: Record<string, unknown> = { all: true }, model: ModelState = empty) =>
  execute(model, defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => fn(ctx) }));

const option = (id: string, extra: Partial<ScenarioOverlay> = {}): ScenarioOverlay => ({ scenario: { id, label: id, kind: "alternative" }, selectors: [{ where: { classId: "arch.window" }, values: { "architecture.shgc": 0.25 } }], ...extra });
const decision = (recordId: string, to: ScenarioOverlay = option(`o-${recordId}`)) => ({ recordId, from: "model" as const, to });
const at = { x: units.mm(20), y: units.mm(20) };

function commandsOf(out: Awaited<ReturnType<typeof execute>>): { type: string }[] {
  if (out.kind !== "edits") throw new Error("Expected edits.");
  return (out.batches as readonly { type: string; commands?: { type: string }[] }[]).flatMap((b) => (b.type === "batch_edits" ? (b.commands ?? []) : [b]));
}

describe("documents.designValue", () => {
  it("refuses input in words: omitted, empty, five, a repeated record, both sides the model, an unknown key, a bad price or book", async () => {
    const dv = (spec: unknown) => run((ctx) => void documents.designValue(ctx, spec as never));
    await expect(dv({})).rejects.toThrow("documents.designValue: decisions is required: one to four { recordId, from, to }.");
    await expect(dv({ decisions: [] })).rejects.toThrow(/decisions is empty/);
    await expect(dv({ decisions: ["a", "b", "c", "d", "e"].map((id) => decision(id)) })).rejects.toThrow(/5 entries; at most 4/);
    await expect(dv({ decisions: [decision("a"), decision("a", option("other"))] })).rejects.toThrow(/decisions\[1\] repeats the record "a"/);
    await expect(dv({ decisions: [{ recordId: "a", from: "model", to: "model" }] })).rejects.toThrow(/compares the model with itself/);
    await expect(dv({ decisions: [decision("a")], energyPrices: {} })).rejects.toThrow(/energyPrices/);
    await expect(dv({ decisions: [decision("a")], energyPrice: {} })).rejects.toThrow(/energyPrice is empty/);
    await expect(dv({ decisions: [decision("a")], cost: { source: { id: "x" } } })).rejects.toThrow(/cost\.source must be a CostSourceDef/);
    await expect(dv({ decisions: [decision("a")], cost: { source: { id: "x", rates: () => [] }, reader: "" } })).rejects.toThrow(/cost\.reader is a party id/);
    await expect(dv(null)).rejects.toThrow(/takes your script's ctx, then \{ decisions/);
  });

  it("needs the whole model, and says so for a partial read", async () => {
    const leveled = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    if (!leveled.ok) throw new Error(leveled.error.message);
    await expect(run((ctx) => void documents.designValue(ctx, { decisions: [decision("a")] }), { kinds: ["opening"] }, leveled.model)).rejects.toThrow(/reads the whole model.*reads: \{ all: true \}/);
  });

  it("on a model with no climate, no record and no price book, every column it can't read says why", async () => {
    const out = await run((ctx) => ctx.report("Value", documents.designValue(ctx, { decisions: [decision("dec-1")], energyPrice: { currency: "USD", electricityPerKwh: 0.14 } })));
    if (out.kind !== "edits") throw new Error("Expected a report.");
    const ledger = out.report?.find((r) => r.label === "Value")?.value as { rows: { record: unknown; notCompared: { column: string }[] }[]; warnings: string[]; totals: { annualEnergy: { leftOut: string[] } } };
    expect(ledger.rows[0]?.record).toEqual({ found: false, id: "dec-1" });
    expect(ledger.rows[0]?.notCompared.map((n) => n.column)).toEqual(["firstCost", "annualEnergy", "annualEnergyCost", "payback", "carbon", "annualMaintenanceCost"]);
    expect(ledger.totals.annualEnergy.leftOut).toEqual(["dec-1"]);
    expect(ledger.warnings).toEqual(expect.arrayContaining([expect.stringContaining('"dec-1" is not in the model'), 'Decision "dec-1" changes nothing in this model.']));
  });
});

describe("documents.placeDesignValue", () => {
  it("stores each decision as JSON on a live block, with amounts only when the script opts in", async () => {
    const hidden = commandsOf(await run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "G-1", name: "Value" });
      documents.placeDesignValue(ctx, sheet, { decisions: [decision("a"), decision("b")], at, id: "blk" });
    }));
    const add = hidden.find((e) => e.type === "add_field_block") as { block: { title: string; calc: { template: string; options: Record<string, string | number | boolean> } } } | undefined;
    expect(add?.block.title).toBe("DESIGN VALUE REPORT");
    expect(add?.block.calc.template).toBe("mech.design_value_ledger");
    expect(Object.keys(add?.block.calc.options ?? {})).toEqual(["decision1", "decision2"]);
    expect(JSON.parse(String(add?.block.calc.options.decision2))).toEqual(decision("b"));

    const shown = commandsOf(await run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "G-1", name: "Value" });
      documents.placeDesignValue(ctx, sheet, { decisions: [decision("a")], at, energyPrice: { currency: "USD", electricityPerKwh: 0.14 }, showAmounts: true });
    }));
    const opts = (shown.find((e) => e.type === "add_field_block") as { block: { calc: { options: Record<string, unknown> } } } | undefined)?.block.calc.options;
    expect(opts).toEqual({ decision1: JSON.stringify(decision("a")), currency: "USD", electricityPerKwh: 0.14, showAmounts: true });
  });

  it("refuses a price the script hasn't opted to print, a decision too long to hold, and no position", async () => {
    const place = (spec: unknown) => run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "G-1", name: "Value" });
      documents.placeDesignValue(ctx, sheet, spec as never);
    });
    await expect(place({ decisions: [decision("a")], at, energyPrice: { currency: "USD", electricityPerKwh: 0.14 } })).rejects.toThrow(/energyPrice is stored on the block and printed on the sheet\. Pass showAmounts: true/);
    await expect(place({ decisions: [decision("a")], at, showAmounts: "yes" })).rejects.toThrow(/showAmounts is true or false/);
    const long = option("long", { overrides: Array.from({ length: 12 }, (_, i) => ({ elementId: `window-number-${i}`, values: { "architecture.shgc": 0.25 } })) });
    await expect(place({ decisions: [decision("a", long)], at })).rejects.toThrow(/decision "a" is \d+ characters as JSON; a block option holds 400/);
    await expect(place({ decisions: [decision("a")] })).rejects.toThrow(/at is \{ x, y \}/);
    await expect(place({ decisions: [decision("a")], at, colour: "red" })).rejects.toThrow(/colour/);
    await expect(place({
      decisions: [decision("a")],
      at,
      maintenance: { currency: "USD", source: "O&M", rates: [{ task: "Clean", costPerVisit: 50 }] },
    })).rejects.toThrow(/maintenance rates are stored on the block.*showAmounts: true/);
  });

  it("stores carbon factors and opt-in maintenance rates on the live block", async () => {
    const carbon = {
      source: {
        id: "epd-1",
        label: "Test EPDs",
        factors: [{ id: "f1", classId: "arch.window", a1a3KgCo2e: 150, declaredUnit: "ea", source: "EPD" }],
      },
    };
    const maintenance = { currency: "USD", source: "O&M", rates: [{ task: "Inspect sealant", costPerVisit: 45 }] };
    const cmds = commandsOf(await run((ctx) => {
      const sheet = documents.sheet(ctx, { number: "G-1", name: "Value" });
      documents.placeDesignValue(ctx, sheet, { decisions: [decision("a")], at, carbon, maintenance, showAmounts: true });
    }));
    const opts = (cmds.find((e) => e.type === "add_field_block") as { block: { calc: { options: Record<string, unknown> } } } | undefined)?.block.calc.options ?? {};
    expect(opts.carbon0).toBeDefined();
    expect(opts.maintenance0).toBeDefined();
    expect(opts.showAmounts).toBe(true);
  });
});
