/** @jest-environment node */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";

it("explains the same inline source limit in search, preflight and preview", async () => {
  installFirstPartyAddOns();
  const models = startInMemoryModelServer();
  const client = new Client({ name: "inline-source", version: "1" });
  const run = jest.fn(async (): Promise<never> => { throw new Error("Oversized input reached the runner."); });
  try {
    await models.seed(starterModel("demo"));
    const runner = { id: "idle", limits: { memoryMb: 1024, wallMs: 30_000, outputBytes: 1024 }, run };
    const host = createLocalHost({ server: models, repoRoot: process.cwd(), runner });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return result.isError ? { error: text } : JSON.parse(text);
    };

    // A supplementary character counts as two UTF-16 code units.
    const source = ('import { defineScript } from "@permitzip/bim-script";\n' +
      'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {} });\n// 🏠').padEnd(200_000, " ");
    const checked = await call("bim_check_output", { script: { source } }) as { script_id?: string };
    expect(checked).toMatchObject({ status: "ok", script_id: expect.any(String) });
    for (const name of ["bim_check_output", "bim_run_script"]) {
      const oversized = source + " ";
      // A stale reference next to edited source must never select an older script.
      for (const script of [
        { source: oversized },
        { source: oversized, id: checked.script_id },
        { source: oversized, key: "demo.saved", version: "1.0.0" },
        { source: "a".repeat(200_001) },
      ]) {
        const refused = await call(name, { model_id: "demo", script });
        expect(refused).toEqual({ error: expect.stringMatching(/script\.source.*200,000.*source\.length.*bim_check_output/) });
      }
      for (const reference of [{ id: checked.script_id }, { key: "demo.saved", version: "1.0.0" }]) {
        for (const inline of [{ source: "" }, { source: null }, { source: 42 }, { source: "edit", reads: "levels" }]) {
          const refused = await call(name, { model_id: "demo", script: { ...reference, ...inline } });
          expect(refused).toEqual({ error: expect.stringMatching(/source|reads/) });
        }
      }
    }
    expect(run).not.toHaveBeenCalled();
    for (const search of ["script too large", "script.source maxLength", "script size limit", "script too long"]) {
      const { hits } = await call("bim_script_reference", { search });
      expect(hits[0]).toMatchObject({ name: "Sending scripts", summary: expect.stringMatching(/script\.source.*200,000/) });
    }
    const topic = await call("bim_script_reference", { topic: "Sending scripts" });
    expect(topic.forms).toContainEqual(expect.stringMatching(/200,000.*repeated/i));
  } finally {
    await client.close();
    await models.close();
  }
});
