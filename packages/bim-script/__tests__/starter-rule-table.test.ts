/**
 * @jest-environment node
 *
 * Issue #2264 Later Step 2: Firm's own starter rule table as a reviewed library item.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { BUILTIN_FIRM_STARTER_RULE_TABLES, contentHashOf, makeItem, type StarterRuleTableItem } from "@permitzip/bim-library";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, searchReference, sliceModel, units } from "@permitzip/bim-script";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  let m: ModelState = { modelId: "srt", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_space", spaces: [{ spaceId: "room-1", number: "101", name: "Bay 1", levelId: "L1" }] },
  ];
  for (const command of commands) {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  return m;
}

function pinnedTable(): StarterRuleTableItem {
  const base = BUILTIN_FIRM_STARTER_RULE_TABLES[0]!;
  return {
    ...base,
    contentHash: contentHashOf(makeItem("starter_rule_table", base)),
  };
}

describe("documents.resolveStarterRuleTable & documents.applyStarterRuleTable (#2264)", () => {
  it("resolves a firm starter rule table read-only with caller overrides and zero model mutations", async () => {
    const table = pinnedTable();
    let captured: ReturnType<typeof documents.resolveStarterRuleTable> | undefined;
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        captured = documents.resolveStarterRuleTable(ctx, table, {
          overrides: {
            "bay.clear_height": { value: 36, basis: "owner_brief", source: "Owner brief §2.1", note: "High-bay racking" },
            "wall.thickness": { value: 254, unit: "mm", basis: "firm_standard", source: "Structural memo #4" },
          },
          targetUnitSystem: "metric",
        });
        ctx.report("Resolved", captured.summary);
      },
    });

    const out = await withUpgradePolicy(() => true, () =>
      runScript(script, { slice: sliceModel(baseModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:starter-rule-resolve" }),
    );
    expect(out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []).toEqual([]);
    expect(captured).toBeDefined();
    expect(captured!.table.key).toBe("firm:starter.warehouse_bay");
    expect(captured!.table.unitSystem).toBe("metric");
    expect(captured!.overridesApplied).toEqual(["bay.clear_height", "wall.thickness"]);
    expect(captured!.values["bay.clear_height"]).toBeCloseTo(10.9728, 3);
    expect(captured!.values["wall.thickness"]).toBeCloseTo(254, 2);
    expect(captured!.unverifiedKeys).toEqual(["dock.door_height", "dock.door_width"]);
    expect(captured!.basisByKey["bay.clear_height"]?.maturity).toBe("selected");
  });

  it("stages a reviewed determination pinning libraryTemplateRef and optional per-field set_element_basis in one atomic preview", async () => {
    const table = pinnedTable();
    let appliedResult: ReturnType<typeof documents.applyStarterRuleTable> | undefined;
    let createdWallId = "";
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        createdWallId = building.wall(ctx, {
          id: "wall-1",
          level: "L1",
          from: { x: units.ft(0), y: units.ft(0) },
          to: { x: units.ft(40), y: units.ft(0) },
          height: units.ft(36),
          thickness: units.in(8),
        });
        appliedResult = documents.applyStarterRuleTable(ctx, table, {
          id: "det-starter-wh-1",
          subject: { kind: "space", id: "room-1" },
          decidedBy: "A. Engineer",
          decidedAt: "2026-12-31T05:00:00Z",
          publicNote: "Applied firm warehouse bay starter rule table with owner clear-height override.",
          overrides: {
            "bay.clear_height": { value: 36, basis: "owner_brief", source: "Owner brief §2.1", note: "High-bay racking" },
          },
          elementIds: [createdWallId],
          elementKeyMap: {
            height: "bay.clear_height",
            thickness: "wall.thickness",
          },
        });
        ctx.report("Applied", appliedResult.determinationId);
      },
    });

    const initial = baseModel();
    const out = await withUpgradePolicy(() => true, () =>
      runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:starter-rule-apply" }),
    );
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const commands = out.batches.flatMap((b) => b.commands);
    expect(commands).toHaveLength(4);

    const detCmd = commands.find((c) => c.type === "record_determination");
    expect(detCmd?.type).toBe("record_determination");
    if (detCmd?.type === "record_determination") {
      expect(detCmd.determinationId).toBe("det-starter-wh-1");
      expect(detCmd.subject).toEqual({ kind: "space", id: "room-1" });
      expect(detCmd.key).toBe("firm:starter.warehouse_bay");
      expect(detCmd.libraryTemplateRef).toEqual({
        id: table.id,
        revision: table.revision,
        contentHash: table.contentHash,
      });
      expect(detCmd.decidedBy).toBe("A. Engineer");
      expect(detCmd.inputs?.some((i) => i.key === "bay.clear_height" && i.value === 36 && i.unit === "ft")).toBe(true);
    }

    const basisCmds = commands.filter((c) => c.type === "set_element_basis");
    expect(basisCmds).toHaveLength(2);
    expect(appliedResult?.basisStampedElementIds).toEqual([createdWallId]);
    expect(appliedResult?.basisWritesCount).toBe(2);

    // Execute every staged command against the kernel model to prove end-to-end validity.
    let m = initial;
    for (const cmd of commands) {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
      expect(r.ok).toBe(true);
      if (r.ok) m = r.model;
    }
    const wall = m.elements[createdWallId] as { valueBasis?: Record<string, { maturity: string; source?: { kind: string; ref?: string } }> };
    expect(wall.valueBasis?.height?.maturity).toBe("selected");
    expect(wall.valueBasis?.thickness?.maturity).toBe("assumed");
  });

  it("stamps record-level ValueBasis onto target elements when elementIds is given without elementKeyMap", async () => {
    const table = pinnedTable();
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.applyStarterRuleTable(ctx, table, {
          id: "det-starter-wh-2",
          decidedBy: "A. Engineer",
          elementIds: ["room-1"],
        });
      },
    });
    const out = await withUpgradePolicy(() => true, () =>
      runScript(script, { slice: sliceModel(baseModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:starter-rule-record-basis" }),
    );
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const cmds = out.batches.flatMap((b) => b.commands);
    expect(cmds).toHaveLength(2);
    expect(cmds[1]).toMatchObject({
      type: "set_element_basis",
      elementId: "room-1",
      basis: { maturity: "assumed", source: { kind: "person" } },
    });
  });

  it("refuses fail-closed on missing source, duplicate keys, out-of-bounds override, type mismatch, invalid subject, and unknown options", async () => {
    const table = pinnedTable();
    const runWith = async (fn: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) => {
      const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: fn });
      return withUpgradePolicy(() => true, () =>
        runScript(script, { slice: sliceModel(baseModel(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:starter-rule-refusals" }),
      );
    };

    await expect(
      runWith((ctx) => {
        documents.resolveStarterRuleTable(ctx, { ...table, entries: [{ ...table.entries[0]!, source: "" }] });
      }),
    ).rejects.toThrow(/source is required/);

    await expect(
      runWith((ctx) => {
        documents.resolveStarterRuleTable(ctx, { ...table, entries: [table.entries[0]!, table.entries[0]!] });
      }),
    ).rejects.toThrow(/duplicate entry key/);

    await expect(
      runWith((ctx) => {
        documents.resolveStarterRuleTable(ctx, table, { overrides: { "bay.width": { value: 150 } } });
      }),
    ).rejects.toThrow(/exceeds max/);

    await expect(
      runWith((ctx) => {
        documents.resolveStarterRuleTable(ctx, table, { overrides: { "bay.width": { value: "wide" } } });
      }),
    ).rejects.toThrow(/expected number/);

    await expect(
      runWith((ctx) => {
        documents.applyStarterRuleTable(ctx, table, { decidedBy: "Test", subject: { kind: "space" } });
      }),
    ).rejects.toThrow(/subject with kind "space" requires a non-empty string id/);

    await expect(
      runWith((ctx) => {
        documents.resolveStarterRuleTable(ctx, table, { bogusOption: true } as never);
      }),
    ).rejects.toThrow(/bogusOption/);

    await expect(
      runWith((ctx) => {
        documents.applyStarterRuleTable(ctx, table, { decidedBy: "Test", bogusOption: true } as never);
      }),
    ).rejects.toThrow(/bogusOption/);
  });

  it("is discoverable via searchReference and preserves documents.underlays top-3 rank for 'which PDF pages are linked'", () => {
    const resolveHits = searchReference("firm starter rule table overrides provenance", 5).map((h) => h.name);
    expect(resolveHits.slice(0, 3)).toContain("documents.resolveStarterRuleTable");

    const applyHits = searchReference("apply firm starter rule table library item determination", 5).map((h) => h.name);
    expect(applyHits.slice(0, 3)).toContain("documents.applyStarterRuleTable");

    const pdfHits = searchReference("which PDF pages are linked", 5).map((h) => h.name);
    expect(pdfHits.slice(0, 3)).toContain("documents.underlays");
  });
});
