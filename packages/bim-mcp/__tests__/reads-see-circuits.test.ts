/**
 * @jest-environment node
 *
 * #302: the core reads see what feeds what. Circuits are served-from links
 * (`service_link`): the summary lists them with their source, positions,
 * member count and (from the add-on that owns them) connected load; a
 * device's read says which one serves it instead of "free"; a link's own read
 * gives its source, positions and members. Built from the electrical-room
 * example, as an agent finds it after running it.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES, KIT_RECIPES } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { declaredReads, runExample } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");

type Facts = Record<string, string | number | boolean>;
type Row = { id: string; kind: string; facts: Facts };

describe("core reads see circuits (#302)", () => {
  let model: ModelState;
  let models: LocalModelServer;
  let client: Client;

  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] };
    return JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
  };
  const rows = async (args: Record<string, unknown>): Promise<Row[]> => (await call("bim_query_elements", { model_id: "er", ...args })).rows as Row[];
  const links = () => Object.values(model.elements).filter((e) => e.kind === "service_link");
  const panel = () => Object.values(model.elements).find((e) => e.kind === "part" && e.mark === "LP-1");

  beforeAll(async () => {
    ({ model } = await runExample(KIT_EXAMPLE_SOURCES["electrical-room"] ?? "", { repoRoot: REPO_ROOT, modelId: "er" }));
    models = startInMemoryModelServer();
    await models.seed(model);
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "reads-see-circuits", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  }, 120_000);
  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("the summary lists LP-1's two circuits: slot, member count and connected load (5 and 6 receptacles, 1,980 VA in all)", async () => {
    expect(links()).toHaveLength(2);
    const summary = await call("bim_model_summary", { model_id: "er" });
    const listed = summary.serviceLinks as { rows: Facts[]; count: number };
    expect(listed.count).toBe(2);
    const byName = Object.fromEntries(listed.rows.map((r) => [r.name, r]));
    expect(Object.keys(byName).sort()).toEqual(["LP-1-1", "LP-1-3"]);
    expect(byName["LP-1-1"]).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 1", members: 5, description: "Bedroom receptacles", breaker_a: 20, connected_load_complete: true, connected_load_va: 900 });
    expect(byName["LP-1-3"]).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 3", members: 6, description: "Living room receptacles", connected_load_va: 1080 });
    for (const r of listed.rows) expect(typeof r.id).toBe("string");
    // Members by count only: the ids are one bim_query_elements away, and the summary stays small.
    expect(JSON.stringify(listed)).not.toMatch(/ghost-/);
  }, 60_000);

  it("uses the loaded area for validation and the summary, including a zone without a level", async () => {
    const board = panel();
    const [branch] = links();
    if (board?.kind !== "part" || branch?.kind !== "service_link") throw new Error("Missing circuit fixture");
    const elements = { ...model.elements };
    delete elements[branch.members[0]!.elementId];
    const model_id = "incomplete-circuit";
    await models.seed({ ...model, modelId: model_id, elements });

    // A zone alone opens the whole model. An actual area loads the global links but omits these devices.
    for (const args of [{ model_id }, { model_id, zone: "Spare" }]) {
      expect(await call("bim_validation_issues", args)).toMatchObject({ total: 1, issues: [{ code: "element_not_found" }] });
      expect((await call("bim_model_summary", args)).openIssues).toBe(1);
    }
    const area = { model_id, level: board.levelId, zone: "Spare" };
    expect(await call("bim_validation_issues", area)).toMatchObject({ total: 0, note: expect.stringContaining("service link") });
    expect((await call("bim_model_summary", area)).openIssues).toBe(0);
  }, 60_000);

  it("a receptacle's read names the circuit it is on, panel and slot, instead of free", async () => {
    const [first] = links();
    if (first?.kind !== "service_link") throw new Error("no circuit");
    const member = first.members[0]?.elementId ?? "";
    const [row] = await rows({ ids: [member] });
    expect(row?.facts.connector_power).toMatch(/^Power \(electrical, power\): served by LP-1-[13] \(ckt:/);
    expect(row?.facts.connector_power).not.toMatch(/free/);
    expect(row?.facts.circuit).toMatch(/^LP-1-[13]: panel LP-1, slot [13]$/);
  }, 60_000);

  it("a circuit record's read gives its panel, slot and members", async () => {
    const [found] = await rows({ kinds: ["service_link"] }).then((rs) => rs.filter((r) => r.facts.name === "LP-1-3"));
    const link = links().find((l) => l.id === found?.id);
    if (link?.kind !== "service_link") throw new Error("no LP-1-3");
    expect(found?.facts).toMatchObject({ role: "branch circuit", source: "panel LP-1", positions: "slot 3", members: 6, connected_load_complete: true, connected_load_va: 1080, breaker_a: 20 });
    expect(String(found?.facts.member_ids).split(", ")).toEqual(link.members.map((m) => m.elementId));
  }, 60_000);

  it("the panel's read lists the circuits it feeds", async () => {
    const [row] = await rows({ ids: [panel()?.id ?? ""] });
    expect(row?.facts.feeds).toBe("LP-1-1, LP-1-3");
  }, 60_000);

  it("discovers the inventory recipe by missing-load terms and reports incomplete Showcase feeders (#1161)", async () => {
    const name = "What is on each circuit of a panel";
    const recipe = KIT_RECIPES.find((r) => r.name === name);
    if (!recipe) throw new Error("no circuit recipe");
    const model_id = "showcase-load-evidence";
    await models.seed(createShowcaseDemoModel(model_id));
    const source = recipe.example.replaceAll("LP-1", "MDP");
    const answer = await call("bim_run_script", { model_id, script: { source, reads: declaredReads(source) } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [rows, total] = answer.report as { label: string; value: unknown }[];
    expect(rows?.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ linkId: "fdr-sd1e", connectedVa: null, unquantified_loads: 1, connected_load_complete: false }),
    ]));
    expect(total?.label).toContain("incomplete");
    for (const search of ["unquantified_loads", "connected_load_complete", "electrical.element_row_facts"]) {
      const result = await call("bim_script_reference", { search });
      expect((result.hits as { name: string }[])[0]?.name).toBe(name);
    }
  }, 120_000);

  it("the reference's worked example lists the devices on each circuit of LP-1 through ctx.model, changing nothing", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    if (!recipe) throw new Error("no recipe");
    const reads = declaredReads(recipe.example);
    expect((reads as { kinds?: string[] }).kinds).toContain("service_catalog");
    const answer = await call("bim_run_script", { model_id: "er", script: { source: recipe.example, reads } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [circuits, total] = answer.report as { label: string; value: unknown }[];
    expect(circuits?.value).toEqual([
      expect.objectContaining({ slots: "1", devices: 5, connectedVa: 900 }),
      expect.objectContaining({ slots: "3", devices: 6, connectedVa: 1080 }),
    ]);
    expect(total).toEqual({ label: "LP-1 connected load, VA", value: 1980 });
  }, 120_000);

  it("keeps the full-panel warning and total when one circuit's device IDs exceed the report limit", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    const [first, second] = links();
    const device = first?.kind === "service_link" ? model.elements[first.members[0]?.elementId ?? ""] : null;
    if (!recipe || first?.kind !== "service_link" || second?.kind !== "service_link" || device?.kind !== "part") throw new Error("Missing circuit fixture");
    const elements = { ...model.elements };
    const members = Array.from({ length: 200 }, (_, i) => {
      const id = asElementId("test-" + "a".repeat(80) + i);
      elements[id] = { ...device, id };
      return { elementId: id, connector: first.members[0]!.connector };
    });
    elements[first.id] = { ...first, members };
    // An unused breaker is zero. Attach an unrated device to exercise incomplete inventory.
    const unrated = asElementId("unrated");
    const type = elements[device.typeId];
    if (type?.kind !== "part_type") throw new Error("Missing receptacle type");
    const typeId = asElementId("unrated-type");
    elements[typeId] = { ...type, id: typeId, definition: {
      ...type.definition,
      instanceParams: type.definition.instanceParams.map((p) => p.name === "load" && p.kind === "number" ? { ...p, default: 0 } : p),
    } };
    elements[unrated] = { ...device, id: unrated, typeId, values: {} };
    elements[second.id] = { ...second, members: [{ elementId: unrated, connector: first.members[0]!.connector }] };
    const model_id = "long-circuit";
    await models.seed({ ...model, modelId: model_id, elements });
    const answer = await call("bim_run_script", { model_id, script: { source: recipe.example, reads: declaredReads(recipe.example) } });
    const [circuits, total] = answer.report as { label: string; value: unknown }[];
    expect(circuits?.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ linkId: first.id, devices: 200, connectedVa: 36_000, members: expect.stringContaining("bim_query_elements") }),
      expect.objectContaining({ linkId: second.id, connectedVa: null, unquantified_loads: 1 }),
    ]));
    expect(total).toEqual({ label: "LP-1 recorded inventory only, VA (incomplete)", value: 36_000 });
  }, 120_000);

  it("counts repeated devices and assigned area loads for a panel whose name differs from its mark", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    const board = panel();
    const branch = links().find((l) => l.kind === "service_link" && l.source.positions[0] === 1);
    if (!recipe || board?.kind !== "part" || branch?.kind !== "service_link") throw new Error("Missing LP-1 fixture");
    const commands: Command[] = [
      { type: "set_parameters", id: board.id, scope: "instance", values: { panel_name: "Bedroom panel" } },
      { type: "create_group", groupId: "bedrooms", name: "Bedrooms" },
      { type: "assign_elements_to_group", groupId: "bedrooms", ids: branch.members.map((m) => m.elementId) },
      { type: "set_group_typical", groupId: "bedrooms", array: { count: 3, columns: 3, spacingMm: { x: 5000, y: 0 } } },
      { type: "create_space", spaces: [{ spaceId: "office", levelId: board.levelId, number: "103", name: "Office",
        outline: [{ x: 20000, y: 0 }, { x: 30000, y: 0 }, { x: 30000, y: 10000 }, { x: 20000, y: 10000 }] }] },
      { type: "create_load", loads: [{ id: "office-load", service: "power", servedBy: board.id,
        anchor: { kind: "space", id: "office" }, basis: "density", rates: [{ key: "va", per: "area", value: 10 }] }] },
    ];
    let fixture: ModelState = { ...model, modelId: "er-typical" };
    for (const command of commands) {
      const result = withUpgradePolicy(() => true, () => executeCommand(fixture, command));
      if (!result.ok) throw new Error(result.error.message);
      fixture = result.model;
    }
    await models.seed(fixture);
    const answer = await call("bim_run_script", { model_id: fixture.modelId, script: { source: recipe.example, reads: declaredReads(recipe.example) } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [circuits, total] = answer.report as { label: string; value: unknown }[];
    expect(circuits?.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ linkId: branch.id, connected_load_complete: true, connectedVa: 2700 }),
      expect.objectContaining({ slots: "3", connected_load_complete: true, connectedVa: 1080 }),
    ]));
    // Three bedrooms at 900 VA, one living room at 1,080 VA, and 100 m² at 10 VA/m².
    expect(total).toEqual({ label: "LP-1 connected load, VA", value: 4780 });
  }, 120_000);

  it("the recipe includes service_catalog so catalog-backed loads without instance VA resolve accurately", async () => {
    const recipe = KIT_RECIPES.find((r) => r.name === "What is on each circuit of a panel");
    if (!recipe) throw new Error("no recipe");
    const elements: Record<string, ModelState["elements"][string]> = { ...model.elements };
    const [firstLink] = Object.values(elements).filter((e) => e.kind === "service_link");
    if (firstLink?.kind !== "service_link") throw new Error("no circuit");
    const firstDeviceId = firstLink.members[0]?.elementId ?? "";
    const firstDevice = elements[firstDeviceId];
    if (firstDevice?.kind !== "part") throw new Error("no device");
    // Clear instance/type load on this receptacle so its load comes solely from the connection_type catalog entry.
    elements[firstDeviceId] = { ...firstDevice, values: { ...firstDevice.values, load_va: 0, connection_type: "E.05" } };
    elements["etype:connection:E.05"] = {
      id: "etype:connection:E.05",
      kind: "service_catalog",
      version: 1,
      authoredRev: {},
      partition: { level: "*", zone: "*", discipline: "general" },
      trade: "electrical",
      entry: { type: "connection_type", designator: "E.05", description: "Reach-in freezer", connection: "5-20R", loadVa: 1320, voltage: 120, poles: 1, loadClass: "kitchen", continuous: false, comments: "" },
    } as ModelState["elements"][string];
    const cloned: ModelState = { ...model, modelId: "er-cat", elements };
    await models.seed(cloned);
    const answer = await call("bim_run_script", { model_id: "er-cat", script: { source: recipe.example, reads: declaredReads(recipe.example) } });
    expect(answer).toMatchObject({ status: "reported", nothing_changed: true });
    const [, total] = answer.report as { label: string; value: unknown }[];
    // 10 unchanged 180 VA receptacles (1,800 VA) + 1 catalog-backed E.05 device (1,320 VA) = 3,120 VA.
    expect(total).toEqual({ label: "LP-1 connected load, VA", value: 3120 });
  }, 120_000);
});
