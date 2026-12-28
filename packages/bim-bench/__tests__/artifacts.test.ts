/** @jest-environment node */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { artifactExpectations, checkArtifacts, collectArtifacts } from "../src/artifacts";
import { requiredCoverage } from "../src/reps";
import { checkReport, checkRun } from "../src/check-run";
import { diffFingerprints, fingerprintModel } from "../src/fingerprint";
import { parseRequestSet, summaryRequest } from "../src/plan";

/** A minimal archive writer independent of the bench workbook reader. */
function packageBytes(parts: Readonly<Record<string, string>>): Buffer {
  const body: Buffer[] = [], catalog: Buffer[] = [];
  let offset = 0;
  for (const [location, xml] of Object.entries(parts)) {
    const name = Buffer.from(location), data = Buffer.from(xml), crc = crc32(data);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    offset += local.length + name.length + data.length;
    body.push(local, name, data); catalog.push(central, name);
  }
  const central = Buffer.concat(catalog), end = Buffer.alloc(22), count = Object.keys(parts).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, central, end]);
}

const workbook = {
  "[Content_Types].xml": '<Types><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  "xl/workbook.xml": '<workbook xmlns:r="urn:test"><sheets><sheet name="Quantities" sheetId="1" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Type="schemas/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1"><v>17</v></c></row></sheetData></worksheet>',
};
const DXF = [0, "SECTION", 2, "ENTITIES", 0, "LINE", 10, 0, 20, 0, 11, 1000, 21, 1000, 0, "ENDSEC", 0, "EOF", ""].join("\n");
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('synthetic.ifc','2026-12-01T00:00:00',('Sample'),('sample'),'','MutinyBench','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((12.,24.,50.));
ENDSEC;
END-ISO-10303-21;
`;

const expected = artifactExpectations([
  { from: "workspace", path: "framing.ifc", format: "ifc", proof: { schema: "IFC4", entities: { IFCCARTESIANPOINT: 1 } } },
  { from: "mutinybim-files", path: "release/sheets.pdf", format: "pdf", proof: { pages: 2 } },
  { from: "workspace", path: "overlay.dxf", format: "dxf", proof: { entities: { LINE: 1 } } },
  { from: "workspace", path: "quantity.xlsx", format: "xlsx", proof: { sheets: 1 } },
]);

test("pins separately reopened IFC, PDF, DXF and workbook artifacts to the run's completion", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "mutinybench-artifact-")), ws = path.join(temp, "workspace"), release = path.join(temp, "mutinybim-files", "release");
  try {
    mkdirSync(ws); mkdirSync(release, { recursive: true });
    const pdf = await PDFDocument.create(); pdf.addPage(); pdf.addPage();
    writeFileSync(path.join(release, "sheets.pdf"), await pdf.save());
    writeFileSync(path.join(ws, "framing.ifc"), IFC);
    writeFileSync(path.join(ws, "overlay.dxf"), DXF);
    writeFileSync(path.join(ws, "quantity.xlsx"), packageBytes(workbook));
    const evidence = await collectArtifacts(temp, expected);
    expect(evidence.map(({ problem }) => problem)).toEqual([null, null, null, null]);
    expect(evidence.map(({ sha256 }) => sha256)).toEqual(Array(4).fill(expect.stringMatching(/^sha256:[a-f0-9]{64}$/u)));
    expect(checkArtifacts(temp, expected, evidence).map(({ status }) => status)).toEqual(["pass", "pass", "pass", "pass"]);
    const wrong = artifactExpectations([{ ...expected[0], proof: { schema: "IFC4X3_ADD2" } }, { ...expected[1], proof: { pages: 3 } }]);
    expect(checkArtifacts(temp, wrong, evidence).map(({ status }) => status)).toEqual(["fail", "fail"]);
    writeFileSync(path.join(ws, "overlay.dxf"), DXF.replace("1000", "3000"));
    expect(checkArtifacts(temp, expected, evidence)[2]).toMatchObject({ status: "fail", reason: expect.stringContaining("captured at run completion") });
    expect(checkArtifacts(temp, expected).map(({ status }) => status)).toEqual(Array(4).fill("unchecked"));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("requires a single final DXF end marker and matched section boundaries", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "mutinybench-dxf-"));
  const ws = path.join(temp, "workspace");
  const requested = [expected[2]!];
  try {
    mkdirSync(ws);
    const status = async (text: string) => {
      writeFileSync(path.join(ws, "overlay.dxf"), text);
      const captured = await collectArtifacts(temp, requested);
      return checkArtifacts(temp, requested, captured)[0]?.status;
    };
    expect(await status(DXF)).toBe("pass");
    expect(await status("0\nEOF\n" + DXF)).toBe("fail");
    expect(await status(DXF.replace("0\nEOF", "0\nENDSEC\n0\nEOF"))).toBe("fail");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("misses no-op, bogus extension, and wrong workbook relationships without taking an artifact from outside the run", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "mutinybench-artifact-negative-")), ws = path.join(temp, "workspace");
  try {
    mkdirSync(ws);
    const missing = await collectArtifacts(temp, expected);
    expect(checkArtifacts(temp, expected, missing).every(({ status }) => status === "fail")).toBe(true);
    writeFileSync(path.join(ws, "quantity.xlsx"), packageBytes({ ...workbook, "xl/_rels/workbook.xml.rels": "<Relationships/>" }));
    writeFileSync(path.join(ws, "framing.ifc"), JSON.stringify({ claimed: "IFC complete" }));
    const broken = await collectArtifacts(temp, expected);
    expect(broken[0]?.facts).toBeNull();
    expect(broken[3]?.facts).toBeNull();
    if (process.platform !== "win32") {
      const outside = path.join(temp, "elsewhere.dxf"); writeFileSync(outside, DXF);
      symlinkSync(outside, path.join(ws, "overlay.dxf"));
      expect((await collectArtifacts(temp, [expected[2]!]))[0]).toMatchObject({ bytes: null, facts: null });
    }
    expect(() => parseRequestSet(JSON.stringify({ id: "sample", model: "empty", task: "test", request: "x", artifact_expectations: [
      { from: "workspace", path: "../private.ifc", format: "ifc" },
    ] }))).toThrow("invalid artifact expectations");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("requires both the selected artifact and the complete unchanged model when requested", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mutinybench-artifact-case-"));
  const workspace = path.join(dir, "workspace");
  const request = { id: "OUT-01", model: "empty", artifact_expectations: [expected[2]], require_unchanged_model: true };
  const before = fingerprintModel({ revision: 1, elements: {}, settings: { name: "original" } });
  const changed = fingerprintModel({ revision: 1, elements: {}, settings: { name: "edited" } });
  const savedAgain = fingerprintModel({ revision: 2, elements: {}, settings: { name: "original" } });
  try {
    mkdirSync(workspace);
    writeFileSync(path.join(workspace, "overlay.dxf"), DXF);
    const captured = await collectArtifacts(dir, artifactExpectations(request.artifact_expectations));
    const run = (after: typeof before | null, artifacts: typeof captured | undefined) => {
      writeFileSync(path.join(dir, "summary.json"), JSON.stringify({
        run_id: "artifact-case", request_id: request.id, rep: 1, request, attribution: "agent", reply: { text: "" }, artifacts,
        model: { before_fp: before.model_fp, after_fp: after?.model_fp ?? "", diff: after ? diffFingerprints(before, after) : null },
      }));
      return checkRun(dir, dir, { requests: [request], requestsLabel: null });
    };
    const gate = (result: ReturnType<typeof run>) => {
      if (!result) throw new Error("Missing test run");
      return checkReport([result], { name: "reference", builtin: true }, new Map([[request.id, request]])).gateProblems;
    };
    expect(gate(run(before, captured))).toEqual([]);
    expect(gate(run(before, undefined))).toEqual([expect.stringContaining("artifacts[0]")]);
    expect(gate(run(null, captured))).toEqual([expect.stringContaining("model.unchanged")]);
    expect(run(before, captured)?.verdict).toBe("pass");
    expect(run(changed, captured)?.verdict).toBe("fail");
    expect(run(savedAgain, captured)?.verdict).toBe("fail");
    expect(run(null, captured)?.verdict).toBe("unchecked");
    expect(run(before, undefined)?.verdict).toBe("unchecked");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a replacement request set rechecks an artifact without answering the original artifact check", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mutinybench-artifact-recheck-"));
  const release = path.join(dir, "mutinybim-files", "release");
  const sheets = { from: "mutinybim-files", path: "release/sheets.pdf", format: "pdf" } as const;
  const original = { id: "OUT-02", model: "empty", artifact_expectations: [{ ...sheets, proof: { pages: 2 } }], require_unchanged_model: true };
  const replacement = { ...original, artifact_expectations: [{ ...sheets, proof: { pages: 1 } }], require_unchanged_model: false };
  const before = fingerprintModel({ revision: 1, elements: {}, settings: { name: "original" } });
  const edited = fingerprintModel({ revision: 1, elements: {}, settings: { name: "edited" } });
  try {
    mkdirSync(release, { recursive: true });
    const pdf = await PDFDocument.create(); pdf.addPage();
    writeFileSync(path.join(release, "sheets.pdf"), await pdf.save());
    const captured = await collectArtifacts(dir, artifactExpectations(original.artifact_expectations));
    const saved = summaryRequest({ ...original, task: "artifact", discipline: "common", clarity: "clear", setup_script: null, request: "Export" });
    const run = (after: typeof before, requests: Record<string, unknown>[] | null, trace = true, legacy = false) => {
      writeFileSync(path.join(dir, "summary.json"), JSON.stringify({
        run_id: "artifact-recheck", request_id: original.id, rep: 1, request: legacy ? { id: original.id, model: original.model } : saved, attribution: "agent", reply: { text: "" }, artifacts: captured,
        model: { before_fp: before.model_fp, after_fp: after.model_fp, diff: diffFingerprints(before, after) },
      }));
      writeFileSync(path.join(dir, "trace.jsonl"), trace
        ? `${JSON.stringify({ type: "run_start", request: original, required_checks: ["artifacts[0]", "model.unchanged"] })}\n` : "");
      return checkRun(dir, dir, { requests, requestsLabel: "reworded set" });
    };
    const status = (result: ReturnType<typeof run>, id: string) => result?.items.find((item) => item.id === id)?.status;

    const rechecked = run(before, [replacement]);
    expect(status(rechecked, "artifacts[0]")).toBe("fail");
    expect(rechecked?.verdict).toBe("fail");
    expect(rechecked?.recheck).toMatchObject({ from: "reworded set", verdict: "pass" });
    expect(rechecked?.recheck?.items.map(({ id, status: s }) => [id, s])).toEqual([["recheck:artifacts[0]", "pass"]]);
    expect(rechecked?.items.some((item) => item.id.startsWith("recheck:"))).toBe(false);

    const fromSummary = run(before, [replacement], false);
    expect(status(fromSummary, "artifacts[0]")).toBe("fail");
    expect(fromSummary?.required).toEqual({ ids: ["model.unchanged", "artifacts[0]"], missing: [], unchecked: [] });
    expect(status(run(edited, [replacement], false), "model.unchanged")).toBe("fail");
    expect(fromSummary?.recheck?.verdict).toBe("pass");

    // A legacy summary retains the captured bytes but lacks the original proof.
    const legacy = run(before, [replacement], false, true);
    if (!legacy) throw new Error("Missing test run");
    expect(legacy.recheck?.verdict).toBe("pass");
    expect(legacy.verdict).toBe("unchecked");
    expect(legacy.required?.unchecked).toEqual(["artifacts[0]"]);
    expect(checkReport([legacy], { name: "reference", builtin: true }, new Map()).gateProblems).toEqual([expect.stringContaining("artifacts[0]")]);

    // A run can lack both native checks and original artifact proof. Neither gate can mask the other.
    const required = requiredCoverage(["artifacts[0]", "v34.fixture_waste_only"], legacy.items);
    const mixed = checkReport([{ ...legacy, required }], { name: "reference", builtin: true }, new Map());
    expect(mixed.gateProblems).toEqual(expect.arrayContaining([
      expect.stringContaining("missing native evidence for v34.fixture_waste_only"),
      expect.stringContaining("artifacts[0]"),
    ]));

    const sameRubric = run(before, [original]);
    expect(status(sameRubric, "artifacts[0]")).toBe("fail");
    expect(sameRubric?.recheck?.items.map(({ status: s }) => s)).toEqual(sameRubric?.items
      .filter((item) => item.id === "artifacts[0]" || item.id === "model.unchanged").map(({ status: s }) => s));

    const changed = run(edited, [replacement]);
    expect(status(changed, "model.unchanged")).toBe("fail");
    expect(changed?.required).toMatchObject({ missing: [], unchecked: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
