/**
 * @jest-environment node
 *
 * #2285 Later Step 2 end-to-end script + host export integration test:
 * `documents.exportModel(ctx, { format: "bom-xlsx", options })` ->
 * `exportScopeIssue` -> `exportScriptRequests` -> `sha384` + legacy `sha256`
 * ledger -> read-back via `@permitzip/bim-sheets/xlsx-workbook` (`readXlsxCellRange`).
 */
import { createHash } from "node:crypto";
import { DEFAULT_SETTINGS, asRevision, withLeadTime, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { readXlsxCellRange } from "@permitzip/bim-sheets/xlsx-workbook";
import { defineScript, documents, parseScriptOutput, runScript, sliceModel } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { exportScopeIssue, exportScriptRequests, type ExportArtifactToPersist } from "../src/scripts/export-files";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;

function fixtureModel(): ModelState {
  const board: PartTypeDefinition = withLeadTime({
    familyName: "Switchboard",
    typeName: "4000 A",
    category: "electrical_equipment",
    typeParams: [
      { name: "manufacturer", label: "Manufacturer", kind: "text" },
      { name: "model_number", label: "Model", kind: "text" },
      { name: "cut_sheet", label: "Cut sheet", kind: "text" },
    ],
    typeValues: { manufacturer: "Demo Electric", model_number: "SB-4000", cut_sheet: "cut-sheet:SB-4000" },
    instanceParams: [],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, 500], size: [1200, 600, 2000] }],
    symbol: [],
    tagFields: [],
    source: { kind: "builtin", libraryVersion: "test" },
  }, { weeks: 40, source: "Synthetic quote Q-1", basis: "selected" });

  return {
    modelId: "mcp-bom-xlsx",
    revision: asRevision(5),
    connections: [],
    settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries([
      el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
      el({ id: "st-1", kind: "construction_stage", stage: { name: "Phase 2B", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-05-01" } }),
      el({ id: "t.sb", kind: "part_type", definition: board }),
      el({ id: "sb-1", kind: "part", typeId: "t.sb", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SB-1", values: {}, constructionStageId: "st-1" }),
      el({ id: "sb-2", kind: "part", typeId: "t.sb", levelId: "L1", position: { x: 2000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SB-2", values: {}, constructionStageId: "st-1" }),
    ].map((e) => [e.id, e])),
  };
}

describe("bom-xlsx via documents.exportModel and MCP host exportScriptRequests (#2285)", () => {
  it("exports a verified 3-sheet .xlsx workbook with sha384 + legacy sha256 digests and reads back cleanly via bim-sheets", async () => {
    const model = fixtureModel();
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, {
          format: "bom-xlsx",
          fileName: "procurement-pack",
          options: { longLeadOverWeeks: 12, statusDate: "2026-06-01", atRiskWindowDays: 14 },
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, { all: true }, [], FEATURES), values: {}, scriptHash: "sha256:bom-xlsx-e2e" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits output");
    expect(out.exports).toHaveLength(1);
    expect(await exportScopeIssue(model, out.exports!)).toBeNull();

    const persisted: ExportArtifactToPersist[] = [];
    const files = await exportScriptRequests(model, out.exports!, {
      timeStamp: "2026-06-01T00:00:00.000Z",
      persist: async (artifact) => {
        persisted.push(artifact);
        return { filePath: `/tmp/${artifact.fileName}` };
      },
    });

    expect(files).toHaveLength(1);
    const [file] = files;
    const [saved] = persisted;
    expect(file!.target).toBe("bom-xlsx");
    expect(file!.fileName).toBe("procurement-pack.xlsx");
    expect(file!.mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(file!.digest).toBe(`sha384:${createHash("sha384").update(saved!.bytes).digest("hex")}`);
    expect(file!.sha256).toBe(createHash("sha256").update(saved!.bytes).digest("hex"));
    expect(file!.metadata?.counts).toMatchObject({ sheets: 3, product_lines: 1, long_lead: 1, late: 1 });

    // Read all 3 sheets back through the repo's own OOXML reader (@permitzip/bim-sheets/xlsx-workbook).
    const summary = readXlsxCellRange(saved!.bytes, "Summary", "A1:C5");
    expect(summary.cells.find((c) => c.cell === "B2")).toMatchObject({ value: { kind: "text", raw: "mcp-bom-xlsx" } });
    expect(summary.cells.find((c) => c.cell === "B3")).toMatchObject({ value: { kind: "number", raw: "5" } });

    const bom = readXlsxCellRange(saved!.bytes, "Bill of Materials", "A1:T2");
    expect(bom.cells.find((c) => c.cell === "B2")).toMatchObject({ value: { kind: "text", raw: "t.sb" } });
    expect(bom.cells.find((c) => c.cell === "K2")).toMatchObject({ value: { kind: "number", raw: "2" } });
    expect(bom.cells.find((c) => c.cell === "N2")).toMatchObject({ value: { kind: "number", raw: "40" } });
    expect(bom.cells.find((c) => c.cell === "R2")).toMatchObject({ value: { kind: "text", raw: "YES" } });

    const timeline = readXlsxCellRange(saved!.bytes, "Long-Lead Timeline", "A1:R2");
    expect(timeline.cells.find((c) => c.cell === "L2")).toMatchObject({ value: { kind: "text", raw: "Phase 2B" } });
    expect(timeline.cells.find((c) => c.cell === "M2")).toMatchObject({ value: { kind: "text", raw: "2027-02-01" } });
    expect(timeline.cells.find((c) => c.cell === "N2")).toMatchObject({ value: { kind: "text", raw: "2026-04-27" } });
    expect(timeline.cells.find((c) => c.cell === "O2")).toMatchObject({ value: { kind: "number", raw: "-35" } });
    expect(timeline.cells.find((c) => c.cell === "P2")).toMatchObject({ value: { kind: "text", raw: "late" } });
  });

  it("refuses invalid scope and unknown options upfront in documents.exportModel and parseScriptOutput", async () => {
    const model = fixtureModel();
    const badScope = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, { format: "bom-xlsx", scope: { level: "L1" } });
      },
    });
    await expect(runScript(badScope, { slice: sliceModel(model, { all: true }, [], FEATURES), values: {}, scriptHash: "sha256:bad-scope" }))
      .rejects.toThrow(/whole saved revision/);

    const badOption = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        documents.exportModel(ctx, { format: "bom-xlsx", options: { bogusOption: 1 } });
      },
    });
    await expect(runScript(badOption, { slice: sliceModel(model, { all: true }, [], FEATURES), values: {}, scriptHash: "sha256:bad-opt" }))
      .rejects.toThrow(/unknown bom-xlsx option "bogusOption"/);

    // Output schema also rejects crafted non-model bom-xlsx requests directly.
    expect(() =>
      parseScriptOutput({
        kind: "edits",
        label: "Bad bom",
        steps: 0,
        batches: [],
        exports: [{ target: "bom-xlsx", scope: { kind: "level", levelId: "L1" }, label: "Bad" }],
      }),
    ).toThrow(/whole saved model/);

    // exportScopeIssue also refuses non-model scope before any file is written.
    expect(await exportScopeIssue(model, [{ target: "bom-xlsx", scope: { kind: "level", levelId: "L1" }, label: "Level BOM" }]))
      .toMatch(/writes the whole model, not one level/);
  });
});
