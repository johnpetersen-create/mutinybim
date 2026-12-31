/** @jest-environment node */
import { DEFAULT_SETTINGS, applyScenarioOverlay, executeCommand, withUpgradePolicy, type CostSourceDef, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import designOptionsExample from "../examples/design-options-side-by-side";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  building,
  checks,
  defineScript,
  documents,
  runScript,
  sliceModel,
  units,
  type DesignOptionCarbonSource,
  type DesignOptionComparison,
  type ScenarioOverlay,
  type ScriptContext,
  type ScriptDefinition,
  type SliceOptionCopies,
} from "../src";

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

describe("checks.compareOptions with optionCopies (#2262 Later Step 3)", () => {
  const DOUBLE = "opt-copy-double";
  const TRIPLE = "opt-copy-triple";
  const SPECIAL = "opt-copy-special";

  async function buildOfficeBase(): Promise<ModelState> {
    installFirstPartyAddOns();
    const { mm } = units;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
        for (const [typeId, name, u, shgc] of [
          [DOUBLE, "Double window", 2.8, 0.4],
          [TRIPLE, "Triple window", 1.0, 0.25],
          [SPECIAL, "Special window", 0.8, 0.2],
        ] as const) {
          ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["opening"], values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc } });
        }
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
        const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
        building.roof(ctx, { level, form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
        for (const along of [1500, 4500, 7500]) building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900), typeId: DOUBLE });
        building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });
      },
    });
    let state = empty;
    const out = await execute(state, script);
    if (out.kind !== "edits") throw new Error("Expected edits");
    for (const batch of out.batches) {
      const cmds = batch.type === "batch_edits" ? batch.commands : [batch];
      for (const cmd of cmds) {
        const ran = withUpgradePolicy(() => true, () => executeCommand(state, cmd));
        if (!ran.ok) throw new Error(ran.error.message);
        state = ran.model;
      }
    }
    return state;
  }

  const priceBook: CostSourceDef = {
    id: "opt-copy-book",
    party: { kind: "owner", id: "owner-1", label: "Owner" },
    basis: "estimate",
    currency: "USD",
    effectiveDate: "2026-12-01",
    visibility: { kind: "party_only" },
    rates: () =>
      [[DOUBLE, 85_000], [TRIPLE, 125_000]].map(([typeId, minor]) => ({
        typeId: String(typeId),
        unitRate: { minor: Number(minor), currency: "USD" },
        measure: "qto.count",
        per: "ea",
        provenance: { ownedBy: { party: "owner-1" }, source: "opt-copy-book", date: "2026-12-01" },
      })),
  };

  const carbonBook: DesignOptionCarbonSource = {
    id: "opt-copy-epd",
    label: "Window EPD",
    effectiveDate: "2026-12-01",
    factors: [
      { id: "f-double", typeId: DOUBLE, kgCo2ePerUnit: 180, per: "ea", measure: "qto.count", source: "Window EPD" },
      { id: "f-triple", typeId: TRIPLE, kgCo2ePerUnit: 240, per: "ea", measure: "qto.count", source: "Window EPD" },
    ],
  };

  it("compares option copies against base with exact metric parity to overlays, supports mixed overlay + option_copy mode, and preserves full lineage provenance", async () => {
    const baseModel = await buildOfficeBase();
    const baseRev = Number(baseModel.revision);
    const tripleOverlay: ScenarioOverlay = {
      scenario: { id: "triple-ov", label: "Triple glazing", kind: "alternative" },
      selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }],
    };
    const specialOverlay: ScenarioOverlay = {
      scenario: { id: "special-ov", label: "Special glazing", kind: "alternative" },
      selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }],
    };
    const tripleApplied = applyScenarioOverlay(baseModel, tripleOverlay);
    const specialApplied = applyScenarioOverlay(baseModel, specialOverlay);

    const optionCopies: SliceOptionCopies = {
      available: true,
      parentModelId: baseModel.modelId,
      parentLineageId: "main",
      baseRevision: baseRev,
      copies: [
        {
          lineageId: "opt-triple",
          modelId: `${baseModel.modelId}~opt-triple`,
          label: "Triple glazing copy",
          lineageRole: "option",
          state: "open",
          parentModelId: baseModel.modelId,
          parentLineageId: "main",
          baseRevision: baseRev,
          headRevision: baseRev + 1,
          model: { ...tripleApplied.after, modelId: `${baseModel.modelId}~opt-triple`, revision: (baseRev + 1) as Revision },
          changedIds: tripleApplied.changedIds,
        },
        {
          lineageId: "opt-special",
          modelId: `${baseModel.modelId}~opt-special`,
          label: "Special glazing copy",
          lineageRole: "option",
          state: "frozen",
          parentModelId: baseModel.modelId,
          parentLineageId: "main",
          baseRevision: baseRev,
          headRevision: baseRev + 2,
          model: { ...specialApplied.after, modelId: `${baseModel.modelId}~opt-special`, revision: (baseRev + 2) as Revision },
          changedIds: specialApplied.changedIds,
        },
      ],
      refused: [
        {
          requested: "opt-stale",
          lineageId: "opt-stale",
          name: "Old option",
          role: "option",
          reason: "stale_base",
          message: 'Option copy "Old option" (opt-stale) was forked at revision 0, while the current model is at revision ' + baseRev + ".",
        },
      ],
    };

    const script = defineScript({
      kind: "layout",
      reads: { all: true, optionCopies: true },
      parameters: {},
      run(ctx) {
        const ref = checks.compareOptions(ctx, {
          options: [tripleOverlay, specialOverlay],
          cost: { source: priceBook },
          carbon: { source: carbonBook },
        });
        const auto = checks.compareOptions(ctx, {
          optionCopies: true,
          cost: { source: priceBook },
          carbon: { source: carbonBook },
        });
        const mixed = checks.compareOptions(ctx, {
          options: [tripleOverlay],
          optionCopies: [{ id: "opt-triple", label: "Triple Copy" }, "Special glazing copy"],
          cost: { source: priceBook },
          carbon: { source: carbonBook },
        });
        ctx.report("ref", ref);
        ctx.report("auto", auto);
        ctx.report("mixed", mixed);
      },
    });
    const slice = sliceModel(baseModel, script.manifest.reads, [], SERVER_FEATURES, undefined, { optionCopies });
    const out = await runScript(script, { slice, values: {}, scriptHash: "opt-copies" });
    if (out.kind !== "edits") throw new Error("Expected report");
    const byLabel = Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value as DesignOptionComparison]));
    const ref = byLabel["ref"]!;
    const auto = byLabel["auto"]!;
    const mixed = byLabel["mixed"]!;

    // Exact metric parity between ScenarioOverlay and option_copy!
    expect(auto.rows[0]!.energy).toEqual(ref.rows[0]!.energy);
    expect(auto.rows[0]!.cost).toEqual(ref.rows[0]!.cost);
    expect(auto.rows[0]!.carbon).toEqual(ref.rows[0]!.carbon);
    expect(auto.rows[1]!.cost).toBeUndefined();
    expect(auto.rows[1]!.carbon).toBeUndefined();
    expect(auto.rows[1]!.notCompared.map((n) => n.metric).sort()).toEqual(["carbon", "cost"]);

    // Full provenance & basis metadata preserved cleanly.
    expect(auto.baseline.sourceKind).toBe("baseline");
    expect(auto.rows[0]).toMatchObject({
      option: "opt-triple",
      label: "Triple glazing copy",
      sourceKind: "option_copy",
      provenance: {
        sourceKind: "option_copy",
        modelId: `${baseModel.modelId}~opt-triple`,
        lineageId: "opt-triple",
        lineageRole: "option",
        parentModelId: baseModel.modelId,
        parentLineageId: "main",
        baseRevision: baseRev,
        headRevision: baseRev + 1,
        label: "Triple glazing copy",
      },
    });
    expect(auto.basis.optionCopyRevisions?.["opt-triple"]).toEqual({
      modelId: `${baseModel.modelId}~opt-triple`,
      lineageId: "opt-triple",
      lineageRole: "option",
      parentModelId: baseModel.modelId,
      baseRevision: baseRev,
      headRevision: baseRev + 1,
    });
    // Auto-discovery surfaces stale sibling option copy as an explicit warning (never silently dropped).
    expect(auto.warnings.some((w) => w.includes("Old option"))).toBe(true);

    // Mixed overlay + option_copy mode distinguishes sourceKind cleanly!
    expect(mixed.rows.map((r) => [r.option, r.sourceKind, r.label])).toEqual([
      ["triple-ov", "overlay", "Triple glazing"],
      ["opt-triple", "option_copy", "Triple Copy"],
      ["opt-special", "option_copy", "Special glazing copy"],
    ]);
    expect(mixed.basis.overlayDigests["triple-ov"]).toMatch(/^sha384:/);
    expect(mixed.basis.optionCopyRevisions?.["opt-triple"]?.lineageRole).toBe("option");
  });

  it("refuses fail-closed on missing reads.optionCopies, unknown keys, non-option/stale/missing copies, staged edits, and >4 combined options", async () => {
    const runWith = (
      fn: (ctx: ScriptContext) => void,
      reads: Record<string, unknown>,
      optionCopies?: SliceOptionCopies,
    ) => {
      const def = defineScript({ kind: "layout", reads, parameters: {}, run: fn });
      const slice = sliceModel(empty, def.manifest.reads, [], SERVER_FEATURES, undefined, optionCopies ? { optionCopies } : {});
      return runScript(def, { slice, values: {}, scriptHash: "fail" });
    };

    // Upfront unknown option validation on spec and on CompareOptionCopyRef.
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: [{ id: "a", extra: 1 } as never] }), { all: true, optionCopies: true })).rejects.toThrow(/"extra"/);
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: [] }), { all: true, optionCopies: true })).rejects.toThrow(/optionCopies is empty/);
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: ["a", "a"] }), { all: true, optionCopies: true })).rejects.toThrow(/repeats "a"/);

    // Missing reads.optionCopies.
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: true }), { all: true })).rejects.toThrow(/declare reads\.optionCopies/);

    // Host did not provide optionCopies or reported unavailable.
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: true }), { all: true, optionCopies: true })).rejects.toThrow(/did not supply option copies/);
    await expect(
      runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: true }), { all: true, optionCopies: true }, { available: false, reason: "Lineages unavailable." }),
    ).rejects.toThrow(/Lineages unavailable/);

    // Explicit refused non-option copy fails closed.
    const refusedSlice: SliceOptionCopies = {
      available: true,
      parentModelId: empty.modelId,
      parentLineageId: "main",
      baseRevision: 0,
      copies: [],
      refused: [
        {
          requested: "prop-1",
          lineageId: "prop-1",
          name: "Proposal branch",
          role: "proposal",
          reason: "role_not_option",
          message: 'Copy "Proposal branch" (prop-1) has lineage role "proposal", not "option".',
        },
      ],
    };
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: ["prop-1"] }), { all: true, optionCopies: ["prop-1"] }, refusedSlice)).rejects.toThrow(/lineage role "proposal", not "option"/);
    await expect(runWith((ctx) => void checks.compareOptions(ctx, { optionCopies: true }), { all: true, optionCopies: ["prop-1"] }, refusedSlice)).rejects.toThrow(/lineage role "proposal", not "option"/);

    // Staged edits before optionCopies comparison fail closed to preserve single-basis invariant.
    const validSlice: SliceOptionCopies = {
      available: true,
      parentModelId: empty.modelId,
      parentLineageId: "main",
      baseRevision: 0,
      copies: [
        {
          lineageId: "opt-1",
          modelId: `${empty.modelId}~opt-1`,
          label: "Option 1",
          lineageRole: "option",
          state: "open",
          parentModelId: empty.modelId,
          parentLineageId: "main",
          baseRevision: 0,
          headRevision: 1,
          model: { ...empty, modelId: `${empty.modelId}~opt-1`, revision: 1 as Revision },
          changedIds: [],
        },
      ],
      refused: [],
    };
    await expect(
      runWith(
        (ctx) => {
          building.level(ctx, { name: "L1", elevation: units.mm(0) });
          checks.compareOptions(ctx, { optionCopies: true });
        },
        { all: true, optionCopies: true },
        validSlice,
      ),
    ).rejects.toThrow(/unedited base model revision/);

    // Combined overlays + optionCopies > 4 fails closed.
    await expect(
      runWith(
        (ctx) => void checks.compareOptions(ctx, { options: [option("a"), option("b"), option("c"), option("d")], optionCopies: ["opt-1"] }),
        { all: true, optionCopies: ["opt-1"] },
        validSlice,
      ),
    ).rejects.toThrow(/5 options supplied.*at most 4/);
  });
});
