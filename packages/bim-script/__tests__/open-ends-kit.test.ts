/**
 * @jest-environment node
 *
 * Regression coverage for #844 & #846 in the script kit and sync read surface:
 * - `checks.openEnds(ctx)` reports both open run ends and unconnected part connectors,
 *   respecting `parts.setConnectorDisposition` and `openAsDesigned` / `intake` hoods.
 * - `parts.part(...).connector(..., { role, openAsDesigned })` emits per-connector role & openAsDesigned.
 * - `validationIssues(model)` honestly scopes itself to `model_invariants` with a pointer to `checks.openEnds`.
 */
import {
  DEFAULT_SETTINGS,
  MODEL_SETTINGS_MERGE_ID,
  builtinPartType,
  executeCommand,
  type BimElement,
  type ModelSettings,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, validationIssues } from "@permitzip/bim-sync";
import {
  building,
  checkScriptOutput,
  checks,
  defineScript,
  kitDeclarations,
  parts,
  queryKitNamespace,
  referenceTopic,
  routes,
  runScript,
  sliceModel,
  units,
  type MergeBranchesReport,
  type OpenEndsReport,
} from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return {
    modelId: "open-ends-kit",
    revision: 1 as Revision,
    elements: { L1: level },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("#844 checks.openEnds, parts.setConnectorDisposition & honest validationIssues", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("detects open run ends and unconnected RTU ports, and honors setConnectorDisposition + RTU outdoor air hood", async () => {
    const rtuV2 = builtinPartType("builtin:rtu-5-ton@2");
    if (!rtuV2) throw new Error("missing builtin:rtu-5-ton@2");
    const placed = executeCommand(baseModel(), {
      type: "place_part",
      partId: "rtu-1",
      typeId: rtuV2.id,
      partType: rtuV2.definition,
      levelId: "L1",
      position: { x: 0, y: 0 },
      mark: "RTU-1",
    });
    if (!placed.ok) throw new Error("place_part failed");
    const model = placed.model;

    // validationIssues honestly declares scope="model_invariants" even when total === 0
    const issues = validationIssues(model);
    expect(issues.total).toBe(0);
    expect(issues.scope).toBe("model_invariants");
    expect(issues.note).toContain("checks.openEnds");

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        routes.along(ctx, {
          level: "L1",
          domain: "duct",
          size: routes.rect(units.in(20), units.in(12)),
          system: { id: "sa-1", kind: "supply_air" },
          height: units.ft(10),
          points: [
            { x: units.ft(10), y: units.ft(0) },
            { x: units.ft(30), y: units.ft(0) },
          ],
          capEnd: true,
        });

        const before = checks.openEnds(ctx);
        ctx.report("before", before);

        parts.setConnectorDisposition(ctx, "rtu-1", "supply", { status: "future", reason: "phase 2" });
        parts.setConnectorDisposition(ctx, "rtu-1", "return", { status: "open_as_designed", reason: "plenum" });
        parts.setConnectorDisposition(ctx, "rtu-1", "power", { status: "future", reason: "by electrical" });

        const after = checks.openEnds(ctx);
        ctx.report("after", after);

        const withIntentional = checks.openEnds(ctx, { includeIntentional: true });
        ctx.report("withIntentional", withIntentional);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, { all: true }, [], FEATURES),
      values: {},
      scriptHash: "sha256:open-ends-kit",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const before = out.report?.find((r) => r.label === "before")?.value as OpenEndsReport;
    const after = out.report?.find((r) => r.label === "after")?.value as OpenEndsReport;
    const withIntentional = out.report?.find((r) => r.label === "withIntentional")?.value as OpenEndsReport;

    // 1 open run end (start; end was capped via capEnd: true) + 3 RTU ports (supply, return, power; outdoor_air has hood intake)
    expect(before.runEnds).toHaveLength(1);
    expect(before.partConnectors.map((c) => c.port).sort()).toEqual(["power", "return", "supply"]);
    expect(before.intentionalCount).toBe(1); // outdoor_air weather hood

    // After marking all 3 RTU ports intentionally open, only the 1 uncapped run end remains
    expect(after.partConnectors).toHaveLength(0);
    expect(after.runEnds).toHaveLength(1);
    expect(after.intentionalCount).toBe(4);

    // includeIntentional: true shows all 4 intentionally open ports
    expect(withIntentional.partConnectors.filter((c) => c.disposition !== null)).toHaveLength(4);
  });

  it("PartBuilder.connector passes explicit role and openAsDesigned through to PartTypeDefinition", async () => {
    const script = defineScript({
      kind: "part",
      reads: {},
      parameters: {},
      run(ctx) {
        const p = parts.part("Relief Hood", { type: "12in", category: "mechanical_equipment" });
        p.box({ length: units.in(24), width: units.in(24), height: units.in(18) });
        p.connector("bottom", {
          id: "inlet",
          label: "Inlet",
          domain: "duct",
          systemKind: "exhaust_air",
          shape: "round",
          diameter: units.in(12),
          flowDirection: "in",
          role: "load",
        });
        p.connector("front", {
          id: "discharge",
          label: "Atmosphere",
          domain: "duct",
          systemKind: "exhaust_air",
          shape: "rect",
          width: units.in(16),
          height: units.in(12),
          flowDirection: "out",
          role: "passthrough",
          openAsDesigned: true,
        });
        ctx.parts.define("custom:relief-hood", p.build());
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(baseModel(), {}, [], FEATURES),
      values: {},
      scriptHash: "sha256:part-role-open",
    });
    expect(out.kind).toBe("part_types");
    if (out.kind !== "part_types") return;
    const def = out.types[0]?.definition;
    expect(def?.connectors.find((c) => c.id === "inlet")).toMatchObject({ role: "load" });
    expect(def?.connectors.find((c) => c.id === "discharge")).toMatchObject({ role: "passthrough", openAsDesigned: true });
  });

  it("PartBuilder.connectorAt forwards role and openAsDesigned to PartTypeDefinition", async () => {
    const script = defineScript({
      kind: "part",
      reads: {},
      parameters: {},
      run(ctx) {
        const p = parts.part("Fan Coil", { type: "400 CFM", category: "mechanical_equipment" });
        p.box({ length: units.in(36), width: units.in(20), height: units.in(12) });
        p.connectorAt({
          id: "supply",
          label: "Supply",
          domain: "duct",
          systemKind: "supply_air",
          shape: "rect",
          width: units.in(14),
          height: units.in(8),
          at: [units.in(18), units.in(0), units.in(6)],
          facing: "front",
          flowDirection: "out",
          role: "source",
        });
        p.connectorAt({
          id: "cw_in",
          label: "Chilled water in",
          domain: "pipe",
          systemKind: "hydronic_supply",
          shape: "round",
          diameter: units.in(0.75),
          at: [units.in(-18), units.in(-4), units.in(6)],
          facing: "back",
          flowDirection: "in",
          role: "load",
        });
        p.connectorAt({
          id: "bypass",
          label: "Bypass",
          domain: "duct",
          systemKind: "return_air",
          shape: "rect",
          width: units.in(10),
          height: units.in(6),
          at: [units.in(0), units.in(10), units.in(6)],
          facing: "left",
          role: "passthrough",
          openAsDesigned: true,
        });
        ctx.parts.define("custom:fan-coil", p.build());
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(baseModel(), {}, [], FEATURES),
      values: {},
      scriptHash: "sha256:part-at-role",
    });
    expect(out.kind).toBe("part_types");
    if (out.kind !== "part_types") return;
    const def = out.types[0]?.definition;
    expect(def?.connectors.find((c) => c.id === "supply")).toMatchObject({ role: "source" });
    expect(def?.connectors.find((c) => c.id === "cw_in")).toMatchObject({ role: "load" });
    expect(def?.connectors.find((c) => c.id === "bypass")).toMatchObject({ role: "passthrough", openAsDesigned: true });
  });

  it("discovers connector role, open ends, connector disposition, building.setUnitSystem, and checks.mergeBranches settings in reference & declarations", () => {
    const partsRole = queryKitNamespace("parts", "role");
    expect(partsRole).not.toBeNull();
    expect(partsRole?.compact).toBe(false);
    expect(partsRole?.functions.map((f) => f.name)).toEqual(
      expect.arrayContaining(["PartBuilder.connector", "PartBuilder.connectorAt"]),
    );

    expect(referenceTopic("open ends")).toMatchObject({
      kind: "recipe",
      name: "Open ends and connector dispositions",
      task: "open ends and connectors",
    });
    expect(referenceTopic("connector disposition")).toMatchObject({
      kind: "recipe",
      name: "Open ends and connector dispositions",
    });
    expect(referenceTopic("connector role")).toMatchObject({
      kind: "recipe",
      name: "Open ends and connector dispositions",
      uses: expect.arrayContaining(["PartBuilder.connector", "PartBuilder.connectorAt"]),
    });
    expect(referenceTopic("building.setUnitSystem")).toMatchObject({
      kind: "function",
      name: "building.setUnitSystem",
    });
    expect(referenceTopic("checks.mergeBranches")).toMatchObject({
      kind: "function",
      name: "checks.mergeBranches",
      signature: expect.stringContaining("baseSettings?: ModelSettings"),
    });
    // Exact ctx.edit commands and unknown strings stay null so command lookup & did-you-mean keep working.
    expect(referenceTopic("lock_elements")).toBeNull();
    expect(referenceTopic("no such thing at all")).toBeNull();

    const decls = kitDeclarations();
    expect(decls).toContain('export type ConnectorRole = "source" | "load" | "passthrough"');
    expect(decls).toContain("export interface ConnectorOnFace extends ConnectorSpec");
    expect(decls).toContain("export interface ConnectorAtSpec extends ConnectorSpec");
    expect(decls).toContain("export interface ModelSettings");
    expect(decls).toContain("export interface SettingsMergeResult");
    expect(decls).toContain('setUnitSystem(ctx: ScriptContext, unitSystem: "imperial" | "metric"): void');
  });

  it("building.setUnitSystem no-ops when unchanged and emits set_model_unit_system when switching", async () => {
    const model = baseModel();
    const noopScript = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        building.setUnitSystem(ctx, "imperial");
        ctx.report("noop", true);
      },
    });
    const noopOut = await runScript(noopScript, {
      slice: sliceModel(model, { levels: true }, [], FEATURES),
      values: {},
      scriptHash: "sha256:unit-noop",
    });
    expect(noopOut.kind).toBe("edits");
    if (noopOut.kind === "edits") {
      expect(noopOut.steps).toBe(0);
      expect(noopOut.batches).toEqual([]);
    }

    const switchScript = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        building.setUnitSystem(ctx, "metric");
        // Second call to metric in the same script sees the updated working copy and no-ops.
        building.setUnitSystem(ctx, "metric");
      },
    });
    const switchOut = await runScript(switchScript, {
      slice: sliceModel(model, { levels: true }, [], FEATURES),
      values: {},
      scriptHash: "sha256:unit-switch",
    });
    expect(switchOut.kind).toBe("edits");
    if (switchOut.kind !== "edits") return;
    expect(switchOut.steps).toBe(1);
    expect(switchOut.batches[0]?.commands).toEqual([
      { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" },
    ]);
    const checked = checkScriptOutput(model, switchOut, { features: FEATURES, pictures: false });
    expect(checked.ok).toBe(true);
  });

  it("checks.mergeBranches merges ModelSettings via threeWayMergeSettings and supports resolutions", async () => {
    const baseSettings: ModelSettings = { ...DEFAULT_SETTINGS, unitSystem: "imperial" };
    const oursDisjoint: ModelSettings = { ...baseSettings, strictProvenance: true };
    const theirsDisjoint: ModelSettings = { ...baseSettings, unitSystem: "metric" };

    const oursConflict: ModelSettings = { ...baseSettings, minStraightMm: 200 };
    const theirsConflict: ModelSettings = { ...baseSettings, minStraightMm: 250 };

    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        const cleanMerge = checks.mergeBranches(ctx, {
          base: {},
          ours: {},
          theirs: {},
          baseSettings,
          oursSettings: oursDisjoint,
          theirsSettings: theirsDisjoint,
        });
        const conflictMerge = checks.mergeBranches(ctx, {
          base: {},
          ours: {},
          theirs: {},
          baseSettings,
          oursSettings: oursConflict,
          theirsSettings: theirsConflict,
        });
        const resolvedMerge = checks.mergeBranches(ctx, {
          base: {},
          ours: {},
          theirs: {},
          baseSettings,
          oursSettings: oursConflict,
          theirsSettings: theirsConflict,
          resolutions: [{ elementId: MODEL_SETTINGS_MERGE_ID, field: "minStraightMm", choose: "theirs" }],
        });
        ctx.report("cleanMerge", cleanMerge);
        ctx.report("conflictMerge", conflictMerge);
        ctx.report("resolvedMerge", resolvedMerge);
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(baseModel(), { levels: true }, [], FEATURES),
      values: {},
      scriptHash: "sha256:merge-settings",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const cleanMerge = out.report?.find((r) => r.label === "cleanMerge")?.value as MergeBranchesReport;
    const conflictMerge = out.report?.find((r) => r.label === "conflictMerge")?.value as MergeBranchesReport;
    const resolvedMerge = out.report?.find((r) => r.label === "resolvedMerge")?.value as MergeBranchesReport;

    expect(cleanMerge.clean).toBe(true);
    expect(cleanMerge.settings?.conflict).toBeNull();
    expect(cleanMerge.settings?.nextSettings).toMatchObject({ strictProvenance: true, unitSystem: "metric" });

    expect(conflictMerge.clean).toBe(false);
    expect(conflictMerge.settings?.conflict).toMatchObject({ elementId: MODEL_SETTINGS_MERGE_ID, kind: "both_modified" });
    expect(conflictMerge.conflicts.some((c) => c.elementId === MODEL_SETTINGS_MERGE_ID)).toBe(true);

    expect(resolvedMerge.clean).toBe(true);
    expect(resolvedMerge.settings?.conflict).toBeNull();
    expect(resolvedMerge.settings?.nextSettings).toMatchObject({ minStraightMm: 250 });
  });
});
