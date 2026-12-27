import assert from "node:assert/strict";
import test from "node:test";
import { buildSheetSceneFor, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { nodeNoteFonts, renderSheetPdf } from "@permitzip/bim-sheets";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { commit, seed } from "./fixture-model.mts";

const DEFINITION: ScheduleDefinitionV2 = {
  name: "Fixture load selection",
  source: { kind: "classes", classes: ["mep.mechanical_equipment"], includeSubclasses: false },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "AUDIT ID", widthMm: 60 },
    { id: "load", kind: "parameter", path: "fixture_load", heading: "AUDIT VA", total: true, unit: "VA", precision: { kind: "decimals", digits: 1 }, widthMm: 60 },
  ],
  filters: [{ path: "mark", op: "contains", value: "REG-" }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: true,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NO MATCHES" },
};

function fixture(): ModelState {
  let model = commit(seed, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  let index = 0;
  // Reverse the written order and give the filtered row the biggest value.
  for (const [partId, mark, load] of [["b", "REG-B", 170], ["excluded", "HIDE-X", 911], ["a", "REG-A", 130]] as const) {
    model = commit(model, {
      type: "place_part", partId, typeId: "synthetic-load-type", levelId: "L1", position: { x: 1000 * ++index, y: 1200 }, mark,
      ...(index !== 1 ? {} : { partType: {
        familyName: "Fixture equipment", typeName: "Synthetic load", category: "mechanical_equipment",
        typeParams: [], typeValues: {}, instanceParams: [{ name: "fixture_load", label: "Fixture load", kind: "number", unit: "va" }],
        connectors: [], geometry: [{ kind: "box", center: [0, 0, 100], size: [200, 200, 200] }],
        symbol: [{ kind: "rect", center: [0, 0], size: [200, 200] }], tagFields: ["mark"],
        source: { kind: "builtin", libraryVersion: "test" },
      } }),
      values: { fixture_load: load },
    });
  }
  model = commit(model, { type: "create_sheet", sheetId: "audit", number: "M-801", name: "Synthetic quantity audit" });
  model = commit(model, { type: "create_view", viewId: "audit-view", name: DEFINITION.name, viewType: "schedule", props: { scheduleV2: DEFINITION } });
  return commit(model, { type: "place_viewport", viewportId: "audit-vp", sheetId: "audit", viewId: "audit-view", center: { x: 260, y: 160 } });
}

function independentRows(model: ModelState): [string, number][] {
  // This is a raw-record projection, not the schedule engine, scene, or export formatter.
  const rows: [string, number][] = [];
  for (const record of Object.values(model.elements)) {
    if (record.kind !== "part" || record.typeId !== "synthetic-load-type" || !record.mark?.startsWith("REG-")) continue;
    const raw = record.values.fixture_load;
    assert(typeof raw === "number");
    rows.push([record.mark, raw]);
  }
  return rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

/** Read the real PDF writer's WinAnsi text operands. No scene-derived expected strings. */
async function printedText(model: ModelState): Promise<string[]> {
  const scene = buildSheetSceneFor(model, "audit", { projectName: "Synthetic quantity audit" });
  const { bytes, substitutedText } = await renderSheetPdf(scene, {
    title: "M-801", modelRevision: model.revision, snapshotSha256: "0".repeat(64), renderer: "test",
  }, nodeNoteFonts());
  assert.deepEqual(substitutedText, []);
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 1);
  const stream = pdf.getPage(0).node.Contents();
  const operands = (stream instanceof PDFArray ? stream.asArray() : [stream]).flatMap((ref) => {
    const raw = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
    assert(raw instanceof PDFRawStream);
    const content = Buffer.from(decodePDFRawStream(raw).decode()).toString("latin1");
    return Array.from(content.matchAll(/<([a-f0-9]+)> Tj/gi), (match) => Buffer.from(match[1]!, "hex").toString("latin1"));
  });
  assert(operands.length > 10, "fixture PDF must have readable text operands");
  return operands;
}

function reconcile(text: readonly string[], nativeRows: readonly [string, number][]): void {
  const names = new Set(["AUDIT ID", "AUDIT VA", "GRAND TOTAL"]);
  const payload = text.filter((cell) => names.has(cell) || /^(REG-|HIDE-)|^\d+(?:\.\d+)?\s+VA$/.test(cell));
  const value = (va: number) => `${va.toFixed(1)} VA`;
  assert.deepEqual(payload, ["AUDIT ID", "AUDIT VA", ...nativeRows.flatMap(([mark, load]) => [mark, value(load)]),
    "GRAND TOTAL", value(nativeRows.reduce((total, [, load]) => total + load, 0))]);
}

test("FVR #93 — exported rows, filtering, and grand total reconcile against native records", async () => {
  const model = fixture();
  const rows = independentRows(model);
  assert.deepEqual(rows, [["REG-A", 130], ["REG-B", 170]]);
  const firstPdf = await printedText(model);
  reconcile(firstPdf, rows);
  const changed = commit(model, { type: "set_parameters", id: "a", scope: "instance", values: { fixture_load: 210 } });
  const newRows = independentRows(changed);
  assert.deepEqual(newRows, [["REG-A", 210], ["REG-B", 170]]);
  const secondPdf = await printedText(changed);
  reconcile(secondPdf, newRows);
  assert.throws(() => reconcile(secondPdf, rows), assert.AssertionError, "stale expected rows must not pass");
  assert.throws(() => reconcile([...secondPdf, "HIDE-X"], newRows), assert.AssertionError, "an excluded row must not pass");
});
