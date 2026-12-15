// Manual read-only example. Start the two local servers in references/mutiny-bim.md.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const cases = [
  ["grouped lengths", "grouped-lengths"],
  ["metric window width", "building.window"],
  ["parse length", "units.parse"],
  ["feet and inches", "units.parse"],
  ["grouped numbers", "grouped-lengths"],
  ["schedule rows", "documents.scheduleRows"],
  ["window schedule", "documents.scheduleRows"],
  ["create a window", "building.window"],
  ["length units", "units.ft"],
  ["convert units", "units.in_"],
];
const cutoff = 3;
const client = new Client({ name: "discovery-replay", version: "1.0" });
const endpoint = new URL("http://127.0.0.1:3397/mcp");
async function reference(args) {
  const reply = await client.callTool({ name: "bim_script_reference", arguments: args });
  if (reply.isError) throw new Error("Reference call failed");
  return reply.structuredContent ?? JSON.parse(reply.content[0].text);
}

try {
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { redirect: "error" } }));
  await reference({});
  let misses = 0;
  for (const [search, expected] of cases) {
    const { hits } = await reference({ search });
    if (!Array.isArray(hits)) throw new Error("Missing search results");
    const rank = hits.findIndex(hit => hit.name === expected) + 1;
    const hit = rank > 0 && rank <= cutoff;
    if (!hit) misses++;
    console.log(JSON.stringify({ search, expected, rank: rank || null, first: hits[0]?.name, hit }));
  }
  console.log(`${misses} misses in ${cases.length} queries at top ${cutoff}`);
  if (misses) process.exitCode = 1;
} catch (error) {
  console.error("Incomplete replay. Check local MCP and its response.", error.message);
  process.exitCode = 2;
} finally {
  await client.close();
}
