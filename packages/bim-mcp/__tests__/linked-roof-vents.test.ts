/** @jest-environment node */
// A script's vent check reads the linked models' roofs, and says when it couldn't.
// The whole path runs: the host's link reader, the script tool, the local runner and checks.clashReport.
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type LinkedSurfaceElement, type ModelState } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { hostedSurfaces } from "../src/linked-ifc";
import { createLocalHost, startInMemoryModelServer } from "../src/local";

const FT = 304.8;
/** A drain, and a vent off it that goes up to a roof outlet 10 ft above the floor. */
const source = (options: string) => `import { building, checks, defineScript, equipment, routes, units } from "@permitzip/bim-script";
const { ft } = units;
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
  const drain = routes.along(ctx, { id: "drain", level, domain: "pipe", size: routes.pipe(units.in(4), "pvc"), system: { id: ctx.id("san"), kind: "sanitary", name: "Sanitary" }, height: ft(-1), slope: { rise: units.in(0.25), per: ft(1) }, flow: "with_points", points: [at(0, 0), at(20, 0)] });
  const vtr = equipment.place(ctx, { id: "vtr", level, type: "builtin:plumbing-vtr@1", at: at(10, 0), height: ft(10), mark: "VTR-1" });
  routes.branch(ctx, { id: "vent", trunk: drain.segment(1), face: "top", level, domain: "pipe", size: routes.pipe(units.in(3), "pvc"), system: { id: ctx.id("vent-sys"), kind: "vent", name: "Vent" }, height: ft(8), to: routes.atConnector(vtr.id, "v"), points: [at(10, 0)] });
  const report = checks.clashReport(ctx, { onlyRules: ["vent-roof-terminal", "vent-roof-review"], scope: "all"${options} });
  ctx.report("vents", { findings: (report.findings ?? []).map((f) => [f.rule, f.message]) });
} });`;

const link = (id: string, label = "Architect"): IfcReference => ({ id, label, currentVersionId: `${id}-v1`, disciplines: ["architecture"], contributor: null,
  adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  versions: [{ id: `${id}-v1`, number: 1, bytes: 1, fragBytes: 2, fileId: "f", originalFileName: "a.ifc", createdAt: "now", suppliedBy: { name: "T", organization: null } }] });
/** A flat linked roof over the vent, its top at `topFt`. */
const roof = (topFt: number): LinkedSurfaceElement => {
  const z = topFt * FT, x = 20 * FT, y = 5 * FT;
  return { globalId: "roof", name: "Main roof", ifcClass: "IFCROOF", kind: "roof", box: [0, -y, z, x, y, z], trianglesMm: [0, -y, z, x, -y, z, x, y, z, 0, -y, z, x, y, z, 0, y, z] };
};

let refs: readonly IfcReference[] = [];
let read: (version: string) => { elements: LinkedSurfaceElement[]; skipped: number };
let client: Client;
let close: () => Promise<void>;

beforeAll(async () => {
  installFirstPartyAddOns();
  const store = startInMemoryModelServer();
  const model: ModelState = { modelId: "vents", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  await store.seed(model);
  const linkedSurfaces: BimToolHost["linkedSurfaces"] = (_extra, _project, modelId) => hostedSurfaces(async () => refs, async (version) => read(version))(modelId ?? "", async () => true);
  const host = createLocalHost({ server: store, repoRoot: resolve(__dirname, "../../.."), linkedSurfaces });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  client = new Client({ name: "linked-roof-vents", version: "1" });
  const [there, here] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  close = async () => { await client.close(); await server.close(); host.dispose(); await store.close(); };
}, 60_000);
afterAll(() => close());

async function vents(options = ""): Promise<unknown> {
  const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: "vents", script: { source: source(options), reads: { all: true } } } });
  const text = (answer.content as { text: string }[])[0]?.text ?? "";
  const result = JSON.parse(text) as { report?: { value: { findings: unknown } }[] };
  if (!result.report?.[0]) throw new Error(text);
  return result.report[0].value.findings;
}
/** The architect's link holds `element`; every other link fails to read. */
const besideUnread = (element: LinkedSurfaceElement) => (version: string) => {
  if (version !== "a-v1") throw new Error("no file");
  return { elements: [element], skipped: 0 };
};
const review = (words: RegExp) => [["vent-roof-review", expect.stringMatching(words)]];

it.each<[string, () => void, string, unknown]>([
  ["no link: nothing about links", () => { refs = []; }, "", review(/^No roof is modeled over the vent outlet VTR-1, so whether it clears the roof is not checked$/)],
  ["a linked roof the vent clears: no finding", () => { refs = [link("a")]; read = () => ({ elements: [roof(9)], skipped: 0 }); }, "", []],
  ["a linked roof above the vent: an error", () => { refs = [link("a")]; read = () => ({ elements: [roof(14)], skipped: 0 }); }, "",
    [["vent-roof-terminal", expect.stringMatching(/below the top of the linked roof over it \(Main roof\)/)]]],
  ["a link that is still loading", () => { refs = [link("a")]; read = () => { throw new Error("still loading"); }; }, "", review(/linked model "Architect" was not fully read$/)],
  ["a link with objects the reader left out", () => { refs = [link("a")]; read = () => ({ elements: [{ ...roof(9), kind: "wall" }], skipped: 3 }); }, "", review(/linked model "Architect" was not fully read$/)],
  ["a linked roof above the vent, beside a link that can't be read: still an error", () => { refs = [link("b", "Structure"), link("a")]; read = besideUnread(roof(14)); }, "",
    [["vent-roof-terminal", expect.stringMatching(/below the top of the linked roof over it \(Main roof\)/)]]],
  ["no roof in the link that was read: the message names the one that wasn't", () => { refs = [link("a"), link("b", "Structure")]; read = besideUnread({ ...roof(9), kind: "wall" }); }, "",
    review(/this model has none there, and linked model "Structure" was not fully read$/)],
  ["links the script leaves out", () => { refs = [link("a")]; read = () => ({ elements: [roof(14)], skipped: 0 }); }, ", includeLinked: false", review(/linked models are left out of this check$/)],
])("%s", async (_name, arrange, options, expected) => {
  arrange();
  expect(await vents(options)).toEqual(expected);
}, 60_000);
