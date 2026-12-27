/**
 * @jest-environment node
 *
 * `bim_edit_viewport` on a chart that is on several sheets (#2505): it changes
 * the placement that was asked for, or asks which one.
 */
import { tmpdir } from "node:os";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { asRevision, commandSchema, DEFAULT_SETTINGS, documentIndex, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import type { BimCaller } from "@permitzip/bim-mcp";
import { startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { AgentSession } from "@permitzip/bim-sync";
import { registerBimDrawingSetTools } from "../src/drawings/drawing-set";
import { localDrawingSetToolsHost } from "../src/drawings/local";

const MODEL = "repeated-chart";
const chart = { v: 1, space: "xy", sources: [{ id: "t", source: "table", params: { columns: [{ id: "a", label: "A" }, { id: "b", label: "B" }], rows: [["x", 1], ["y", 2]] } }], layers: [{ id: "l", source: "t", mark: "bar", fields: { x: "a", y: "b" } }] };

function seed(): ModelState {
  const commands = [
    ...[1, 2, 3].map((n) => ({ type: "create_sheet", sheetId: `s${n}`, number: `G-10${n}`, name: `Sheet ${n}` })),
    { type: "create_view", viewId: "chart", name: "Loads", viewType: "chart", props: { chart } },
    ...[1, 2].map((n) => ({ type: "place_viewport", viewportId: `vp-${n}`, sheetId: `s${n}`, viewId: "chart", center: { x: 200, y: 200 } })),
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, raw) => {
    const done = executeCommand(m, commandSchema.parse(raw));
    if (!done.ok) throw new Error(done.error.message);
    return { ...done.model, revision: asRevision(m.revision + 1) };
  }, { modelId: MODEL, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }>;

describe("bim_edit_viewport on a chart placed twice", () => {
  const models = startInMemoryModelServer();
  const session = (id: string) => AgentSession.open({ url: models.url, token: "local", modelId: MODEL, actor: { kind: "agent", id, name: "Agent" }, socketFactory: models.socketFactory });
  const handlers = new Map<string, Handler>();
  registerBimDrawingSetTools(
    { registerTool: (id: string, _config: unknown, handler: Handler) => handlers.set(id, handler) } as unknown as McpServer,
    async () => ({ userId: "u", runId: "run", agentName: "Agent", open: () => session("a") }) as unknown as BimCaller,
    localDrawingSetToolsHost(tmpdir()),
  );
  const remove = async (args: { viewport: string; sheet?: string }) => {
    const answer = await handlers.get("bim_edit_viewport")?.({ project_id: "00000000-0000-4000-8000-000000000001", model_id: MODEL, action: "remove", ...args }, { signal: new AbortController().signal });
    return { refused: answer?.isError === true, text: answer?.content[0]?.text ?? "" };
  };
  const placed = async () => {
    const s = await session("reader");
    try {
      return (documentIndex(s.model()).placementsByView.get("chart") ?? []).map((vp) => vp.id);
    } finally {
      s.close();
    }
  };

  beforeAll(() => models.seed(seed()));
  afterAll(() => models.close());

  it("asks which sheet when only the chart's name is given", async () => {
    const answer = await remove({ viewport: "Loads" });
    expect(answer.refused).toBe(true);
    expect(answer.text).toMatch(/"Loads" is on sheets G-101 and G-102\. Give the sheet too/);
    expect(await placed()).toEqual(["vp-1", "vp-2"]);
  });

  it("refuses a viewport id that isn't on the sheet given", async () => {
    const answer = await remove({ viewport: "vp-1", sheet: "G-102" });
    expect(answer.refused).toBe(true);
    expect(answer.text).toMatch(/"vp-1" is on sheet G-101, not G-102/);
    expect(await placed()).toEqual(["vp-1", "vp-2"]);
  });

  it("removes the one on the sheet named, then needs no sheet for the one left", async () => {
    expect(await remove({ viewport: "Loads", sheet: "G-102" })).toMatchObject({ refused: false });
    expect(await placed()).toEqual(["vp-1"]);
    expect(await remove({ viewport: "Loads" })).toMatchObject({ refused: false });
    expect(await placed()).toEqual([]);
  });
});
