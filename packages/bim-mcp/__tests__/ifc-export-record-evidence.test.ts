/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { danglingReferences, exportIfc, readStep } from "@permitzip/bim-ifc";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { exportRecordEvidenceIds, type ExportRecordEvidence } from "@permitzip/bim-kernel/formats";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

test("validates every requested slot before removing duplicates", () => {
  const sparse = new Array<string>(2);
  sparse[1] = "wall-a";
  expect(() => exportRecordEvidenceIds(sparse)).toThrow("exact record IDs");
  expect(() => exportRecordEvidenceIds(Array<string>(33).fill("wall-a"))).toThrow("exact record IDs");
  expect(exportRecordEvidenceIds(["b", "a", "b"])).toEqual(["b", "a"]);
});

const repoRoot = resolve(__dirname, "../../..");
const modelId = "synthetic-ifc-record-review";
const privateText = "Synthetic private rationale must stay inside the model";
const ids = ["wall-a", "review-view", "absent", "bad-ceiling", "grid-a", "private-decision"] as const;
const points = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3200 }, { x: 0, y: 3200 }];

function fixture(): ModelState {
  const m = twoLevels(modelId);
  m.ok({ type: "create_element", elementId: "slab-a", kind: "slab", levelId: "L1", placement: { kind: "area", outline: points }, size: { thicknessMm: 200 } });
  m.ok({ type: "create_element", elementId: "wall-a", kind: "wall", levelId: "L1", placement: { kind: "line", start: points[0]!, end: points[1]! } });
  m.ok({ type: "create_element", elementId: "grid-a", kind: "grid", levelId: "L1", label: "A", placement: { kind: "line", start: points[0]!, end: points[1]! } });
  m.ok({ type: "create_element", elementId: "grid-1", kind: "grid", levelId: "L1", label: "1", placement: { kind: "line", start: points[0]!, end: points[3]! } });
  m.ok({ type: "create_view", viewId: "review-view", name: "Synthetic drawing", viewType: "floor_plan", props: { level: "L1", scale: 48 } });
  m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "bad-ceiling", levelId: "L1", outline: points, heightMm: 2700 }] });
  m.ok({
    type: "record_determination", determinationId: "private-decision", subject: { kind: "model" },
    key: "synthetic-review", value: "Sample", reasoning: "Synthetic output control.", decidedBy: "Sample reviewer",
    confidence: "high", privateNote: privateText,
  });
  // An older store can hold an unusable record. Keep the rest of the model genuinely authored.
  const damaged = { ...m.head.elements["bad-ceiling"]!, heightMm: "unreadable older value" } as unknown as BimElement;
  return { ...m.head, elements: { ...m.head.elements, [damaged.id]: damaged } };
}

function checkPacket(evidence: ExportRecordEvidence | undefined, model: ModelState) {
  expect(evidence).toMatchObject({
    modelId, revision: model.revision,
    rows: [
      { id: "wall-a", state: "checked", globalId: expect.stringMatching(/^[\w$]{22}$/) },
      { id: "review-view", state: "not_checked", reason: expect.any(String) },
      { id: "absent", state: "not_found", reason: expect.any(String) },
      { id: "bad-ceiling", state: "not_read", reason: expect.any(String) },
      { id: "grid-a", state: "unsupported", reason: expect.any(String) },
      { id: "private-decision", state: "not_found", reason: expect.any(String) },
    ],
  });
  if (!evidence) throw new Error("Missing record evidence");
  const [written, , missing, , , privateRow] = evidence.rows;
  if (written?.state !== "checked" || !missing || !privateRow) throw new Error("Incomplete record evidence");
  expect(privateRow).toEqual({ ...missing, id: "private-decision" });
  expect(evidence.rows.slice(1).every((row) => !("globalId" in row))).toBe(true);
  expect(JSON.stringify(evidence)).not.toContain(privateText);
  return written.globalId;
}

function readBack(ifc: string, globalId: string) {
  const file = readStep(ifc);
  expect(danglingReferences(file)).toEqual([]);
  const elements = [...file.entities.values()];
  expect(elements.filter((row) => row.args[0]?.kind === "string" && row.args[0].value === globalId)).toEqual([expect.objectContaining({ type: "IFCWALL" })]);
  expect(elements.filter((row) => row.type === "IFCGRIDAXIS")).toHaveLength(2);
  expect(elements.some((row) => row.type === "IFCCOVERING")).toBe(false);
  expect(ifc).not.toContain(privateText);
}

const script = (run: string) => [
  'import { defineScript, documents } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {',
  run,
  '} });',
].join("\n");
const exportLine = (selection: readonly string[], format = "ifc") =>
  "documents.exportModel(ctx, " + JSON.stringify({ format, recordEvidenceIds: selection, fileName: "sample.ifc" }) + ");";

describe("saved IFC native record evidence", () => {
  let errors: jest.SpyInstance;
  // Share only the compiled runner. Each export keeps its own host, model and output directory.
  const runner = new LocalScriptRunner({ repoRoot, limits: RUNNER_CONTRACT });
  beforeAll(async () => {
    installFirstPartyAddOns();
    expect(await runner.availability()).toMatchObject({ ok: true });
  });
  afterAll(() => runner.dispose());
  beforeEach(() => { errors = jest.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => errors.mockRestore());

  test("measures actual writer outcomes without changing IFC bytes, and never confirms a private record", () => {
    const model = fixture();
    const opts = { model, project: { id: "test", name: "Synthetic building" }, timeStamp: "2026-01-01T00:00:00" };
    const plain = exportIfc(opts);
    const reviewed = exportIfc({ ...opts, recordEvidenceIds: [...ids, "wall-a"] });
    expect(plain.report.recordEvidence).toBeUndefined();
    expect(reviewed.text).toBe(plain.text);
    expect(reviewed.bytes).toEqual(plain.bytes);
    readBack(reviewed.text, checkPacket(reviewed.report.recordEvidence, model));
    expect(reviewed.report.recordEvidence?.rows.map((r) => r.id)).toEqual(ids);
  });

  async function connect() {
    const model = fixture();
    const models = startInMemoryModelServer();
    await models.seed(model);
    const outDir = await mkdtemp(join(tmpdir(), "ifc-record-review-"));
    const host = createLocalHost({ runner, server: models, repoRoot, approve: "auto", exportsDir: outDir });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
    const client = new Client({ name: "ifc-record-review-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (source: string) => {
      const result = await client.callTool({ name: "bim_run_script", arguments: { model_id: modelId, script: { source } } });
      const contents = result.content as { text: string }[];
      return JSON.parse(contents[0]!.text);
    };
    return {
      model, outDir, models, call,
      async clean() { await client.close(); await server.close(); host.dispose(); await models.close(); await rm(outDir, { recursive: true, force: true }); },
    };
  }

  test("carries all five states through the real MCP reply for the exact saved head", async () => {
    const c = await connect();
    try {
      const before = await c.models.head(modelId);
      const result = await c.call(script(exportLine(ids)));
      expect(result).toMatchObject({ status: "reported", nothing_changed: true });
      expect(result.apply_with).toBeUndefined();
      expect(result.export_note).toBeUndefined();
      expect(result.exported_files).toHaveLength(1);
      const file = result.exported_files[0];
      expect(file.revision).toBe(c.model.revision);
      const bytes = await readFile(file.file_path);
      expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      const globalId = checkPacket(file.metadata.record_evidence, c.model);
      readBack(bytes.toString("utf8"), globalId);
      expect(await c.models.head(modelId)).toEqual(before);
    } finally { await c.clean(); }
  });

  test("reports only the emitted IDs of an IFC selection and keeps private records invisible", async () => {
    const c = await connect();
    try {
      const result = await c.call(script('documents.exportModel(ctx, { format: "ifc", scope: { elements: ["slab-a"] }, recordEvidenceIds: ["slab-a", "wall-a", "private-decision", "absent"] });'));
      expect(result).toMatchObject({ status: "reported", nothing_changed: true });
      const file = result.exported_files[0];
      const rows = file.metadata.record_evidence.rows;
      expect(rows).toMatchObject([
        { id: "slab-a", state: "checked", globalId: expect.any(String) },
        { id: "wall-a", state: "not_checked", reason: expect.stringContaining("outside") },
        { id: "private-decision", state: "not_found" },
        { id: "absent", state: "not_found" },
      ]);
      expect(rows[2]).toEqual({ ...rows[3], id: "private-decision" });
      const step = readStep(await readFile(file.file_path, "utf8"));
      const entities = [...step.entities.values()];
      expect(entities.some((e) => e.type === "IFCWALL")).toBe(false);
      expect(entities.filter((e) => e.type === "IFCSLAB").map((e) => e.args[0])).toEqual([{ kind: "string", value: rows[0].globalId }]);
    } finally { await c.clean(); }
  });

  test("an editing preview writes no IFC file before approval", async () => {
    const c = await connect();
    try {
      const before = await c.models.head(modelId);
      const result = await c.call(script([
        'ctx.edit({ type: "create_level", levelId: "proposal-only-level", name: "Proposal level", elevationMm: 12000 });',
        exportLine(ids),
      ].join("\n")));
      expect(result).toMatchObject({ status: "previewed" });
      expect(result.exported_files).toBeUndefined();
      expect(await readdir(c.outDir)).toEqual([]);
      expect(await c.models.head(modelId)).toEqual(before);
    } finally { await c.clean(); }
  });

  test.each([
    [exportLine(["wall-a"], "glb"), "only to a full IFC export"],
    [exportLine([" wall-a"]), "exact record IDs"],
    [exportLine(Array.from({ length: 33 }, (_, n) => "wall-" + n)), "exact record IDs"],
  ])("rejects out-of-scope evidence before any file is written", async (line, reason) => {
    const c = await connect();
    try {
      const result = await c.call(script(line));
      expect(result.message).toContain(reason);
      expect(result.exported_files).toBeUndefined();
      expect(await readdir(c.outDir)).toEqual([]);
    } finally { await c.clean(); }
  });
});
