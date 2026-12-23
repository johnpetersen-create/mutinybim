/**
 * Asks a tool server for a model's hard clashes in a fresh Node process, twice,
 * and prints what the `clashes` option and the script's own report said each
 * time. Run by clash-one-answer.test.ts: Jest shares one process between
 * calls, so only this shows what the first call after a start answers.
 *
 *   node --import tsx clash-answers.ts <read|place>
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { partGeometryReady } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { PLACE_UNIT, READ_CLASHES, hardClashes, hollowUnitModel } from "../../../bim-script-runner/__tests__/fixtures/hollow-unit";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

async function main(place: boolean): Promise<void> {
  installFirstPartyAddOns();
  const models = startInMemoryModelServer();
  await models.seed(hollowUnitModel("answers", !place));
  // A host that opens models without loading the engine, as one that keeps them in memory does.
  const host = createLocalHost({ server: models, repoRoot: ROOT, approve: "auto", partGeometry: () => Promise.resolve() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE }).connect(serverTransport);
  const client = new Client({ name: "clash-answers", version: "0.1.0" });
  await client.connect(clientTransport);
  const ask = async () => {
    const answer = await client.callTool({
      name: "bim_run_script",
      arguments: { model_id: "answers", script: { source: place ? PLACE_UNIT : READ_CLASHES, reads: { all: true } }, clashes: { scope: "all", only_rules: ["clash-hard"], detail: "compact" } },
    }, undefined, { timeout: 100_000 });
    const text = (answer.content as { readonly text?: string }[])[0]?.text ?? "";
    if (!text.startsWith("{")) throw new Error(text);
    const body = JSON.parse(text) as { readonly clashes?: unknown; readonly report?: readonly { readonly label: string; readonly value: unknown }[] };
    if (!body.report) throw new Error(text.slice(0, 1000));
    return { option: hardClashes(body.clashes), script: hardClashes(body.report.find((row) => row.label === "clashes")?.value) };
  };
  const readyAtStart = partGeometryReady();
  const first = await ask();
  const second = await ask();
  await client.close();
  host.dispose();
  await models.close();
  process.stdout.write(`${JSON.stringify({ readyAtStart, first, second })}\n`);
}

main(process.argv[2] === "place").then(() => process.exit(0), (err: unknown) => {
  console.error(err);
  process.exit(1);
});
