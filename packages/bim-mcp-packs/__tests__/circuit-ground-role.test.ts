/**
 * @jest-environment node
 *
 * A feeder's ground is an equipment ground or a supply-side bonding jumper
 * (`ssbj`). The circuit tools take which one it is, refuse a conductor name
 * they don't have, and keep the saved one when a feeder is resized.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { type Command, type ConductorSet, type ModelState } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { localToolPacks } from "@permitzip/bim-mcp-packs";
import { electricalLinkDesign } from "@permitzip/bim-pack-electrical";
import { referenceDistribution, type Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { circuitCommand } from "../src/trades/electrical";

const REPO_ROOT = resolve(__dirname, "../../..");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const jumper = { sets: 1, phaseSize: "4/0", neutralSize: "1", groundSize: "2", groundRole: "ssbj", material: "cu" } as const;
const plain = { sets: 1, phaseSize: "4/0", groundSize: "4", material: "cu" } as const;

const feederType = (mark: string, conductors: ConductorSet): Command => ({
  type: "save_catalog_entry",
  entry: { type: "feeder_type", mark, poles: 3, ratingA: 225, description: "", insulation: "THHN", conduit: null, conduitBelowGrade: null, conductors: { ...conductors } },
});

/** f-h1 has a bonding jumper of its own, f-t1 takes one from its feeder type, f-l1 has a ground with no role. */
function feeders(): Building {
  const b = referenceDistribution();
  b.ok(feederType("FJ", jumper));
  b.ok(feederType("FE", { ...jumper, groundRole: "egc" }));
  b.ok({ type: "edit_service_link", linkId: "f-h1", electrical: { conductors: jumper } });
  b.ok({ type: "edit_service_link", linkId: "f-t1", electrical: { feederType: "FJ" } });
  b.ok({ type: "edit_service_link", linkId: "f-l1", electrical: { conductors: plain } });
  return b;
}
const conductorsOf = (model: ModelState | null | undefined, id: string) => {
  const link = model?.elements[id];
  return link?.kind === "service_link" ? electricalLinkDesign(link)?.conductors : undefined;
};
const edit = (model: ModelState | null, circuit_id: string, conductors: object, more: object = {}) => circuitCommand("bim_edit_circuit", { circuit_id, conductors, ...more }, "m", model);

beforeAll(() => installFirstPartyAddOns());

describe("the ground's role in circuit tool arguments", () => {
  it.each(["ssbj", "egc"])("a new feeder saves ground_role %s", (ground_role) => {
    const command = circuitCommand("bim_create_circuit", { source_id: "mdp", members: [], conductors: { phase_size: "4/0", ground_size: "2", ground_role } }, "m", null);
    expect(command).toMatchObject({ electrical: { conductors: { phaseSize: "4/0", groundSize: "2", groundRole: ground_role } } });
  });

  it.each(["groundRole", "bogus"])("refuses the conductor name %s on both tools", (key) => {
    const conductors = { phase_size: "250", ground_size: "2", [key]: "ssbj" };
    expect(circuitCommand("bim_create_circuit", { source_id: "mdp", members: [], conductors }, "m", null)).toContain(`"${key}"`);
    expect(edit(feeders().head, "f-h1", conductors)).toContain(`"${key}"`);
  });

  it("uses the named type on creation and refuses an omitted jumper or an unknown role", () => {
    const model = feeders().head;
    const make = (mark: string, conductors: Record<string, string>) =>
      circuitCommand("bim_create_circuit", { source_id: "mdp", members: [], feeder_type: mark, conductors }, "m", model);
    const wire = { phase_size: "250", ground_size: "2" };
    expect(make("FJ", wire)).toMatchObject({ electrical: { conductors: { groundRole: "ssbj" } } });
    expect(make("FE", wire)).toMatchObject({ electrical: { conductors: { groundRole: "egc" } } });
    expect(make("FJ", { phase_size: "250" })).toMatch(/ground_size/);
    expect(make("missing", wire)).toMatch(/ground_role/);
    expect(make("FJ", { ...wire, ground_role: "egc" })).toMatchObject({ electrical: { conductors: { groundRole: "egc" } } });
  });

  it("asks for a ground size when only the role is given", () => {
    expect(edit(feeders().head, "f-l1", { phase_size: "250", ground_role: "ssbj" })).toMatch(/ground_size/);
  });

  it("leaves conductors without a role as they were", () => {
    expect(circuitCommand("bim_create_circuit", { source_id: "mdp", members: [], conductors: { phase_size: "12", ground_size: "12" } }, "m", null)).toMatchObject({
      electrical: { conductors: { sets: 1, phaseSize: "12", groundSize: "12", material: "cu" } },
    });
    const command = edit(feeders().head, "f-l1", { phase_size: "250", ground_size: "2" });
    expect(command).toEqual({ type: "edit_service_link", linkId: "f-l1", electrical: { conductors: { sets: 1, phaseSize: "250", groundSize: "2", material: "cu" } } });
  });
});

describe("resizing a saved feeder", () => {
  it.each(["f-h1", "f-t1"])("keeps the bonding jumper of %s", (id) => {
    const b = feeders();
    const command = edit(b.head, id, { phase_size: "250", ground_size: "1/0" });
    if (typeof command === "string") throw new Error(command);
    b.ok(command);
    expect(conductorsOf(b.head, id)).toMatchObject({ phaseSize: "250", groundSize: "1/0", groundRole: "ssbj" });
  });

  it("changes the role when asked to", () => {
    expect(edit(feeders().head, "f-h1", { phase_size: "250", ground_size: "2", ground_role: "egc" })).toMatchObject({ electrical: { conductors: { groundRole: "egc" } } });
  });

  it("refuses new conductors that leave the jumper out, and still clears them all", () => {
    const model = feeders().head;
    expect(edit(model, "f-h1", { phase_size: "250" })).toMatch(/supply-side bonding jumper.*#2.*ground_size/);
    expect(circuitCommand("bim_edit_circuit", { circuit_id: "f-h1", conductors: null }, "m", model)).toMatchObject({ electrical: { conductors: null } });
  });

  it("asks for the role when the new feeder type has another one", () => {
    const model = feeders().head;
    const wire = { phase_size: "250", ground_size: "2" };
    expect(edit(model, "f-h1", wire, { feeder_type: "FE" })).toMatch(/ground_role/);
    expect(edit(model, "f-l1", wire, { feeder_type: "FJ" })).toMatch(/ground_role/);
    expect(edit(model, "f-h1", wire, { feeder_type: "FJ" })).toMatchObject({ electrical: { conductors: { groundRole: "ssbj" } } });
  });

  it("asks for the role when it can't see the saved circuit", () => {
    expect(edit(null, "f-h1", { phase_size: "250", ground_size: "2" })).toMatch(/ground_role/);
    expect(edit(null, "f-h1", { phase_size: "250", ground_size: "2", ground_role: "ssbj" })).toMatchObject({ electrical: { conductors: { groundRole: "ssbj" } } });
    expect(circuitCommand("bim_edit_circuit", { circuit_id: "f-h1", breaker_a: 250 }, "m", null)).toMatchObject({ electrical: { ratingA: 250 } });
  });
});

describe("through the tool server", () => {
  let models: LocalModelServer;
  let dir: string;
  let client: Client;

  beforeAll(async () => {
    models = startInMemoryModelServer();
    await models.seed({ ...feeders().head, modelId: "demo" });
    dir = mkdtempSync(join(tmpdir(), "ground-role-"));
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, packs: [localToolPacks(host, dir)], families: "all" });
    client = new Client({ name: "ground-role", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });
  afterAll(async () => {
    await client.close();
    await models.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name: string, args: object) => JSON.stringify(await client.callTool({ name, arguments: { project_id: PROJECT, model_id: "demo", ...args } }));

  it("previews and saves a resize with the jumper kept", async () => {
    const args = { circuit_id: "f-h1", conductors: { phase_size: "250", ground_size: "2" } };
    expect(await call("bim_preview_circuit_edit", { tool: "bim_edit_circuit", args })).toContain("ssbj");
    expect(await call("bim_edit_circuit", args)).toContain("saved");
    expect(conductorsOf(await models.head("demo"), "f-h1")).toMatchObject({ phaseSize: "250", groundRole: "ssbj" });
  });

  it("previews and saves the same inherited jumper when creating a circuit", async () => {
    const args = { source_id: "h1", members: [], positions: [8, 10, 12], circuit_id: "f-inherit", feeder_type: "FJ", conductors: { phase_size: "4/0", ground_size: "2" } };
    expect(await call("bim_preview_circuit_edit", { tool: "bim_create_circuit", args })).toContain("ssbj");
    expect(await call("bim_create_circuit", args)).toContain("saved");
    expect(conductorsOf(await models.head("demo"), "f-inherit")).toMatchObject({ groundRole: "ssbj" });
  });

  it("takes ground_role and tells the client no other conductor name is accepted", async () => {
    const { tools } = await client.listTools();
    for (const name of ["bim_create_circuit", "bim_edit_circuit"]) {
      const listed = JSON.stringify(tools.find((t) => t.name === name)?.inputSchema.properties?.["conductors"]);
      expect(listed).toContain('"ground_role"');
      expect(listed).toContain('"additionalProperties":false');
    }
    const made = await call("bim_create_circuit", { source_id: "h1", members: [], positions: [2, 4, 6], circuit_id: "f-new", breaker_a: 200, conductors: { phase_size: "4/0", ground_size: "2", ground_role: "ssbj" } });
    expect(made).toContain("saved");
    expect(conductorsOf(await models.head("demo"), "f-new")).toMatchObject({ groundRole: "ssbj" });
  });

  it("refuses a wrong conductor name and saves nothing", async () => {
    const before = await models.head("demo");
    const args = { circuit_id: "f-t1", conductors: { phase_size: "250", ground_size: "2", groundRole: "ssbj" } };
    expect(await call("bim_edit_circuit", args)).toContain("groundRole");
    expect(await call("bim_preview_circuit_edit", { tool: "bim_edit_circuit", args })).toContain("would_refuse");
    expect(await models.head("demo")).toEqual(before);
  });
});
