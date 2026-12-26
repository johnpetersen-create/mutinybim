/**
 * @jest-environment node
 *
 * When the solid geometry engine can't load, the `clashes` option and `mutiny
 * check` still answer, and each finding on a modeled part says it is
 * approximate. (The script process: script-part-geometry.test.ts.)
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { ONE_ANSWER, READ_CLASHES, WITHOUT_ENGINE, hardClashes, hollowUnitModel } from "../../bim-script-runner/__tests__/fixtures/hollow-unit";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

jest.mock("@permitzip/bim-editor/contracts/bim/part-geometry", () => ({
  hasModeledParts: () => true,
  initPartGeometry: () => Promise.reject(new Error("no WebAssembly here")),
}));

const ROOT = path.resolve(__dirname, "../../..");
beforeAll(() => installFirstPartyAddOns());

it("mutiny check says the engine didn't load and marks the findings approximate", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "clash-engine-missing-"));
  try {
    const file = path.join(dir, "unit.model.json");
    writeFileSync(file, modelFileText(hollowUnitModel("missing")));
    const out: string[] = [];
    const err: string[] = [];
    const read = async (name: string) => new Uint8Array(await readFile(name));
    await runMutiny(["check", file, "--json"], {
      repoRoot: ROOT, readFile: read, readFileIfExists: read, writeFile: () => Promise.reject(new Error("a check writes nothing")),
      stdout: (text) => out.push(text), stderr: (text) => err.push(text),
    });
    expect(hardClashes((JSON.parse(out.join("\n")) as { readonly coordination: unknown }).coordination)).toEqual(WITHOUT_ENGINE);
    expect(err).toEqual(["The part geometry engine didn't load (no WebAssembly here), so findings on modeled parts are approximate."]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

it("the clashes option answers with findings marked approximate, beside the script's own", async () => {
  const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const models = startInMemoryModelServer();
  await models.seed(hollowUnitModel("missing"));
  const host = createLocalHost({ server: models, repoRoot: ROOT, partGeometry: () => Promise.resolve() });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE }).connect(serverTransport);
  const client = new Client({ name: "clash-engine-missing", version: "0.1.0" });
  await client.connect(clientTransport);
  try {
    const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: "missing", script: { source: READ_CLASHES, reads: { all: true } }, clashes: { scope: "all", only_rules: ["clash-hard"], detail: "compact" } } });
    const body = JSON.parse((answer.content as { readonly text?: string }[])[0]?.text ?? "") as { readonly clashes: unknown; readonly report: readonly { readonly value: unknown }[] };
    expect(hardClashes(body.clashes)).toEqual(WITHOUT_ENGINE);
    expect(hardClashes(body.report[0]?.value)).toEqual(ONE_ANSWER);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("the part geometry engine didn't load"), expect.any(Error));
  } finally {
    await client.close();
    host.dispose();
    await models.close();
    logged.mockRestore();
  }
}, 120_000);
