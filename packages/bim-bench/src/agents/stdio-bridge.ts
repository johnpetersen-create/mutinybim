/**
 * Serves a run's tool server on stdio, for agent clients that start an MCP
 * server as a child process. It only carries messages between this process's
 * stdin/stdout and the run's HTTP endpoint, so the model stays in the runner
 * and every call is still recorded there.
 *
 *   node --import tsx packages/bim-bench/src/agents/stdio-bridge.ts http://127.0.0.1:<port>/mcp
 */
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

async function main(): Promise<void> {
  const url = process.argv[2];
  if (!url) throw new Error("usage: stdio-bridge.ts <the run's MCP URL>");
  const upstream = new StreamableHTTPClientTransport(new URL(url));
  const local = new StdioServerTransport();
  const fail = (where: string) => (err: unknown) => process.stderr.write(`[mutinybench stdio bridge] ${where}: ${err instanceof Error ? err.message : String(err)}\n`);
  local.onmessage = (message) => void upstream.send(message).catch(fail("sending to the tool server"));
  upstream.onmessage = (message) => void local.send(message).catch(fail("sending to the agent"));
  upstream.onerror = fail("tool server");
  local.onerror = fail("agent");
  const stop = () => {
    void upstream.close().finally(() => process.exit(0));
  };
  local.onclose = stop;
  process.stdin.on("end", stop);
  await upstream.start();
  await local.start();
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
