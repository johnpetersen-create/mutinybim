// Opt-in local Showcase only. No model supplied by a caller receives demo geometry.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { IfcAPI } from "web-ifc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LINKED_ROOMS_SHOWCASE_PLACEMENT, LINKED_ROOMS_SHOWCASE_SOURCE } from "@permitzip/bim-first-party/seed";
import { DEFAULT_CUT_HEIGHT_MM, linkedPlanDisplay } from "@permitzip/bim-kernel";
import { parseArgs, remoteModelServer, startCli } from "@permitzip/bim-mcp/local";
import { cutIfcPlan, IDENTITY4 } from "@permitzip/bim-sheets/ifc-plan";
import { fragmentReader } from "../../apps/mutinybim-web/src/ifc-surfaces.ts";

const port = process.env.BIM_DEV_PORT ?? "3095";
if (!/^\d{1,5}$/.test(port)) throw new Error("Expected a local demo port.");
const address = `ws://127.0.0.1:${port}/sync`;
const options = parseArgs(["--http", "--host", "127.0.0.1", "--port", process.env.BIM_MCP_PORT ?? "3397", "--model", "showcase-demo"]);
if ("error" in options) throw new Error(options.error);
installFirstPartyAddOns();
const bytes = readFileSync(new URL("./studio.ifc", import.meta.url));
const api = new IfcAPI();
await api.Init();
const id = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
function studioCut() {
  try {
    return cutIfcPlan(api, id, {
      id: "showcase-architecture", file: "studio.ifc", bytes, discipline: "architecture",
      ifcToHostMetres: IDENTITY4, storeyName: "Level 1", cutAboveLevelMm: DEFAULT_CUT_HEIGHT_MM,
      display: linkedPlanDisplay(),
    }).wallSource;
  } finally {
    api.CloseModel(id);
  }
}
const wallCut = studioCut();
if (!wallCut.elements.length) throw new Error("The studio IFC cut contains no wall.");
// The plan cut contains only walls. Add one clearly labelled synthetic ceiling
// to the opt-in local demo so P-108 can exercise printed overhead context.
const source = { ...wallCut, elements: [...wallCut.elements, {
  globalId: "showcase-ceiling", name: "Synthetic ceiling for P-108", ifcClass: "IFCCOVERING",
  kind: "covering", box: [-1500, 750, 2400, 2300, 3800, 2450],
}] };
// Sheet G-913's linked file, rooms.ifc, read the way the hosted app reads a link: converted to fragments, then
// indexed by the hosted reader at the Showcase placement. Read once; the file does not change while this runs.
async function roomsSource() {
  const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
  const folder = await mkdtemp(join(tmpdir(), "showcase-rooms-"));
  try {
    const fragment = join(folder, "rooms.frag");
    await promisify(execFile)(process.execPath, ["--import", "tsx", path("../../packages/bim-devserver/src/linked-convert.ts"), path("./rooms.ifc"), fragment]);
    const fragmentBytes = await readFile(fragment);
    const read = fragmentReader({ open: async (key, sizeBytes) => ({
      info: { key, sizeBytes, modifiedAt: new Date(0).toISOString() }, body: new Response(fragmentBytes).body,
    }) });
    const index = await read("rooms", fragmentBytes.length, LINKED_ROOMS_SHOWCASE_PLACEMENT);
    if (index.skipped || !index.elements.length) throw new Error("The rooms IFC could not be read whole.");
    const { linkId, modelId, label, discipline, storeys } = LINKED_ROOMS_SHOWCASE_SOURCE;
    return { linkId, modelId, label, discipline, storeys, elements: index.elements };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
const rooms = await roomsSource();
const started = await startCli(options, fileURLToPath(new URL("../../", import.meta.url)), undefined, {
  server: remoteModelServer(address, options.models),
  where: "local Showcase with the studio and rooms IFC files",
  linkedSurfaces: async () => ({ sources: [source, rooms], note: null }),
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => started.close().then(() => process.exit(0)));
