/**
 * @jest-environment node
 *
 * #2285 Later Step 2: Bill of Materials & Long-Lead Timeline `.xlsx` workbook
 * export (`bom-xlsx`). Verifies:
 * - 3-sheet OOXML workbook (`Summary`, `Bill of Materials`, `Long-Lead Timeline`)
 * - Parts (selected, allowance, generic), runs (with per-size overrides), cut sheets,
 *   submittals, and 4D stages (dated, undated, unstaged)
 * - All urgency statuses (`late`, `order_now`, `at_risk`, `ok`, `scheduled`,
 *   `no_need_date`, `no_lead_time`)
 * - Numeric cell preservation vs `inlineStr` text cells, zero `<f>` formula nodes
 * - Byte-for-byte determinism and `sha384` digest
 * - Spreadsheet formula-injection neutralization (`=`, `+`, `-`, `@`, tab, CR, leading space)
 * - Empty model / missing stages / missing lead times / omitted threshold honesty
 * - Fail-closed refusal on unknown options, invalid values, and non-model scopes
 * - `exportReportOf("bom-xlsx", ...)` agreement with `exportTo("bom-xlsx", ...)`
 */
import { createHash } from "node:crypto";
import {
  ALLOWANCE_NOT_SELECTED,
  DEFAULT_SETTINGS,
  GENERIC_NOT_SELECTED,
  LEAD_TIME_WEEKS_PARAM,
  asElementId,
  asRevision,
  runProductValues,
  withLeadTime,
  withProductSelection,
  type BimElement,
  type ModelState,
  type PartTypeDefinition,
} from "../src";
import {
  BOM_WORKBOOK_MEDIA_TYPE,
  BOM_WORKBOOK_SHEET_NAMES,
  ExportTargetError,
  buildBomWorkbook,
  exportReportOf,
  exportTargetDeterminismProblem,
  exportTo,
  writeStaticWorkbook,
  type ExportTargetInput,
} from "../src/formats";

/** Minimal stored-ZIP reader for verifying kernel-emitted `.xlsx` bytes directly. */
function readStoredZipEntries(bytes: Uint8Array): ReadonlyMap<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const out = new Map<string, string>();
  let offset = 0;
  while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    expect(method).toBe(0);
    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    expect(compSize).toBe(uncompSize);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const data = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
    out.set(name, data);
    offset = dataStart + compSize;
  }
  return out;
}

interface ParsedCell {
  readonly ref: string;
  readonly kind: "number" | "inlineStr";
  readonly raw: string;
}

function unescapeXml(s: string): string {
  return s
    .replaceAll("&#13;", "\r")
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function parseSheetRows(xml: string): ParsedCell[][] {
  expect(xml).not.toContain("<f>");
  expect(xml).not.toContain("<f ");
  const rows: ParsedCell[][] = [];
  for (const rowMatch of xml.matchAll(/<row r="\d+">([\s\S]*?)<\/row>/g)) {
    const body = rowMatch[1] ?? "";
    const cells: ParsedCell[] = [];
    for (const cellMatch of body.matchAll(/<c r="([A-Z]+\d+)"(?: t="([^"]+)")?>([\s\S]*?)<\/c>/g)) {
      const ref = cellMatch[1] ?? "";
      const type = cellMatch[2];
      const inner = cellMatch[3] ?? "";
      if (type === "inlineStr") {
        const text = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "";
        cells.push({ ref, kind: "inlineStr", raw: unescapeXml(text) });
      } else {
        const num = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
        cells.push({ ref, kind: "number", raw: num });
      }
    }
    rows.push(cells);
  }
  return rows;
}

function readWorkbook(bytes: Uint8Array): { readonly sheetNames: string[]; readonly sheets: ReadonlyMap<string, ParsedCell[][]> } {
  const zip = readStoredZipEntries(bytes);
  expect(zip.get("[Content_Types].xml")).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml");
  const wbXml = zip.get("xl/workbook.xml") ?? "";
  const sheetNames = [...wbXml.matchAll(/<sheet name="([^"]+)"/g)].map((m) => unescapeXml(m[1] ?? ""));
  const sheets = new Map<string, ParsedCell[][]>();
  sheetNames.forEach((name, i) => {
    const xml = zip.get(`xl/worksheets/sheet${i + 1}.xml`);
    expect(xml).toBeDefined();
    sheets.set(name, parseSheetRows(xml!));
  });
  return { sheetNames, sheets };
}

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;

const typeOf = (familyName: string, typeName: string, typeValues: PartTypeDefinition["typeValues"] = {}): PartTypeDefinition => ({
  familyName,
  typeName,
  category: "electrical_equipment",
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

function richModel(): ModelState {
  // Switchboard: 40 wk, Early power 2027-01-04 -> orderBy 2026-03-30 (late against 2026-08-24)
  const board = withLeadTime(
    typeOf("Switchboard", "4000 A", { manufacturer: "Example Electric", model_number: "SB-4000", cut_sheet: "cut-sheet:SUB-26-01" }),
    { weeks: 40, source: "Quote Q-01", basis: "selected" },
  );
  // CRAH: 26 wk, MEP rough-in 2027-03-01 -> orderBy 2026-08-31 (at_risk = 7 days against 2026-08-24)
  const crah = withProductSelection(
    withLeadTime(typeOf("CRAH", "30 ton"), { weeks: 26, source: "Allowance Quote Q-02" }),
    { state: "allowance" },
  );
  // Chiller: 27 wk, MEP rough-in 2027-03-01 -> orderBy 2026-08-24 (order_now = 0 days against 2026-08-24)
  const chiller = withLeadTime(
    typeOf("Chiller", "500 ton", { manufacturer: "Example Thermal", model_number: "CH-500" }),
    { weeks: 27, source: "Quote Q-03" },
  );
  // Pump: 16 wk, MEP rough-in 2027-03-01 -> orderBy 2026-11-09 (ok = 77 days against 2026-08-24)
  const pump = withLeadTime(
    typeOf("Pump", "Inline 200", { manufacturer: "Example Pumps", model_number: "IP-200" }),
    { weeks: 16, source: "Quote Q-04" },
  );
  // UPS: 10 wk (under 12 wk threshold: standard lead, not on timeline)
  const ups = withLeadTime(
    typeOf("UPS", "1000 kVA", { manufacturer: "Example Power", model_number: "UP-1000" }),
    { weeks: 10, source: "Quote Q-05" },
  );
  // Generator: 52 wk, in undated stage -> no_need_date
  const gen = withLeadTime(
    typeOf("Generator", "2 MW", { manufacturer: "Example Gen" }),
    { weeks: 52, source: "Quote Q-06" },
  );
  // Transformer: generic, no lead time -> no_lead_time
  const xfmr = typeOf("Transformer", "2500 kVA");

  const busValues = {
    ...runProductValues({
      size: '8"x5"',
      manufacturer: "Example Busway Co",
      model: "XB-4000",
      cutSheet: "cut-sheet:BUS-8X5",
      leadTime: { weeks: 44, source: "Quote Q-BUS-8", basis: "selected" },
    }),
    ...runProductValues({
      size: '10"x5"',
      selectionState: "allowance",
      leadTime: { weeks: 20, source: "Allowance Quote Q-BUS-10" },
    }),
  };
  const trayValues = runProductValues({
    manufacturer: "Example Tray Co",
    model: "XT-18",
  });

  const elements: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "st.early", kind: "construction_stage", stage: { name: "Early power", order: 1, plannedStart: "2027-01-04", plannedFinish: "2027-02-26" } }),
    el({ id: "st.mep", kind: "construction_stage", stage: { name: "MEP rough-in", order: 2, plannedStart: "2027-03-01", plannedFinish: "2027-06-30" } }),
    el({ id: "st.undated", kind: "construction_stage", stage: { name: "Future fit-out", order: 3 } }),
    el({ id: "t.board", kind: "part_type", definition: board }),
    el({ id: "t.crah", kind: "part_type", definition: crah }),
    el({ id: "t.chiller", kind: "part_type", definition: chiller }),
    el({ id: "t.pump", kind: "part_type", definition: pump }),
    el({ id: "t.ups", kind: "part_type", definition: ups }),
    el({ id: "t.gen", kind: "part_type", definition: gen }),
    el({ id: "t.xfmr", kind: "part_type", definition: xfmr }),
    el({ id: "sb-1", kind: "part", typeId: "t.board", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SB-1", values: {}, constructionStageId: "st.early" }),
    el({ id: "sb-2", kind: "part", typeId: "t.board", levelId: "L1", position: { x: 2000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SB-2", values: {}, constructionStageId: "st.mep" }),
    el({ id: "crah-1", kind: "part", typeId: "t.crah", levelId: "L1", position: { x: 4000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CRAH-1", values: {}, constructionStageId: "st.mep" }),
    el({ id: "crah-2", kind: "part", typeId: "t.crah", levelId: "L1", position: { x: 6000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CRAH-2", values: {} }),
    el({ id: "ch-1", kind: "part", typeId: "t.chiller", levelId: "L1", position: { x: 8000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CH-1", values: {}, constructionStageId: "st.mep" }),
    el({ id: "pmp-1", kind: "part", typeId: "t.pump", levelId: "L1", position: { x: 10000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {}, constructionStageId: "st.mep" }),
    el({ id: "ups-1", kind: "part", typeId: "t.ups", levelId: "L1", position: { x: 12000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "UPS-1", values: {}, constructionStageId: "st.early" }),
    el({ id: "gen-1", kind: "part", typeId: "t.gen", levelId: "L1", position: { x: 14000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "GEN-1", values: {}, constructionStageId: "st.undated" }),
    el({ id: "xf-1", kind: "part", typeId: "t.xfmr", levelId: "L1", position: { x: 16000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "XF-1", values: {}, constructionStageId: "st.early" }),
    el({
      id: "sub-26-01",
      kind: "submittal",
      submittal: {
        title: "4000A Switchboard",
        revision: "A",
        offeredFor: { typeIds: ["t.board"] },
        items: [],
        review: { state: "approved_as_noted" },
      },
    }),
    el({ id: "sys-bus", kind: "mep_system", name: "Busway A", systemKind: "electrical.busway_path", domain: "profile", values: busValues }),
    el({ id: "sys-tray", kind: "mep_system", name: "Data tray", systemKind: "electrical.data_tray", domain: "profile", values: trayValues }),
    el({ id: "bus-1", kind: "run_segment", domain: "profile", systemId: "sys-bus", levelId: "L1", start: { x: 0, y: 0, z: 3000 }, end: { x: 12_000, y: 0, z: 3000 }, size: { shape: "rect", width: 203.2, height: 127 }, links: {}, branches: [], flow: 0, constructionStageId: "st.early" }),
    el({ id: "bus-2", kind: "run_segment", domain: "profile", systemId: "sys-bus", levelId: "L1", start: { x: 0, y: 2000, z: 3000 }, end: { x: 6_000, y: 2000, z: 3000 }, size: { shape: "rect", width: 254, height: 127 }, links: {}, branches: [], flow: 0, constructionStageId: "st.mep" }),
    el({ id: "tray-1", kind: "run_segment", domain: "profile", systemId: "sys-tray", levelId: "L1", start: { x: 0, y: 4000, z: 2900 }, end: { x: 9_000, y: 4000, z: 2900 }, size: { shape: "rect", width: 457.2, height: 101.6 }, links: {}, branches: [], flow: 0, constructionStageId: "st.mep" }),
  ];
  return {
    modelId: "bom-xlsx-test",
    revision: asRevision(7),
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function makeInput(model: ModelState, options?: Readonly<Record<string, unknown>>, scope: ExportTargetInput["scope"] = { kind: "model" }): ExportTargetInput {
  return {
    model,
    project: { id: "proj-1", name: "Test Project" },
    timeStamp: "2026-08-24T00:00:00.000Z",
    scope,
    ...(options !== undefined ? { options } : {}),
  };
}

describe("bom-xlsx workbook export (#2285)", () => {
  it("exports all 3 sheets with exact headers, values, numeric types, and every urgency status", () => {
    const model = richModel();
    const opts = { longLeadOverWeeks: 12, includeRuns: true, statusDate: "2026-08-24", atRiskWindowDays: 14 };
    const artifact = exportTo("bom-xlsx", makeInput(model, opts));

    expect(artifact.row.target).toBe("bom-xlsx");
    expect(artifact.row.mediaType).toBe(BOM_WORKBOOK_MEDIA_TYPE);
    expect(artifact.row.fileName).toBe("bom-xlsx-test-r7-bom-timeline.xlsx");
    expect(artifact.row.digest).toBe(`sha384:${createHash("sha384").update(artifact.bytes).digest("hex")}`);
    expect(artifact.row.counts).toMatchObject({
      sheets: 3,
      product_lines: 7,
      run_lines: 3,
      total_bom_lines: 10,
      selected_lines: 7,
      allowance_lines: 2,
      generic_lines: 1,
      long_lead: 7,
      timeline_rows: 9, // 7 long-lead + 2 no_lead_time (Transformer + Data tray)
      late: 2, // Busway 8"x5" (-175d), Switchboard (-147d)
      order_now: 1, // Chiller (0d)
      at_risk: 1, // CRAH (+7d)
      ok: 2, // Busway 10"x5" (+49d), Pump (+77d)
      scheduled: 0,
      no_need_date: 1, // Generator
      no_lead_time: 2, // Data tray, Transformer
      problems: 0,
      protected_cells: 0,
    });

    const wb = readWorkbook(artifact.bytes);
    expect(wb.sheetNames).toEqual([...BOM_WORKBOOK_SHEET_NAMES]);

    // Sheet 1: Summary
    const summaryRows = wb.sheets.get("Summary")!;
    expect(summaryRows[0]!.map((c) => c.raw)).toEqual(["Field", "Value", "Notes"]);
    const summaryByField = new Map(summaryRows.slice(1).map((r) => [r[0]!.raw, r[1]!]));
    expect(summaryByField.get("Model ID")).toMatchObject({ kind: "inlineStr", raw: "bom-xlsx-test" });
    expect(summaryByField.get("Revision")).toMatchObject({ kind: "number", raw: "7" });
    expect(summaryByField.get("Long-Lead Threshold (Weeks)")).toMatchObject({ kind: "number", raw: "12" });
    expect(summaryByField.get("Status Date")).toMatchObject({ kind: "inlineStr", raw: "2026-08-24" });
    expect(summaryByField.get("Product Lines (Parts)")).toMatchObject({ kind: "number", raw: "7" });
    expect(summaryByField.get("Run-Length Lines")).toMatchObject({ kind: "number", raw: "3" });
    expect(summaryByField.get("Long-Lead Items")).toMatchObject({ kind: "number", raw: "7" });
    expect(summaryByField.get("Timeline — Late")).toMatchObject({ kind: "number", raw: "2" });
    expect(summaryByField.get("Timeline — Order Now")).toMatchObject({ kind: "number", raw: "1" });
    expect(summaryByField.get("Timeline — At Risk")).toMatchObject({ kind: "number", raw: "1" });
    expect(summaryByField.get("Timeline — On Track (OK)")).toMatchObject({ kind: "number", raw: "2" });
    expect(summaryByField.get("Timeline — No Need Date")).toMatchObject({ kind: "number", raw: "1" });
    expect(summaryByField.get("BOM — No Lead Time")).toMatchObject({ kind: "number", raw: "2" });
    expect(summaryByField.get("Completeness Status")).toMatchObject({ kind: "inlineStr", raw: "Incomplete" });

    // Sheet 2: Bill of Materials
    const bomRows = wb.sheets.get("Bill of Materials")!;
    expect(bomRows).toHaveLength(1 + 10);
    expect(bomRows[0]!.map((c) => c.raw)).toEqual([
      "Item Kind", "Item Key", "Family / System", "Type / Size", "Category / System Kind",
      "Selection State", "Product", "Manufacturer", "Model", "Selection Basis",
      "Quantity", "Unit", "Element / Segment Count", "Lead Time (Weeks)", "Lead Time (Days)",
      "Lead Time Source", "Lead Time Basis", "Long-Lead", "Cut Sheet", "Submittals",
    ]);
    const bomByKey = new Map(bomRows.slice(1).map((r) => [r[1]!.raw, r]));
    const sbRow = bomByKey.get("t.board")!;
    expect(sbRow[0]!.raw).toBe("part");
    expect(sbRow[5]!.raw).toBe("selected");
    expect(sbRow[6]!.raw).toBe("Example Electric SB-4000");
    expect(sbRow[10]).toMatchObject({ kind: "number", raw: "2" });
    expect(sbRow[11]!.raw).toBe("ea");
    expect(sbRow[12]).toMatchObject({ kind: "number", raw: "2" });
    expect(sbRow[13]).toMatchObject({ kind: "number", raw: "40" });
    expect(sbRow[14]).toMatchObject({ kind: "number", raw: "280" });
    expect(sbRow[17]!.raw).toBe("YES");
    expect(sbRow[18]!.raw).toBe("cut-sheet:SUB-26-01");
    expect(sbRow[19]!.raw).toBe("sub-26-01 (approved_as_noted)");

    // Allowance row: never fabricates manufacturer/model
    const crahRow = bomByKey.get("t.crah")!;
    expect(crahRow[5]!.raw).toBe("allowance");
    expect(crahRow[6]!.raw).toBe(ALLOWANCE_NOT_SELECTED);
    expect(crahRow[7]!.raw).toBe("");
    expect(crahRow[8]!.raw).toBe("");

    // Generic unselected row without lead time
    const xfmrRow = bomByKey.get("t.xfmr")!;
    expect(xfmrRow[5]!.raw).toBe("generic");
    expect(xfmrRow[6]!.raw).toBe(GENERIC_NOT_SELECTED);
    expect(xfmrRow[13]).toMatchObject({ kind: "inlineStr", raw: "" });
    expect(xfmrRow[17]!.raw).toBe("NO");

    // Per-size run row
    const bus8Row = bomByKey.get('sys-bus@8"x5"')!;
    expect(bus8Row[0]!.raw).toBe("run");
    expect(bus8Row[10]).toMatchObject({ kind: "number", raw: "12" });
    expect(bus8Row[11]!.raw).toBe("m");
    expect(bus8Row[13]).toMatchObject({ kind: "number", raw: "44" });
    expect(bus8Row[17]!.raw).toBe("YES");
    expect(bus8Row[18]!.raw).toBe("cut-sheet:BUS-8X5");

    // Sheet 3: Long-Lead Timeline
    const tlRows = wb.sheets.get("Long-Lead Timeline")!;
    expect(tlRows).toHaveLength(1 + 9);
    const tlSummary = tlRows.slice(1).map((r) => [
      r[1]!.raw, // Item Key
      r[11]!.raw, // Earliest Need Stage
      r[12]!.raw, // Planned Need Date
      r[13]!.raw, // Latest Order-By Date
      r[14]!.kind === "number" ? Number(r[14]!.raw) : null, // Float/Slack Days (true numeric!)
      r[15]!.raw, // Status
      Number(r[7]!.raw), // Affected Count
    ]);
    expect(tlSummary).toEqual([
      ['sys-bus@8"x5"', "Early power", "2027-01-04", "2026-03-02", -175, "late", 1],
      ["t.board", "Early power", "2027-01-04", "2026-03-30", -147, "late", 2],
      ["t.chiller", "MEP rough-in", "2027-03-01", "2026-08-24", 0, "order_now", 1],
      ["t.crah", "MEP rough-in", "2027-03-01", "2026-08-31", 7, "at_risk", 2],
      ['sys-bus@10"x5"', "MEP rough-in", "2027-03-01", "2026-10-12", 49, "ok", 1],
      ["t.pump", "MEP rough-in", "2027-03-01", "2026-11-09", 77, "ok", 1],
      ["t.gen", "", "", "", null, "no_need_date", 1],
      ["sys-tray", "MEP rough-in", "2027-03-01", "", null, "no_lead_time", 1],
      ["t.xfmr", "Early power", "2027-01-04", "", null, "no_lead_time", 1],
    ]);

    // exportReportOf agrees with exportTo
    const report = exportReportOf("bom-xlsx", makeInput(model, opts));
    expect(report.counts).toEqual(artifact.row.counts);
    expect(report.summary).toBe(artifact.row.summary);
    expect(report.warnings).toEqual(artifact.row.warnings);
    expect(report.notes).toEqual(artifact.row.notes);
  });

  it("produces byte-for-byte deterministic output across repeated runs", () => {
    const input = makeInput(richModel(), { longLeadOverWeeks: 12, includeRuns: true, statusDate: "2026-08-24" });
    expect(exportTargetDeterminismProblem("bom-xlsx", input)).toBeNull();
    const first = exportTo("bom-xlsx", input);
    const second = exportTo("bom-xlsx", input);
    expect(Buffer.from(first.bytes).equals(Buffer.from(second.bytes))).toBe(true);
    expect(first.row.digest).toBe(second.row.digest);
  });

  it("neutralizes spreadsheet formula-injection payloads on every text cell while keeping negative numeric cells numeric", () => {
    const hostile = withLeadTime(
      typeOf("=CMD|' /C calc'!A0", "+1+1", {
        manufacturer: "@SUM(A1:A2)",
        model_number: "-1",
        cut_sheet: " =HYPERLINK(\"http://evil\")",
      }),
      { weeks: 30, source: "\t=IMPORTXML(\"http://evil\",\"//a\")" },
    );
    const hostileCr = withLeadTime(
      typeOf("Switchgear", "Model\rLine", { manufacturer: "\r-2+3" }),
      { weeks: 20, source: "Quote Q-CR" },
    );
    const model: ModelState = {
      modelId: "formula-safety",
      revision: asRevision(2),
      connections: [],
      settings: DEFAULT_SETTINGS,
      elements: Object.fromEntries([
        el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
        el({ id: "st1", kind: "construction_stage", stage: { name: "Stage 1", order: 1, plannedStart: "2027-01-04" } }),
        el({ id: "t.hostile", kind: "part_type", definition: hostile }),
        el({ id: "t.cr", kind: "part_type", definition: hostileCr }),
        el({ id: "p1", kind: "part", typeId: "t.hostile", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {}, constructionStageId: "st1" }),
        el({ id: "p2", kind: "part", typeId: "t.cr", levelId: "L1", position: { x: 1000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-2", values: {}, constructionStageId: "st1" }),
      ].map((e) => [e.id, e])),
    };

    const artifact = exportTo("bom-xlsx", makeInput(model, { longLeadOverWeeks: 12, statusDate: "2026-10-01" }));
    expect(artifact.row.counts.protected_cells).toBeGreaterThan(0);
    expect(artifact.row.warnings.some((w) => /neutralized with a leading apostrophe/i.test(w))).toBe(true);

    const wb = readWorkbook(artifact.bytes);
    const bomRows = wb.sheets.get("Bill of Materials")!;
    const hostileRow = bomRows.slice(1).find((r) => r[1]!.raw === "t.hostile")!;
    expect(hostileRow[2]!.raw).toBe("'=CMD|' /C calc'!A0");
    expect(hostileRow[3]!.raw).toBe("'+1+1");
    expect(hostileRow[6]!.raw).toBe("'@SUM(A1:A2) -1");
    expect(hostileRow[7]!.raw).toBe("'@SUM(A1:A2)");
    expect(hostileRow[8]!.raw).toBe("'-1");
    // Source was trimmed by productValues, so leading \t was stripped, leaving "=IMPORTXML..." which is still neutralized.
    expect(hostileRow[15]!.raw).toBe("'=IMPORTXML(\"http://evil\",\"//a\")");
    expect(hostileRow[18]!.raw).toBe("'=HYPERLINK(\"http://evil\")");

    // Verify raw leading \t and \r and leading-space formula strings are directly neutralized by writeStaticWorkbook too.
    const direct = writeStaticWorkbook([{ name: "Check", columns: ["A", "B", "C", "D"], rows: [["\t=1+1", "\r=1+1", " =1+1", -42]] }]);
    expect(direct.protectedCells).toBe(3);
    const directWb = readWorkbook(direct.bytes);
    const checkRow = directWb.sheets.get("Check")![1]!;
    expect(checkRow[0]).toMatchObject({ kind: "inlineStr", raw: "'\t=1+1" });
    expect(checkRow[1]).toMatchObject({ kind: "inlineStr", raw: "'\r=1+1" });
    expect(checkRow[2]).toMatchObject({ kind: "inlineStr", raw: "' =1+1" });
    expect(checkRow[3]).toMatchObject({ kind: "number", raw: "-42" });

    // Negative float days on the timeline stay a real numeric cell.
    const tlRows = wb.sheets.get("Long-Lead Timeline")!;
    const tlHostile = tlRows.slice(1).find((r) => r[1]!.raw === "t.hostile")!;
    expect(tlHostile[14]!.kind).toBe("number");
    expect(Number(tlHostile[14]!.raw)).toBeLessThan(0);
  });

  it("handles empty models, missing stages, omitted threshold, and unsourced lead times honestly", () => {
    const empty: ModelState = { modelId: "empty-model", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const emptyOut = exportTo("bom-xlsx", makeInput(empty));
    const emptyWb = readWorkbook(emptyOut.bytes);
    expect(emptyWb.sheetNames).toEqual([...BOM_WORKBOOK_SHEET_NAMES]);
    expect(emptyWb.sheets.get("Bill of Materials")).toHaveLength(1); // header only
    expect(emptyWb.sheets.get("Long-Lead Timeline")).toHaveLength(1); // header only
    expect(emptyOut.row.counts).toMatchObject({ product_lines: 0, run_lines: 0, long_lead: 0, timeline_rows: 0 });
    expect(emptyOut.row.summary).toContain("(Empty)");

    // Unsourced lead time is refused as a lead time and reported as problem + no_lead_time (never guessed).
    const unsourced = typeOf("Pump", "Unquoted", { [LEAD_TIME_WEEKS_PARAM]: 25 });
    const partial: ModelState = {
      modelId: "unsourced",
      revision: asRevision(1),
      connections: [],
      settings: DEFAULT_SETTINGS,
      elements: Object.fromEntries([
        el({ id: "L1", kind: "level", name: "L1", elevationMm: 0 }),
        el({ id: "t.u", kind: "part_type", definition: unsourced }),
        el({ id: "p1", kind: "part", typeId: "t.u", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {} }),
      ].map((e) => [e.id, e])),
    };
    const partialOut = exportTo("bom-xlsx", makeInput(partial, { longLeadOverWeeks: 12 }));
    expect(partialOut.row.counts).toMatchObject({ product_lines: 1, long_lead: 0, no_lead_time: 1, problems: 1 });
    expect(partialOut.row.warnings.some((w) => /has no source/.test(w))).toBe(true);
    const partialWb = readWorkbook(partialOut.bytes);
    const tlRow = partialWb.sheets.get("Long-Lead Timeline")![1]!;
    expect(tlRow[15]!.raw).toBe("no_lead_time");
    expect(tlRow[13]!.raw).toBe("");
    expect(tlRow[17]!.raw).toMatch(/has no source/);

    // Omitting statusDate evaluates scheduled status, never late (wall clock is never read).
    const noStatus = buildBomWorkbook(richModel(), { longLeadOverWeeks: 12 });
    expect(noStatus.summary.statusCounts.late).toBe(0);
    expect(noStatus.summary.statusCounts.scheduled).toBe(4);
    expect(noStatus.summary.statusCounts.no_need_date).toBe(1);
  });

  it("fails closed on unknown options, invalid values, and non-model scopes", () => {
    const model = richModel();
    expect(() => exportTo("bom-xlsx", makeInput(model, { unknownKey: true }))).toThrow(ExportTargetError);
    expect(() => exportTo("bom-xlsx", makeInput(model, { unknownKey: true }))).toThrow(/unknown bom-xlsx option "unknownKey"/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { longLeadOverWeeks: -1 }))).toThrow(/0 or more/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { statusDate: "March 1" }))).toThrow(/YYYY-MM-DD/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { atRiskWindowDays: 10 }))).toThrow(/requires statusDate/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { statusDate: "2026-08-24", atRiskWindowDays: 1.5 }))).toThrow(/integer/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { includeRuns: false, runSystemKinds: ["electrical.busway_path"] }))).toThrow(/conflicts/);
    expect(() => exportTo("bom-xlsx", makeInput(model, { families: "Switchboard" }))).toThrow(/list of family names/);
    expect(() => exportTo("bom-xlsx", makeInput(model, {}, { kind: "level", levelId: asElementId("L1") }))).toThrow(/not one level/);
    expect(() => exportTo("bom-xlsx", makeInput(model, {}, { kind: "view", viewId: asElementId("v1") }))).toThrow(/not one view/);
    expect(() => exportTo("bom-xlsx", makeInput(model, {}, { kind: "sheet", sheetId: asElementId("s1") }))).toThrow(/not one sheet/);
  });

  it("Procurement: an unquoted size does not inherit another size's lead-time warning", () => {
    const model = richModel();
    const system = model.elements["sys-bus"];
    if (system?.kind !== "mep_system") throw new Error("Missing two-size fixture");
    const values = {
      ...runProductValues({ size: '8"x5"', leadTime: { weeks: 44, source: "Original" } }),
      ...runProductValues({ size: '10"x5"', selectionState: "allowance" }),
    };
    // Represent legacy stored data with weeks but no source for the smaller product only.
    const sourceKey = Object.keys(values).find((key) => key.endsWith(".lead_time_source"));
    if (!sourceKey) throw new Error("Missing size-specific source");
    delete values[sourceKey];
    const input = makeInput({
      ...model, elements: { ...model.elements, "sys-bus": el({ ...system, values }) },
    }, { families: [], runSystemKinds: ["electrical.busway_path"], longLeadOverWeeks: 12 });
    const artifact = exportTo("bom-xlsx", input);
    expect(artifact.row.counts).toMatchObject({ product_lines: 0, run_lines: 2, problems: 1, no_lead_time: 2 });
    const rows = readWorkbook(artifact.bytes).sheets.get("Long-Lead Timeline")!.slice(1);
    const byKey = new Map(rows.map((r) => [r[1]!.raw, r]));
    const eight = byKey.get('sys-bus@8"x5"')!;
    const ten = byKey.get('sys-bus@10"x5"')!;
    expect(eight[5]).toMatchObject({ kind: "number", raw: "12" });
    expect(ten[5]).toMatchObject({ kind: "number", raw: "6" });
    expect(eight[17]!.raw).toContain("44 weeks has no source");
    expect(ten[17]!.raw).not.toContain("44 weeks");
    expect(ten[17]!.raw).toContain("No sourced lead time");
    expect(ten[13]!.raw).toBe("");
    expect(artifact.row.warnings).toHaveLength(1);
  });
});
