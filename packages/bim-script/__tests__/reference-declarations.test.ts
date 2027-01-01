/**
 * Upstream guardrail mirroring the host app's `d15-kit-reference`:
 * every entry/recipe example in `@permitzip/bim-script` must pass `lintScript`,
 * type-check cleanly against `kitDeclarations()` with strict TypeScript, and
 * execute + pass `checkScriptOutput` with current protocol and record features.
 */
import { runInNewContext } from "node:vm";
import { API, ModuleKind, ScriptTarget } from "@typescript/native/sync";
import { kitExampleSource } from "../src/example-source";
import { DEFAULT_SETTINGS, PART_HOSTING_MODES, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { bindModelPacks, installedFirstPartyPacks, modelPackSet, PackSet, unbindModelPacks } from "@permitzip/bim-kernel/packs";
import { GEOTECH_PACK } from "../../bim-pack-geotech/src/pack";
import { OHDOOR_PACK } from "../../bim-pack-ohdoor/src/pack";
import * as kit from "@permitzip/bim-script";
// Hosts load the IFC writer onto the kernel's export point; ifc.exportReport's example reads it.
import "@permitzip/bim-ifc";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { typeCheck } from "./support/type-check";

const { KIT_ENTRIES, KIT_RECIPES, kitDeclarations, lintScript } = kit;

it("requires a runnable source for each named reference example", () => {
  const name = "aav-trap-arm";
  expect(kitExampleSource(name)).toBe(kit.KIT_EXAMPLE_SOURCES[name]);
  expect(() => kitExampleSource("missing-test-recipe")).toThrow("Missing BIMScript example: missing-test-recipe");
});

const NEEDS_MODEL_CONTENT = new Set([
  // These read a linked point cloud, which only a host sends (#2272): the scan-to-walls example runs them.
  "building.scanSlice",
  "building.fitWalls",
  "building.fitHorizontalPlanes",
  "building.fitWallOpenings",
  "building.scanDeviation",
  "building.compareScanToModel",
  "routes.atConnector",
  "routes.connectInto",
  "equipment.place",
  "documents.editSchedule",
  "documents.keynote",
  "civil.terrainWallContact",
  // These compare massing options already on Showcase Lot M-1: examples-run runs them on a fresh Showcase.
  "civil.compareMassing",
  "civil.placeMassingComparison",
]);

function head(): ModelState {
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { id: "L2", version: 1, authoredRev: {}, kind: "level", name: "Level 2", elevationMm: 4000 },
  ] as unknown as BimElement[];
  return {
    modelId: "kit-ref-guard",
    revision: 4 as Revision,
    elements: Object.fromEntries(els.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function scriptAsPlainCode(api: API, source: string): string {
  const js = api.transpileModule(source, {
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.CommonJS,
    },
  }).outputText;
  return `const require = (id) => { if (id === "@permitzip/bim-script") return __kit; throw new Error("unexpected import: " + id); };\nconst exports = __exports;\n${js}`;
}

describe("kit reference declarations and examples", () => {
  it("narrows declared kinds without expanding the slice or rejecting dynamic kinds", () => {
    const slice = kit.sliceModel(head(), { levels: true, kinds: ["service_catalog", "service_link", "vendor.device"] });
    const reader = kit.sliceReader(slice, () => kit.sliceAsModel(slice));
    expect(reader.ofKind("level").map(level => level.elevationMm)).toEqual([0, 4000]);
    expect(reader.ofKind("service_catalog").map(row => row.entry)).toEqual([]);
    expect(reader.ofKind("service_link").map(link => [link.role, link.electrical])).toEqual([]);
    const dynamic = (kind: string): BimElement[] => reader.ofKind(kind);
    expect(dynamic("vendor.device")).toEqual([]);
    expect(() => dynamic("wall")).toThrow(kit.ScriptReadError);
  });

  it("declares shared FF&E tags, library parts, long-lead flags, finish legend and procurement totals", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/ffe-vendor.ts", `
        import { building, documents, units, type ScriptContext, type FfeSourceKind, type FfeSourceStatus, type FfeFinishLegendResult } from "@permitzip/bim-script";
        declare const ctx: ScriptContext;
        const schedule = building.ffeSchedule(ctx, { current: [{ source: "Quote", revision: "B" }], longLeadOver: units.of("time", 8, "wk") });
        const items: number | undefined = schedule.sharedTags[0]?.items;
        const stale: number = schedule.procurement.stale;
        const longLeadCount: number = schedule.procurement.longLead;
        const missingLead: number = schedule.procurement.missing.leadTime;
        const status: FfeSourceStatus | undefined = schedule.rows[0]?.procurement.sourceStatus;
        const isLongLead: boolean | undefined = schedule.rows[0]?.procurement.longLead;
        const kind: FfeSourceKind | undefined = schedule.rows[0]?.sourceKind;
        const legend: FfeFinishLegendResult = building.ffeFinishLegend(ctx, { rooms: ["201"] });
        const viewId: string = documents.ffeSchedule(ctx, { procurement: true, longLeadOver: units.of("time", 8, "wk") });
        void [items, stale, longLeadCount, missingLead, status, isLongLead, kind, legend.missingFinishQuantity, viewId];
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares bid comparison by phase with either a package definition or a previous split", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/bid-scope.ts", `
        import { cost } from "@permitzip/bim-script";
        import type { ScriptContext, ReaderParty, BidLevelingScope } from "@permitzip/bim-script";
        declare const ctx: ScriptContext, reader: ReaderParty;
        const scope = { id: "concrete", codes: ["03"] };
        const bids = ["left", "right"];
        const comparison = cost.compareBids(ctx, bids, reader, { phaseId: "new", scope });
        const packageScope: BidLevelingScope | undefined = comparison.scope;
        const missing: readonly string[] | undefined = packageScope?.unmatchedCodes;
        const split = cost.bidPackages(ctx, [scope]);
        const again = cost.compareBids(ctx, bids, reader, { scope: split.packages[0] });
        const selected: readonly string[] | undefined = again.scope?.elementIds;
        const role: string | undefined = again.scope?.splitRole;
        const splits = cost.bidPackages(ctx, [
          { id: "BP-F", system: "firm:csi_2018", codes: ["03"], splitRole: "furnish" },
          { id: "BP-I", system: "firm:csi_2018", codes: ["03"], splitRole: "install" },
        ]);
        const firstSplit: string | undefined = splits.deliberateSplits[0]?.packages[0]?.packageId;
        const bundle = cost.bidPackageScope(ctx, splits.packages[0]!, { discipline: "structural" });
        const sheetNum: string | undefined = bundle.sheets[0]?.sheetNumber;
        const openQ: string | undefined = bundle.openQuestions[0]?.number;
        const coverBlock = cost.bidPackageScopeBlock(splits.packages[0]!, { discipline: "structural" });
        const tpl: string = coverBlock.template;
        void role; void firstSplit; void sheetNum; void openQ; void tpl;
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares the structural visual asset filters and result fields, and the example type-checks against them", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/lookup.ts", `
        import type { ScriptContext } from "@permitzip/bim-script";
        import { rendering } from "@permitzip/bim-script";
        declare const ctx: ScriptContext;
        const hangers = rendering.visualAssets(ctx, { domain: "structural", componentType: "Hanger", materialId: "struct.galvanized_steel" });
        const placeWith: string | undefined = hangers[0]?.partTypeId;
        const basis: "illustrative" | "verified_product" | undefined = hangers[0]?.dimensionBasis;
        const where: string | undefined = hangers[0]?.origin;
        const kind: string | undefined = hangers[0]?.componentType;
        const visual: string | undefined = hangers[0]?.partVisualId;
      `],
      ["/ex/structural-visual-assets.ts", kitExampleSource("structural-visual-assets")],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares source-only marks for both vertical view kinds", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/marks.ts", `
        import type { ScriptContext, VerticalViewSpec } from "@permitzip/bim-script";
        import { documents } from "@permitzip/bim-script";
        declare const ctx: ScriptContext, cut: VerticalViewSpec;
        const spec: VerticalViewSpec = { ...cut, referencingView: "A105", markOnSourceOnly: true };
        documents.sectionView(ctx, spec);
        documents.elevationView(ctx, spec);
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("preserves the requested literal kind in standalone declarations and keeps untyped fields unknown", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/of-kind.ts", `
        import type { SliceReader, BimElement } from "@permitzip/bim-script";
        declare const model: SliceReader;
        declare const dynamic: string;
        const records: BimElement[] = model.ofKind(dynamic);
        const catalog: "service_catalog" = model.ofKind("service_catalog")[0].kind;
        const link: "service_link" = model.ofKind("service_link")[0].kind;
        const device: "vendor.device" = model.ofKind("vendor.device")[0].kind;
        const elevation: number = model.ofKind("level")[0].elevationMm;
        const arm = model.ofKind("part").find(part => part.mark === "ARM-A");
        const end: number = arm ? arm.position.x + arm.position.y : 0;
        // @ts-expect-error Insertion points are read-only.
        if (arm) arm.position.x = 0;
        const systems = new Set(["supply", "transfer"]);
        model.ofKind("run_segment").filter(segment => systems.has(segment.systemId));
        const fittingSystem: string = model.ofKind("run_fitting")[0].systemId;
        const fittingLevel: string = model.ofKind("run_fitting")[0].levelId;
        // @ts-expect-error a dynamic record need not belong to a routed system
        systems.has(model.ofKind(dynamic)[0].systemId);
        // @ts-expect-error a vendor record does not inherit the kernel's routing fields
        systems.has(model.ofKind("vendor.device")[0].systemId);
        // @ts-expect-error a dynamic argument cannot promise any particular kind
        const fixed: "level" = model.ofKind(dynamic)[0].kind;
        // @ts-expect-error a literal kind does not establish an add-on field's type
        const units: string = model.ofKind("vendor.device")[0].units;
        // @ts-expect-error different literal kinds are distinct
        const wrong: "service_link" = model.ofKind("service_catalog")[0].kind;
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares moves on a part and the values the working door example reads", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/work-door-hardware.ts", kitExampleSource("work-door-hardware")],
      ["/ex/moves.ts", `
        import type { PartBuilder, UseOutcome } from "@permitzip/bim-script";
        declare const builder: PartBuilder, result: UseOutcome;
        builder.interaction({ id: "lever", name: "Lever", trigger: "use", moves: ["leaf"] });
        const angle: number | string | boolean = result.values["door"]["leaf_turn"];
        // @ts-expect-error each target is an interaction id
        builder.interaction({ id: "lever", name: "Lever", trigger: "use", moves: [1] });
        // @ts-expect-error parameter values are read-only
        result.values["door"]["leaf_turn"] = 90;
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares every mounting parts.hosting can answer, and no other", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/mountings.ts", `
        import { parts, type ScriptContext } from "@permitzip/bim-script";
        declare const ctx: ScriptContext;
        const mode = parts.hosting(ctx, "type").mode;
        ${PART_HOSTING_MODES.map((m) => `if (mode === "${m}") ctx.report("mounts", mode);`).join("\n        ")}
        // @ts-expect-error not a mounting
        if (mode === "on_a_track") ctx.report("mounts", mode);
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("declares the view mood a script can save and clear", () => {
    const files = new Map<string, string>([
      ["/kit/bim-script.d.ts", kitDeclarations()],
      ["/ex/view-mood.ts", `
        import { rendering, type ScriptContext } from "@permitzip/bim-script";
        declare const ctx: ScriptContext;
        rendering.setViewAtmosphere(ctx, "view", {
          darkness: 0.8, flicker: 0.3, fog: { visibilityMm: 8000, color: "#8899aa" },
          flashlight: { on: true, reachMm: 15000, beamDeg: 30, brightness: 1, color: "#fff3dd" },
        });
        rendering.setViewAtmosphere(ctx, "view", { fog: null, flashlight: null });
        // @ts-expect-error fog needs a visibility distance
        rendering.setViewAtmosphere(ctx, "view", { fog: { color: "#8899aa" } });
      `],
    ]);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("every example passes lintScript", () => {
    const failing = [...KIT_ENTRIES, ...KIT_RECIPES]
      .map((e) => ({ name: e.name, findings: lintScript(e.example) }))
      .filter((r) => r.findings.length > 0);
    expect(failing).toEqual([]);
  });

  it("every example type-checks against kitDeclarations()", () => {
    const files = new Map<string, string>([["/kit/bim-script.d.ts", kitDeclarations()]]);
    [...KIT_ENTRIES, ...KIT_RECIPES].forEach((e, i) =>
      files.set(`/ex/${i}-${e.name.replace(/\W/g, "_")}.ts`, e.example),
    );
    // The editor must accept the same trial ACH as the runtime compiler.
    files.set("/ex/thermal-design-day-receipt.ts", kit.KIT_EXAMPLE_SOURCES["thermal-design-day-receipt"]!);
    // Read a saved door's rating through the editor's generic element declaration.
    files.set("/ex/fire-rating-durations.ts", kit.KIT_EXAMPLE_SOURCES["fire-rating-durations"]!);
    // A trunk reads reducer ports and rectangular sizes from the editor's model declarations.
    files.set("/ex/flat-top-reducers.ts", kit.KIT_EXAMPLE_SOURCES["flat-top-reducers"]!);
    files.set("/ex/unit-components-once.ts", kit.KIT_EXAMPLE_SOURCES["unit-components-once"]!);
    files.set("/ex/scenario-annual-source.ts", `
      import { thermal, type ScriptContext } from "@permitzip/bim-script";
      declare const ctx: ScriptContext;
      const report = thermal.compareScenarios(ctx, []);
      type Source = "energyplus_json" | "energyplus_csv" | "analytical_estimate";
      const baseline: Source = report.baseline.annualEnergy.source;
      const sources: Source[] = report.scenarios.map(row => row.annualEnergy.source);
      // @ts-expect-error The baseline can also be an analytical estimate.
      const simulated: "energyplus_json" | "energyplus_csv" = report.baseline.annualEnergy.source;
    `);
    files.set("/ex/unit-air-states.ts", `
      import { thermal, parts, type ScriptContext } from "@permitzip/bim-script";
      declare const ctx: ScriptContext;
      const air = parts.unitAirPath({ fan: "blow_through", economizer: true, economizerHighLimitF: 70,
        economizerHighLimitBtuLb: 28, coolingStages: 2, damperActuators: "linked",
        connectors: { outdoor: "oa", relief: "relief" } });
      const ids: string[] = air.sections.map(section => section.id);
      const states = thermal.unitAirStates(ctx, "rtu-1");
      const names: string[] = states.parts.map(part => part.objectName);
      const readings: (number | null)[] = states.values.map(row => row.value);
      // @ts-expect-error A missing simulation value cannot be treated as a number.
      const assumed: number[] = states.values.map(row => row.value);
      // @ts-expect-error Unknown motor arrangements are not authored choices.
      parts.unitAirPath({ fan: "draw_through", economizer: true, damperActuators: "unspecified" });
    `);
    // The stored script schema requires labeled options, unlike a part parameter.
    files.set("/ex/script-choice.ts", `
      import type { ParameterDecl } from "@permitzip/bim-script";
      const step: ParameterDecl = { type: "choice", label: "Step", choices: [{ value: "clear", label: "Clear" }] };
      // @ts-expect-error A bare string cannot be saved as a script choice.
      const invalid: ParameterDecl = { type: "choice", label: "Step", choices: ["clear"] };
    `);
    files.set("/ex/calc-issue.ts", `
      import type { ScriptContext } from "@permitzip/bim-script";
      declare const ctx: ScriptContext;
      const result = ctx.calc({ calc: "other.example", inputs: {} });
      if (result.ok) for (const issue of result.run.issues) {
        const severity: "error" | "warning" | "info" = issue.severity;
        const messages: string[] = [issue.message, ...issue.cite.map(c => c.text)];
        const ids: readonly string[] = issue.elementIds ?? [];
        // @ts-expect-error The result is read-only.
        issue.message = "changed";
      }
    `);
    files.set("/ex/parameter-contract.ts", `
      import type { ParameterDecl, Measure } from "@permitzip/bim-script";
      const part: ParameterDecl = { type: "part_type", label: "Type", category: "fixture" };
      const note: ParameterDecl = { type: "text", label: "Note", description: "Brief note", maxLength: 60 };
      // @ts-expect-error A part type is selected by category, with no stored default.
      const invalid: ParameterDecl = { type: "part_type", label: "Type", default: "unused" };
      declare const distance: Measure;
      const length: ParameterDecl = { type: "quantity", label: "Length", kind: "length", unit: "mm", min: distance, default: 0 };
    `);
    expect(typeCheck(files)).toEqual([]);
  }, 120_000);

  it("every standalone example runs and passes checkScriptOutput with current protocol and record features", async () => {
    const m = head();
    // Include registered record gates as well as the protocol flags used by older examples.
    const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
    const failures: { name: string; error: string }[] = [];
    const api = new API();
    for (const e of [...KIT_ENTRIES, ...KIT_RECIPES]) {
      if (NEEDS_MODEL_CONTENT.has(e.name) || ("needsModelContent" in e && e.needsModelContent)) continue;
      // These entries are runnable examples for a host that selected the add-on.
      // Only this model gets its extra classes, during both recording and replay.
      const addOn = e.name === "building.overheadDoor" ? OHDOOR_PACK : /^civil\.((revise)?soilBoring|readDiggs)$/i.test(e.name) ? GEOTECH_PACK : undefined;
      const packs = addOn && PackSet.create([...installedFirstPartyPacks(), addOn]);
      const model = packs ? { ...m, modelId: `kit-ref-guard-${addOn.manifest.id}` } : m;
      if (packs) bindModelPacks(model.modelId, packs);
      try {
        const slot: { default?: kit.ScriptDefinition } = {};
        runInNewContext(scriptAsPlainCode(api, e.example), { __kit: kit, __exports: slot }, { filename: "script.ts" });
        const definition = slot.default;
        if (!definition) throw new Error("no default export");
        const output = await kit.runScript(definition, {
          slice: kit.sliceModel(model, definition.manifest.reads, [], features),
          ...(packs ? { packs } : {}),
          values: kit.resolveValues(definition.manifest),
          scriptHash: "sha256:ref-guard",
        });
        const check = kit.checkScriptOutput(model, output, { features, pictures: false });
        if (packs) {
          expect(output.kind).toBe("edits");
          expect(kit.sliceModel(m, definition.manifest.reads, [], features).addOns?.map((a) => a.id)).not.toContain(addOn.manifest.id);
        }
        if (!check.ok) {
          failures.push({
            name: e.name,
            error: JSON.stringify(
              check.kind === "edits"
                ? check.batches.map((b) => b.message)
                : check.kind === "part_types"
                  ? check.types.map((t) => t.problems)
                  : check.problems,
            ),
          });
        }
      } catch (err) {
        failures.push({ name: e.name, error: err instanceof Error ? err.message : String(err) });
      } finally {
        if (packs) {
          unbindModelPacks(model.modelId);
          expect(modelPackSet(model.modelId)).toBeNull();
        }
      }
    }
    api.close();
    expect(failures).toEqual([]);
  }, 120_000);
});
