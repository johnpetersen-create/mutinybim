// Opt-in local Showcase only. No model supplied by a caller receives demo geometry.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { IfcAPI } from "web-ifc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_CUT_HEIGHT_MM, linkedPlanDisplay } from "@permitzip/bim-kernel";
import { parseArgs, remoteModelServer, startCli } from "@permitzip/bim-mcp/local";
import { cutIfcPlan, IDENTITY4 } from "@permitzip/bim-sheets/ifc-plan";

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
const started = await startCli(options, fileURLToPath(new URL("../../", import.meta.url)), undefined, {
  server: remoteModelServer(address, options.models),
  where: "local Showcase with the studio IFC",
  linkedSurfaces: async () => ({ sources: [source], note: null }),
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => started.close().then(() => process.exit(0)));
