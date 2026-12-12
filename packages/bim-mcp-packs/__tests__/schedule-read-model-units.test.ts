/**
 * @jest-environment node
 *
 * bim_schedule_read prints a schedule that names no display profile in the
 * model's units (#659): millimetres on a metric model, feet and inches on an
 * imperial one, the same rule the sheet prints by. A profile the schedule
 * names still wins.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { commandSchema, executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { PROFILE_US_FEET_INCHES } from "@permitzip/bim-units";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { localToolPacks } from "@permitzip/bim-mcp-packs";

const REPO_ROOT = resolve(__dirname, "../../..");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

/** One 12'-6" (3 810 mm) supply duct, in the given display units. */
function ductModel(modelId: string, unitSystem: "imperial" | "metric"): ModelState {
  let m = starterModel(modelId);
  const levelId = Object.values(m.elements).find((e) => e.kind === "level")?.id ?? "lvl-1";
  if (!m.elements[levelId]) m = run(m, { type: "create_level", levelId, name: "Level 1", elevationMm: 0 });
  m = run(m, {
    type: "route_run", idPrefix: "trunk", levelId, domain: "duct", size: { shape: "rect", width: 14 * 25.4, height: 10 * 25.4 }, elevationMm: 10 * FT,
    system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" }, points: [{ x: 0, y: 0 }, { x: 12.5 * FT, y: 0 }],
  });
  return unitSystem === "metric" ? run(m, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }) : m;
}

const definition = {
  name: "Run lengths",
  source: { kind: "classes", classes: ["mep.duct"], includeSubclasses: true },
  columns: [{ id: "length", kind: "field", path: "length" }],
};

type Body = Record<string, unknown>;
const bodyOf = (r: unknown): Body => {
  const t = (r as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return t.trimStart().startsWith("{") ? (JSON.parse(t) as Body) : { message: t };
};

describe("bim_schedule_read follows the model's units", () => {
  let models: LocalModelServer;
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(ductModel("metric", "metric"));
    await models.seed(ductModel("imperial", "imperial"));
    dir = mkdtempSync(join(tmpdir(), "schedule-units-"));
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, packs: [localToolPacks(host, dir)], families: "all" });
    client = new Client({ name: "schedule-units", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });
  afterAll(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const lengths = async (modelId: string, def: Record<string, unknown> = definition) => {
    const body = bodyOf(await client.callTool({ name: "bim_schedule_read", arguments: { project_id: PROJECT, model_id: modelId, definition: def } }));
    const rows = body.rows as unknown[][] | undefined;
    if (!rows) throw new Error(`no rows: ${JSON.stringify(body)}`);
    return rows.map((r) => r[1]);
  };

  it("prints millimetres on a metric model", async () => {
    expect(await lengths("metric")).toEqual(["3 810 mm"]);
  });

  it("still prints feet and inches on an imperial model", async () => {
    expect(await lengths("imperial")).toEqual([`12'-6"`]);
  });

  it("lists each column in the unit its cells print in, not the field's own unit", async () => {
    const unitOf = async (modelId: string, def: Record<string, unknown>) => {
      const body = bodyOf(await client.callTool({ name: "bim_schedule_read", arguments: { project_id: PROJECT, model_id: modelId, definition: def } }));
      return (body.columns as { id: string; unit?: string }[]).map((c) => c.unit);
    };
    const pipes = { name: "Gas pipes", source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true }, columns: [{ id: "gas.length", kind: "field", path: "gas.length" }, { id: "ft", kind: "field", path: "gas.length", unit: "ft" }] };
    expect(await unitOf("metric", pipes)).toEqual(["mm", "ft"]);
    expect(await unitOf("imperial", pipes)).toEqual(["ft", "ft"]);
  });

  it("a profile the schedule names wins on a metric model", async () => {
    expect(await lengths("metric", { ...definition, display: { profile: PROFILE_US_FEET_INCHES.id } })).toEqual([`12'-6"`]);
  });
});
