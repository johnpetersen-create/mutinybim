import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createBimToolServer, LOCAL_PROJECT_ID, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, localModelAccess, LOCAL_RUNS_WHERE, remoteModelServer } from "@permitzip/bim-mcp/local";

export function nativeModel(origin: string, token: string, person: string, modelId: string) {
  const url = origin.replace(/^http/, "ws") + "/sync";
  const server = { ...remoteModelServer(url, [modelId]), token };
  return {
    snapshot() {
      const models = localModelAccess({ server, person, runId: randomUUID(), agentName: "Mutiny CLI", readOnly: true });
      return models.withModel({}, { project_id: LOCAL_PROJECT_ID, model_id: modelId }, async session => session.model());
    },
    async connect(client: Client, repoRoot: string, apply: boolean) {
      const host = createLocalHost({ server, repoRoot, person, readOnly: !apply });
      const tools = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
      const [caller, receiver] = InMemoryTransport.createLinkedPair();
      client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
        // Nobody can be asked here, so nobody declined.
        if (!apply || !process.stdin.isTTY || !process.stderr.isTTY) return { action: "cancel" };
        const terminal = createInterface({ input: process.stdin, output: process.stderr });
        try {
          const answer = await terminal.question(`${params.message}\nApply to ${modelId} on ${origin}? [y/N] `);
          return /^y(es)?$/i.test(answer) ? { action: "accept", content: { approve: true } } : { action: "decline" };
        } finally {
          terminal.close();
        }
      });
      try {
        await tools.connect(receiver);
        await client.connect(caller);
        return host.dispose;
      } catch (error) {
        host.dispose();
        throw error;
      }
    },
  };
}
