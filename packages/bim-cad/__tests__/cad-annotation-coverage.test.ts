/** @jest-environment node */
import { ACadVersion, BlockRecord, CadDocument, DimensionAligned, DwgWriter, DxfWriter, Insert, Line, Ole2Frame, ProxyEntity, TableEntity, TableEntityColumn, TableEntityRow, TextEntity, XYZ } from "@node-projects/acad-ts";
import { parseCadFile } from "../src/read-cad";

function drawing(format: "dxf" | "dwg"): Uint8Array {
  const doc = new CadDocument(ACadVersion.AC1032);
  const { entities, blockRecords } = doc;
  if (!entities || !blockRecords) throw new Error("The new drawing has no entity or block table.");
  const label = new TextEntity();
  label.insertPoint = new XYZ(10, 20, 0);
  label.height = 3;
  label.value = "AREA 31";
  entities.add(label);
  const block = new BlockRecord("*T1");
  blockRecords.add(block);
  const table = new TableEntity(block);
  table.columns.push(new TableEntityColumn());
  table.rows.push(new TableEntityRow());
  entities.add(table);
  const graphics = new BlockRecord("*T2");
  blockRecords.add(graphics);
  const tableLabel = new TextEntity();
  tableLabel.value = "ROOM NAMES";
  tableLabel.height = 3;
  graphics.entities.add(tableLabel);
  const drawnTable = new TableEntity(graphics);
  drawnTable.columns.push(new TableEntityColumn());
  drawnTable.rows.push(new TableEntityRow());
  entities.add(drawnTable);
  const dimension = new DimensionAligned();
  dimension.firstPoint = new XYZ(1, 0, 0);
  dimension.secondPoint = new XYZ(2, 0, 0);
  entities.add(dimension);
  entities.add(new Ole2Frame());
  entities.add(new ProxyEntity());
  return written(doc, format);
}

function written(doc: CadDocument, format: "dxf" | "dwg"): Uint8Array {
  if (format === "dwg") return DwgWriter.writeToBuffer(doc);
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => chunks.push(chunk) }, doc);
  return new TextEncoder().encode(chunks.join(""));
}

describe("native CAD annotation coverage", () => {
  it.each(["dxf", "dwg"] as const)("separates retained labels from unread annotation objects in %s", (format) => {
    const parsed = parseCadFile(drawing(format), { format });
    expect(parsed.vectors.texts?.map((row) => row.text)).toEqual(["AREA 31", "ROOM NAMES"]);
    expect(parsed.annotationCoverage).toEqual([
      { kind: "dimension", status: "not-read", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
      { kind: "embedded-object", status: "not-read", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
      { kind: "label", status: "label-only", occurrences: 2, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
      { kind: "proxy", status: "not-read", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
      { kind: "table", status: "block-graphics-only", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
      { kind: "table", status: "not-read", occurrences: 1, sampleHandle: expect.stringMatching(/^[\dA-F]+$/) },
    ]);
    expect(parsed.warnings).toEqual(expect.arrayContaining([
      expect.stringMatching(/did not read 1 embedded object.*handle/),
      expect.stringMatching(/did not read 1 proxy object.*handle/),
      expect.stringMatching(/did not read 1 table.*handle/),
      expect.stringMatching(/showed block graphics for 1 table.*did not read the table cells/),
    ]));
  });

  /** One line inside `depth` blocks, each holding the next. */
  function nested(depth: number): CadDocument {
    const doc = new CadDocument(ACadVersion.AC1032);
    let inner = new BlockRecord(`B${depth}`);
    const line = new Line();
    line.endPoint = new XYZ(10, 0, 0);
    inner.entities.add(line);
    doc.blockRecords?.add(inner);
    for (let i = depth - 1; i > 0; i--) {
      const outer = new BlockRecord(`B${i}`);
      outer.entities.add(new Insert(inner));
      doc.blockRecords?.add(outer);
      inner = outer;
    }
    doc.entities?.add(new Insert(inner));
    // The same block twice skips one insert in the file, not two.
    doc.entities?.add(new Insert(inner));
    return doc;
  }

  it.each(["dxf", "dwg"] as const)("says when blocks in a %s are nested too deep to read", (format) => {
    const read = (depth: number) => parseCadFile(written(nested(depth), format), { format });
    expect(read(8)).toMatchObject({ vectors: { segments: [[0, 0, 10, 0, 0], [0, 0, 10, 0, 0]] }, warnings: [] });
    expect(read(9)).toMatchObject({ vectors: { segments: [] }, warnings: ["Skipped 1 block insert past the limit of 8 nested blocks, with everything inside. Check the source drawing for what is missing."] });
  });

  it("says when an inserted block could not be read", () => {
    const file = new TextDecoder().decode(written(nested(1), "dxf")).replace(/(AcDbBlockReference\s+66\s+0\s+2\s+)B1/, "$1Gone");
    expect(parseCadFile(new TextEncoder().encode(file), { format: "dxf" })).toMatchObject({
      vectors: { segments: [[0, 0, 10, 0, 0]] },
      warnings: ["Skipped 1 block insert whose block could not be read. Check the source drawing for what is missing."],
    });
  });
});
