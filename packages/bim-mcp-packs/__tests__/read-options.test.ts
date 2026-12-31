/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ELECTRICAL_TOOL_ARGS } from "@permitzip/bim-pack-electrical";
import { registerPackTools } from "../src/calc/pack-tools";

it("a closed read schema refuses a typo before the transport drops it or selects a different read", async () => {
  const server = new McpServer({ name: "tools", version: "1" });
  const client = new Client({ name: "client", version: "1" });
  const calls: string[] = [];
  registerPackTools(server, async (_extra, project) => {
    calls.push(project);
    throw new Error("No live project in this test");
  }, "electrical", { only: ["bim_read_panel"], shapes: ELECTRICAL_TOOL_ARGS });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const project = "11bd4098-05d6-49b8-b010-39a578882241";
  const call = (args: object) => client.callTool({ name: "bim_read_panel", arguments: { project_id: project, model_id: "test", ...args } });
  try {
    await server.connect(left);
    await client.connect(right);
    const refused = await call({ panle: "H1" });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("panle");
    expect(calls).toEqual([]);
    await call({ panel: "H1" });
    await call({});
    expect(calls).toEqual([project, project]);
  } finally {
    await client.close();
    await server.close();
  }
});
