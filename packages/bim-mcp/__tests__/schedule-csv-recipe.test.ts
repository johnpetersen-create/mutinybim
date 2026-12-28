/**
 * @jest-environment node
 *
 * #2320: the schedule-csv-handoff example runs as one script through
 * bim_run_script → bim_apply_output on a new model. Of three CSV lines, the
 * two chosen ones write (1.8 m and 126 in, stored in the field's unit) and the
 * third is reported as not chosen and left as it was. A fresh client reads the
 * saved schedule back. Real local script runner, in-memory model server.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { kitExample } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

describe("#2320: schedule cells from a pasted CSV", () => {
  let models: LocalModelServer;
  const clients: Client[] = [];

  const connect = async (name: string) => {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name, version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    clients.push(client);
    return async (tool: string, args: Body) => bodyOf(await client.callTool({ name: tool, arguments: args }));
  };

  beforeAll(() => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
  });
  afterAll(async () => {
    for (const c of clients) await c.close();
    await models.close();
  });

  it("previews every line's status, writes only the chosen lines, and a fresh client reads them back", async () => {
    const source = kitExample("schedule-csv-handoff")?.source;
    if (!source) throw new Error("No schedule-csv-handoff example.");
    const model_id = "schedule-csv-handoff";
    const empty: ModelState = { modelId: model_id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    await models.seed(empty);
    const call = await connect("schedule-csv");
    const checked = await call("bim_check_output", { model_id, script: { source } });
    expect(JSON.stringify(checked)).not.toMatch(/"ok":false/);
    const preview = await call("bim_run_script", { model_id, script: { source } });
    expect(preview.status).toBe("previewed");
    expect(preview.label).toBe("2 CSV lines filled from the supplier's list");
    const report = JSON.stringify(preview.report);
    for (const text of ["2 CSV-2: applied", "3 CSV-4: applied", "4 CSV-1: not_selected"]) expect(report).toContain(text);
    expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });

    const fresh = await connect("schedule-csv-readback");
    const read = await fresh("bim_run_script", {
      model_id,
      script: { source: `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  ctx.report("rows", documents.scheduleRows(ctx, "sched-csv-fill-markers").rows.map((r) => r.display));
} });` },
    });
    const rows = (read.report as { value: Record<string, string>[] }[])[0]?.value ?? [];
    const byMark = new Map(rows.map((r) => [r.mark, r]));
    expect(byMark.get("CSV-1")?.run_length ?? "").toBe("");
    expect(byMark.get("CSV-1")?.supplier_note ?? "").toBe("");
    expect(byMark.get("CSV-2")?.supplier_note).toBe("Measured on second visit");
    expect(byMark.get("CSV-4")?.supplier_note).toBe("Duplicate resolved");
    expect(byMark.get("CSV-3")?.supplier_note ?? "").toBe("");
    const head = await models.head(model_id);
    const lengths = new Map(Object.values(head?.elements ?? {}).flatMap((e) => (e.kind === "part" ? [[e.mark, e.values.run_length] as const] : [])));
    expect(lengths.get("CSV-2")).toBeCloseTo(1800, 6);
    expect(lengths.get("CSV-4")).toBeCloseTo(3200.4, 6);
    expect(lengths.get("CSV-1")).toBeUndefined();
    expect(lengths.get("CSV-3")).toBeUndefined();
  }, 120_000);
});
