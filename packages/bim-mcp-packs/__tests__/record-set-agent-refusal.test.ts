/**
 * @jest-environment node
 *
 * #2294: an AI agent session can never sign an as-built record set. Even if
 * `issueDrawingSetFor` is called with `purpose: "record"`, a context without a
 * host human `recordSetHost.sign` refuses before any sheet edit or render.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asRevision, DEFAULT_SETTINGS, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { AgentSession } from "@permitzip/bim-sync";
import { issueDrawingSetFor } from "../src/drawings/set-printing";
import { localDrawingSetToolsHost, memoryDrawingSetFiles } from "../src/drawings/local";

describe("record-set signing refuses agent contexts (#2294)", () => {
  let dir: string;
  let models: ReturnType<typeof startInMemoryModelServer>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "record-set-agent-"));
    models = startInMemoryModelServer();
    const created = executeCommand(
      { modelId: "m-agent", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
      { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "PLAN" },
    );
    if (!created.ok) throw new Error(created.error.message);
    await models.seed(created.model as ModelState);
  });

  afterAll(async () => {
    await models.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses purpose='record' when recordSetHost.sign is absent (agent context)", async () => {
    const files = memoryDrawingSetFiles();
    const { backgrounds, sheetImages } = localDrawingSetToolsHost(dir);
    const result = await issueDrawingSetFor(
      {
        projectId: "proj-1",
        modelId: "m-agent",
        extra: {},
        byName: "Agent",
        who: { userId: "agent-1", runId: "run-1" },
        files,
        backgrounds,
        images: sheetImages({}, "proj-1"),
        renderer: "mutinybim-mcp",
        noteFontsDir: dir,
        title: { projectName: "Demo", projectNumber: "", firmName: "" },
      },
      async (work) => {
        const session = await AgentSession.open({
          url: models.url,
          token: "local",
          modelId: "m-agent",
          actor: { id: "agent-1", name: "Agent", kind: "agent" },
          socketFactory: models.socketFactory,
        });
        try {
          return await work(session);
        } finally {
          session.close();
        }
      },
      {
        name: "Attempted agent record set",
        expectedRevision: 0,
        sheets: ["A-101"],
        acceptChangesSincePrint: true,
        purpose: "record",
        recordSet: { source: { kind: "as_built" }, signingMode: "ml-dsa-87" },
      },
    );
    expect(result.status).toBe("refused");
    if (result.status === "refused") {
      expect(result.message).toMatch(/Only people sign a record set/);
    }
    expect(files.files.size).toBe(0);
  });
});
