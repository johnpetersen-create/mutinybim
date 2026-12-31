/**
 * @jest-environment node
 *
 * #2346 script kit exposure: documents.specDraft and documents.checkSubstitution.
 * Covers read-only preview execution, option validation, natural reference discovery,
 * and non-regression of existing reference queries.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, equipment, parts, runScript, searchReference, sliceModel, units } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function emptyModel(modelId = "spec-kit-test"): ModelState {
  return {
    modelId,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function applyOutput(base: ModelState, output: Awaited<ReturnType<typeof runScript>>): ModelState {
  if (output.kind !== "edits") throw new Error("Expected edits output");
  const featureSet = new Set<string>(FEATURES);
  let cur = base;
  for (const batch of output.batches) {
    const r = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(cur, batch as Command));
    if (!r.ok) throw new Error(`Batch failed: ${r.error.message}`);
    cur = r.model;
  }
  return cur;
}

describe("documents.specDraft and documents.checkSubstitution (#2346)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("drafts a brand-neutral spec, checks equivalent and shortfall substitutes, and emits zero model edits", async () => {
    const setup = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const level = ctx.model.levels()[0]?.id ?? ctx.id("L1");
        if (ctx.model.levels().length === 0) {
          ctx.edit({ type: "create_level", levelId: level, name: "Level 1", elevationMm: 0 });
        }
        const p = parts.part("VendorX Model Z-500", { category: "mechanical_equipment", type: "Z-500" });
        p.box({ length: units.mm(1500), width: units.mm(900), height: units.mm(1100) });
        p.param("manufacturer", { label: "Manufacturer", kind: "text", value: "VendorX Corp" });
        p.param("model_number", { label: "Model Number", kind: "text", value: "Z-500-PRO" });
        p.param("cooling_output", { label: "Cooling Output", kind: "number", unit: "kW", value: 200 });
        p.param("pressure_drop", { label: "Pressure Drop", kind: "number", unit: "Pa", value: 180 });
        p.connector("back", {
          id: "power",
          label: "Main Power",
          domain: "electrical",
          systemKind: "power",
          shape: "none",
          voltage: 480,
          poles: 3,
          role: "load",
        });
        const typeId = ctx.id("pt-z500");
        ctx.edit({ type: "save_part_types", types: [{ typeId, definition: p.build() }] });
        const placed = equipment.place(ctx, { level, type: typeId, at: { x: units.mm(1000), y: units.mm(1000) }, mark: "CRAH-1" });
        ctx.report("ids", { typeId, partId: placed.id });
      },
    });
    const base = emptyModel("spec-kit-test");
    const setupOut = await runScript(setup, { slice: sliceModel(base, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "setup-1" });
    const seededModel = applyOutput(base, setupOut);
    const idsReport = setupOut.report?.find((r) => r.label === "ids")?.value as { partId: string };
    const { partId } = idsReport;

    const reviewScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const draft = documents.specDraft(ctx, {
          elementIds: [partId],
          directions: { cooling_output: "min", pressure_drop: "max" },
          basisOfDesignNotes: "Preliminary mechanical schedule",
        });
        const okCheck = documents.checkSubstitution(ctx, {
          specDraft: draft,
          proposed: {
            label: "NeutralAlt A-210",
            values: {
              cooling_output: { value: 210_000, unit: "W" },
              pressure_drop: { value: 160, unit: "Pa" },
              overall_length: { value: 1480, unit: "mm" },
              overall_width: { value: 890, unit: "mm" },
              overall_height: { value: 1080, unit: "mm" },
            },
            connections: [
              { portId: "power", domain: "electrical", systemKind: "power", shape: "none", poles: 3, role: "load", attributes: { voltage: 480 } },
            ],
          },
        });
        const shortCheck = documents.checkSubstitution(ctx, {
          specDraft: draft,
          proposed: {
            label: "ShortAlt S-170",
            values: {
              cooling_output: { value: 170, unit: "kW" },
              pressure_drop: { value: 220, unit: "Pa" },
              overall_length: { value: 1500, unit: "mm" },
              overall_width: { value: 900, unit: "mm" },
              overall_height: { value: 1100, unit: "mm" },
            },
            connections: [
              { portId: "power", domain: "electrical", systemKind: "power", shape: "none", poles: 3, role: "load", attributes: { voltage: 480 } },
            ],
          },
        });
        ctx.report("draft", {
          neutralText: draft.neutralText,
          strippedFields: draft.strippedFields,
          totals: draft.totals,
        });
        ctx.report("okCheck", {
          overallStatus: okCheck.overallStatus,
          totals: okCheck.totals,
        });
        ctx.report("shortCheck", {
          overallStatus: shortCheck.overallStatus,
          divergenceDraft: shortCheck.divergenceDraft,
        });
      },
    });

    const out = await runScript(reviewScript, { slice: sliceModel(seededModel, reviewScript.manifest.reads, [], FEATURES), values: {}, scriptHash: "review-1" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    // Strictly read-only: zero edit batches emitted.
    expect(out.batches).toEqual([]);

    const draft = out.report?.find((r) => r.label === "draft")?.value as Pick<ReturnType<typeof documents.specDraft>, "neutralText" | "strippedFields" | "totals">;
    const okCheck = out.report?.find((r) => r.label === "okCheck")?.value as Pick<ReturnType<typeof documents.checkSubstitution>, "overallStatus" | "totals">;
    const shortCheck = out.report?.find((r) => r.label === "shortCheck")?.value as Pick<ReturnType<typeof documents.checkSubstitution>, "overallStatus" | "divergenceDraft">;
    expect(draft.neutralText).not.toContain("VendorX");
    expect(draft.neutralText).not.toContain("Z-500");
    expect(draft.strippedFields.map((f) => f.canonicalKey).sort()).toEqual(["manufacturer", "modelNumber"]);
    expect(okCheck.overallStatus).toBe("equivalent");
    expect(shortCheck.overallStatus).toBe("shortfalls");
    expect(shortCheck.divergenceDraft.requiresHumanApproval).toBe(true);
    expect(shortCheck.divergenceDraft.recordDivergenceSpec?.elementIds).toEqual([partId]);
  });

  it("refuses unknown top-level and nested options fail-closed", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as Parameters<typeof documents.specDraft>[0];
    expect(() => documents.specDraft(fakeCtx, { elementIds: ["p1"], badOpt: true } as never)).toThrow(/badOpt/);
    expect(() => documents.specDraft(fakeCtx, {
      elementIds: ["p1"],
      requirements: [{ key: "k", direction: "min", value: 1, wrongKey: 2 } as never],
    })).toThrow(/wrongKey/);
    expect(() => documents.checkSubstitution(fakeCtx, {
      elementIds: ["p1"],
      proposed: { label: "Alt", extraProp: 1 } as never,
    })).toThrow(/extraProp/);
    expect(() => documents.checkSubstitution(fakeCtx, {
      elementIds: ["p1"],
      proposed: { label: "Alt", connections: [{ portId: "p", bogusField: 1 } as never] },
    })).toThrow(/bogusField/);
  });

  it("refuses documents.specDraft on a partial read slice", async () => {
    const partial = defineScript({
      kind: "layout",
      reads: { kinds: ["level"] },
      parameters: {},
      run(ctx) {
        documents.specDraft(ctx, { elementIds: ["any"] });
      },
    });
    const base = emptyModel("partial-test");
    const withWall: ModelState = {
      ...base,
      elements: {
        L1: { id: "L1" as never, kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 },
      },
    };
    const fullSlice = sliceModel(withWall, partial.manifest.reads, [], FEATURES);
    const { complete: _omitted, ...partialSlice } = fullSlice;
    await expect(
      runScript(partial, { slice: partialSlice, values: {}, scriptHash: "partial-1" }),
    ).rejects.toThrow(/complete working model|reads: \{ all: true \}/);
  });

  it("discovers documents.specDraft and documents.checkSubstitution via natural queries while preserving underlay discovery", () => {
    expect(searchReference("brand-neutral specification draft", 3).map((h) => h.name)).toContain("documents.specDraft");
    expect(searchReference("strip manufacturer and model from specification", 3).map((h) => h.name)).toContain("documents.specDraft");
    expect(searchReference("check substitution equivalence", 3).map((h) => h.name)).toContain("documents.checkSubstitution");
    expect(searchReference("compare proposed substitute against specification", 3).map((h) => h.name)).toContain("documents.checkSubstitution");
    // Mandatory non-regression check:
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
