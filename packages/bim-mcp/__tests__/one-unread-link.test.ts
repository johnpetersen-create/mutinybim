/** @jest-environment node */
// One linked model that can't be read used to hide them all, so every check that reads links went quiet.
// The whole path runs: the host's link reader, the script tool, the local runner, a script's own check and the host's.
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type LinkedSurfaceElement, type ModelState } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { LOCAL_SCHEMAS, createBimToolServer } from "../src";
import { hostedSurfaces } from "../src/linked-ifc";
import { LINKED_READS_BUSY, ReadersBusy } from "../src/linked-ifc/busy";
import { createLocalHost, startInMemoryModelServer } from "../src/local";

/** A duct through the architect's wall, checked by the script itself; `clashes` asks the host to check it too. */
const SOURCE = `import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";
const { ft } = units;
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  routes.along(ctx, { id: "pipe", level, domain: "pipe", size: routes.pipe(units.in(4), "copper"), system: { id: ctx.id("cw"), kind: "domestic_cold_water", name: "CW" }, height: ft(5), points: [{ x: ft(0), y: ft(0) }, { x: ft(20), y: ft(0) }] });
  const report = checks.clashReport(ctx, { onlyRules: ["clash-hard"], scope: "all" });
  ctx.report("own", { total: report.total, linked_models: report.linked_models, linked_unread: report.linked_unread, warning: report.warning,
    notes: building.surfacesAt(ctx, { at: { x: ft(1), y: ft(1) }, level }).notes });
} });`;

const link = (id: string, label: string): IfcReference => ({ id, label, currentVersionId: `${id}-v1`, disciplines: ["architecture"], contributor: null,
  adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  versions: [{ id: `${id}-v1`, number: 1, bytes: 1, fragBytes: 2, fileId: "f", originalFileName: "a.ifc", createdAt: "now", suppliedBy: { name: "T", organization: null } }] });
const wall: LinkedSurfaceElement = { globalId: "W1", name: "Lobby wall", kind: "wall", ifcClass: "IFCWALL", box: [3000, -2000, 0, 3200, 2000, 3500] };

let broken: string[] = [];
let busy = false;
const links = [link("arch", "Architect"), link("struct", "Structure")];
let client: Client;
let close: () => Promise<void>;

beforeAll(async () => {
  installFirstPartyAddOns();
  const store = startInMemoryModelServer();
  const model: ModelState = { modelId: "links", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  await store.seed(model);
  const load = hostedSurfaces(async () => links, async (version) => {
    if (busy) throw new ReadersBusy();
    if (broken.includes(version)) throw new Error("no file");
    return { elements: version === "arch-v1" ? [wall] : [], skipped: 0 };
  });
  const host = createLocalHost({ server: store, repoRoot: resolve(__dirname, "../../.."), linkedSurfaces: (_extra, _project, modelId) => load(modelId ?? "", async () => true) });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  client = new Client({ name: "one-unread-link", version: "1" });
  const [there, here] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  close = async () => { await client.close(); await server.close(); host.dispose(); await store.close(); };
}, 60_000);
afterAll(() => close());

interface Answer { linked_note?: string; clashes?: { total: number; linked_unread?: string[]; warning?: string }; report?: { value: { total: number; linked_models: number; linked_unread?: string[]; warning?: string; notes: string[] } }[] }
async function run(): Promise<Answer> {
  const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: "links", clashes: { types: ["hard"], scope: "all" }, script: { source: SOURCE, reads: { all: true } } } });
  const text = (answer.content as { text: string }[])[0]?.text ?? "";
  const got = JSON.parse(text) as Answer;
  if (!got.report?.[0]) throw new Error(text);
  return got;
}

it("still finds the clash with the link that was read, and names the one that wasn't", async () => {
  broken = ["struct-v1"];
  const got = await run();
  const own = got.report?.[0]?.value;
  expect(own).toMatchObject({ total: 1, linked_models: 1, linked_unread: ["Structure"] });
  expect(own?.warning).toContain('Linked models not read: "Structure". Nothing was checked against it.');
  expect(own?.notes).toContain('Linked models not read: "Structure". Nothing was checked against it.');
  expect(got.clashes).toMatchObject({ total: 1, linked_unread: ["Structure"] });
  expect(got.linked_note).toContain(`"Structure" couldn't be read`);
}, 60_000);

it("names nothing when every link was read", async () => {
  broken = [];
  const got = await run();
  expect(got.report?.[0]?.value).toMatchObject({ total: 1, linked_models: 2 });
  expect(got.report?.[0]?.value).not.toHaveProperty("linked_unread");
  expect(got.clashes).not.toHaveProperty("linked_unread");
  expect(got.linked_note).not.toContain("not read");
}, 60_000);

it("names them all when none was read", async () => {
  broken = ["arch-v1", "struct-v1"];
  const own = (await run()).report?.[0]?.value;
  expect(own).toMatchObject({ total: 0, linked_models: 0, linked_unread: ["Architect", "Structure"] });
  expect(own?.warning).toContain('"Architect", "Structure". Nothing was checked against them.');
}, 60_000);

it("says the server is busy, and blames no link", async () => {
  broken = [];
  busy = true;
  try {
    const got = await run();
    expect(got.linked_note).toBe(LINKED_READS_BUSY);
    expect(got.report?.[0]?.value).toMatchObject({ total: 0, linked_models: 0 });
    expect(JSON.stringify(got)).not.toMatch(/Architect|Structure/);
  } finally { busy = false; }
}, 60_000);
