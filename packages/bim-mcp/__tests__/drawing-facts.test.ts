/** @jest-environment node */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_SETTINGS, paragraphsFromPlain, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";

it("queries note, schedule, mask and tag facts without expanding an entire drawing (#1144)", async () => {
  const base = { kind: "drawing_item", ownerId: "detail" as ElementId, version: 1, authoredRev: {}, points: [{ x: 12, y: 7 }] } as const;
  const marker = { elementId: "panel", template: "fields", fields: ["keynote"], leader: true } as const;
  const model: ModelState = {
    modelId: "review", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, connections: [],
    elements: {
      note: { ...base, id: "note" as ElementId, shape: "text", note: {
        space: "model", box: { width: 50, height: null, rotation: 0 }, lineSpacing: 1,
        paragraphs: paragraphsFromPlain("Verify\n" + "load ".repeat(80)),
      } },
      plain: { ...base, id: "plain" as ElementId, shape: "text", text: "Keep clear" },
      vent: { ...base, id: "vent" as ElementId, ownerId: "sheet" as ElementId, shape: "field_block", block: {
        template: "Ventilation schedule", table: { kind: "ventilation", scope: { kind: "model" } },
      } },
      loads: { ...base, id: "loads" as ElementId, ownerId: "sheet" as ElementId, shape: "field_block", block: {
        template: "L".repeat(159) + "📌 loads", table: { kind: "mech.thermal_loads_table", scope: { kind: "level", levelId: "level-1" as ElementId } },
      } },
      mask: { ...base, id: "mask" as ElementId, shape: "region", fill: { pattern: "solid", masking: true }, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
      tag: { ...base, id: "tag" as ElementId, shape: "tag", tag: { elementId: "panel", template: "mark", leader: false } },
      key: { ...base, id: "key" as ElementId, shape: "tag", tag: marker },
      mixed: { ...base, id: "mixed" as ElementId, shape: "tag", tag: { ...marker, fields: ["keynote", "mark"] } },
      styled: { ...base, id: "styled" as ElementId, shape: "tag", tag: { ...marker, styleId: "label" } },
      panel: {
        kind: "part", id: "panel" as ElementId, version: 1, authoredRev: {}, mark: "P1",
        typeId: "panel-type" as ElementId, levelId: "level-1" as ElementId, position: { x: 0, y: 0 },
        offsetMm: 0, rotationDeg: 0, values: { keynote: " E4 " },
      },
    },
  };
  const models = startInMemoryModelServer();
  const client = new Client({ name: "drawing-facts", version: "1" });
  try {
    await models.seed(model);
    const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "ask" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const response = await client.callTool({ name: "bim_query_elements", arguments: { model_id: "review", kinds: ["drawing_item"] } });
    const content = response.content as { text: string }[];
    const rows = (JSON.parse(content[0]?.text ?? "{}") as { rows: { id: string; facts: Record<string, unknown> }[] }).rows;
    const facts = Object.fromEntries(rows.map(row => [row.id, row.facts]));
    expect(facts.note).toMatchObject({ shape: "text", owner_id: "detail", anchor_x_mm: 12, anchor_y_mm: 7, text_truncated: true });
    expect(facts.note?.text).toMatch(/^Verify\nload/);
    expect(facts.note?.text).toHaveLength(160);
    expect(facts.plain).toMatchObject({ text: "Keep clear", text_truncated: false });
    expect(facts.plain).not.toHaveProperty("table_kind");
    expect(facts.vent).toMatchObject({ shape: "field_block", owner_id: "sheet", table_kind: "ventilation", table_scope: "model", text: "Ventilation schedule", text_truncated: false });
    expect(facts.vent).not.toHaveProperty("table_scope_id");
    expect(facts.loads).toMatchObject({ table_kind: "mech.thermal_loads_table", table_scope: "level", table_scope_id: "level-1", text: "L".repeat(159), text_truncated: true });
    expect(facts.mask).toMatchObject({ shape: "region", fill_pattern: "solid", masking: true });
    expect(facts.mask).not.toHaveProperty("text");
    expect(facts.tag).toMatchObject({ shape: "tag", tagged_element_id: "panel" });
    expect(facts.key).toMatchObject({ shape: "tag", tagged_element_id: "panel", keynote_tag: true });
    for (const label of [facts.tag, facts.mixed, facts.styled]) expect(label).not.toHaveProperty("keynote_tag");
    // A drawing-only query can identify a marker but must not copy its target's values.
    expect(content[0]?.text).not.toContain("E4");
    const carrier = await client.callTool({ name: "bim_query_elements", arguments: { model_id: "review", ids: ["panel"] } });
    const answer = carrier.content as { text: string }[];
    expect(JSON.parse(answer[0]?.text ?? "{}")).toMatchObject({ rows: [{ id: "panel", facts: { mark: "P1", keynote: "E4" } }] });
    const network = await client.callTool({ name: "bim_inspect_network", arguments: { model_id: "review", element_id: "panel" } });
    const inspection = network.content as { text: string }[];
    expect(JSON.parse(inspection[0]?.text ?? "{}")).toMatchObject({ element: { id: "panel", facts: { keynote: "E4" } } });
  } finally {
    await client.close();
    await models.close();
  }
}, 60000);
