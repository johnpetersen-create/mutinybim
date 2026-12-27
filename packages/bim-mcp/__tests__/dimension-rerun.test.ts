/**
 * @jest-environment node
 *
 * H18: one named dimension recipe that is safe to run again. The recipe
 * "Dimension a grid and its envelope, safe to rerun" dimensions three grid
 * lines (one chain) and four walls (one each), tied to the elements. Run it a
 * second time on the saved model and it makes no edit at all; a third run
 * after a new wall dimensions only that wall. Without skipExisting the same
 * call draws every dimension again (the control). Real local script runner,
 * in-memory model server, bim_run_script → bim_apply_output.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, autoDimensionPlan, executeCommand, type BimElement, type ModelState, type ViewElement } from "@permitzip/bim-kernel";
import { KIT_RECIPES } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

const RECIPE = "Dimension a grid and its envelope, safe to rerun";

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

function oneLevel(modelId: string): ModelState {
  const m: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: 0 as ModelState["revision"] };
}

function readsOf(source: string): Record<string, unknown> {
  const m = /reads: (\{[^}]*\})/.exec(source);
  if (!m?.[1]) throw new Error("The example declares no reads.");
  return JSON.parse(m[1].replace(/(\w+):/g, '"$1":')) as Record<string, unknown>;
}

const recipe = (): string => {
  const r = KIT_RECIPES.find((x) => x.name === RECIPE);
  if (!r) throw new Error(`No recipe "${RECIPE}".`);
  return r.example;
};

const dimensions = (m: ModelState | undefined): BimElement[] =>
  Object.values(m?.elements ?? {}).filter((e) => e.kind === "drawing_item" && (e as { shape?: string }).shape === "dimension");

describe("H18: a named grid and envelope dimension recipe adds nothing when run again", () => {
  let models: LocalModelServer;
  let client: Client;
  let n = 0;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "dimension-rerun", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });
  afterAll(async () => {
    await client.close();
    await models.close();
  });

  const call = async (name: string, args: Body): Promise<Body> => bodyOf(await client.callTool({ name, arguments: args }));

  /** Previews the script on the saved model and applies it when it made edits. */
  async function run(modelId: string, source: string): Promise<{ preview: Body; m: ModelState | undefined }> {
    const preview = await call("bim_run_script", { model_id: modelId, script: { source, reads: readsOf(source) } });
    if (preview.status === "previewed") {
      const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
      expect(applied).toMatchObject({ status: "saved" });
    }
    return { preview, m: (await models.head(modelId)) ?? undefined };
  }

  it("draws one grid chain and four wall dimensions, then a rerun makes no edit", async () => {
    const modelId = `dim-${++n}`;
    await models.seed(oneLevel(modelId));
    const first = await run(modelId, recipe());
    expect(first.preview.status).toBe("previewed");
    expect(first.preview.label).toBe("5 dimensions added, 0 elements already dimensioned");
    const drawn = dimensions(first.m);
    expect(drawn).toHaveLength(5);
    expect(drawn.filter((d) => (d as { dim?: { chain?: string } }).dim?.chain === "continuous")).toHaveLength(1);

    const second = await run(modelId, recipe());
    // No edit at all: nothing to apply, and the report says why.
    expect(second.preview).toMatchObject({ nothing_changed: true });
    expect(String(second.preview.message)).toContain("nothing to apply");
    expect(JSON.stringify(second.preview.report)).toContain('"added":0');
    expect(dimensions(second.m).map((d) => d.id).sort()).toEqual(drawn.map((d) => d.id).sort());
  }, 120_000);

  it("after a new wall, a rerun dimensions only that wall", async () => {
    const modelId = `dim-${++n}`;
    await models.seed(oneLevel(modelId));
    await run(modelId, recipe());
    const addWall = recipe().replace(/run\(ctx\) \{\n/, `run(ctx) {\n    building.walls(ctx, { level: "L1", points: [{ x: units.ft(0), y: units.ft(30) }, { x: units.ft(30), y: units.ft(30) }], thickness: units.in(8), height: units.ft(10) });\n`);
    const third = await run(modelId, addWall);
    expect(third.preview.label).toBe("1 dimensions added, 7 elements already dimensioned");
    expect(dimensions(third.m)).toHaveLength(6);
  }, 120_000);

  it("control: without skipExisting the same rerun draws every dimension again", async () => {
    const modelId = `dim-${++n}`;
    await models.seed(oneLevel(modelId));
    await run(modelId, recipe());
    const second = await run(modelId, recipe().replaceAll("skipExisting: true", "skipExisting: false"));
    expect(second.preview.status).toBe("previewed");
    expect(dimensions(second.m)).toHaveLength(10);
  }, 120_000);
  it("what counts as already dimensioned: ends either way round count; a vertical chain is not a horizontal one", async () => {
    const modelId = `dim-${++n}`;
    await models.seed(oneLevel(modelId));
    const saved = (await run(modelId, recipe())).m;
    if (!saved) throw new Error("no saved model");
    const v = Object.values(saved.elements).find((e) => e.kind === "view" && (e as ViewElement).name === "Level 1 - Plan") as ViewElement;
    const grids = Object.values(saved.elements).filter((e) => e.kind === "grid").map((g) => g.id);
    const walls = Object.values(saved.elements).filter((e) => e.kind === "wall").map((w) => w.id);
    expect(grids).toHaveLength(3);

    // A wall dimension stored with its ends the other way round still counts.
    const wallDim = dimensions(saved).find((d) => (d as { dim?: { refs?: { elementId: string }[] } }).dim?.refs?.[0]?.elementId === walls[0]) as unknown as { id: string; dim: { refs: unknown[] } };
    const flipped: ModelState = { ...saved, elements: { ...saved.elements, [wallDim.id]: { ...wallDim, dim: { ...wallDim.dim, refs: [...wallDim.dim.refs].reverse() } } as unknown as BimElement } };
    const each = autoDimensionPlan(flipped, v.id, v, walls, { mode: "each", offsetMm: 9, idPrefix: "b", skipExisting: true });
    expect(each).toEqual({ command: null, skipped: walls });

    // The same grid lines in another order are the same chain; a vertical chain is a different one.
    expect(autoDimensionPlan(saved, v.id, v, [...grids].reverse(), { mode: "chain", offsetMm: 9, idPrefix: "c", skipExisting: true })).toEqual({ command: null, skipped: [...grids].reverse() });
    const vertical = autoDimensionPlan(saved, v.id, v, grids, { mode: "chain", direction: "vertical", offsetMm: 9, idPrefix: "d", skipExisting: true });
    expect(typeof vertical === "string" ? vertical : vertical.command).toMatchObject({ type: "add_drawing_item" });
    // A chain over only two of the three grid lines is new too.
    const two = autoDimensionPlan(saved, v.id, v, grids.slice(0, 2), { mode: "chain", offsetMm: 9, idPrefix: "e", skipExisting: true });
    expect(typeof two === "string" ? two : two.skipped).toEqual([]);
  }, 120_000);
  it("will not create duplicate annotations from a slice missing the view's drawing items", async () => {
    const modelId = `dim-${++n}`;
    await models.seed(oneLevel(modelId));
    const saved = (await run(modelId, recipe())).m;
    const source = recipe().replace(', "drawing_item"', "");
    const partial = await run(modelId, source);
    expect(partial.preview).toMatchObject({ status: "stopped", nothing_changed: true, message: expect.stringMatching(/declare "drawing_item" in reads.kinds/) });
    expect(partial.m).toBe(saved);
  }, 120_000);

  it("does not mistake overridden text or another dimension kind for equivalent geometry", () => {
    const showcase = createShowcaseDemoModel("dim-not-equivalent");
    const plan = showcase.elements["view-struct-fnd"] as ViewElement;
    const grids = ["grid-1", "grid-2", "grid-3", "grid-4"];
    const chain = Object.values(showcase.elements).find((e) => e.kind === "drawing_item" && e.ownerId === plan.id && e.dim?.chain === "continuous" && e.dim.refs?.[0]?.elementId === "grid-1");
    if (chain?.kind !== "drawing_item" || !chain.dim) throw new Error("Missing the S-101 grid chain.");
    const opts = { mode: "chain" as const, side: "top" as const, idPrefix: "x", skipExisting: true };
    for (const dim of [{ ...chain.dim, textOverride: "Field verify" }, { ...chain.dim, kind: "aligned" as const }]) {
      const fixture = { ...showcase, elements: { ...showcase.elements, [chain.id]: { ...chain, dim } } };
      expect(autoDimensionPlan(fixture, plan.id, plan, grids, opts)).toMatchObject({ skipped: [], command: { type: "add_drawing_item" } });
    }
  });

  it("the Showcase S-101 grid strings are the ones autoDimension draws, so skipExisting leaves them alone", () => {
    const showcase = createShowcaseDemoModel("dim-showcase");
    const plan = showcase.elements["view-struct-fnd"] as ViewElement;
    const numbers = ["grid-1", "grid-2", "grid-3", "grid-4"];
    const letters = ["grid-a", "grid-b", "grid-c"];
    // The same call the Showcase seed makes (string and overall), then the plain default: both find what S-101 already has.
    expect(autoDimensionPlan(showcase, plan.id, plan, numbers, { mode: "chain", side: "top", overall: true, idPrefix: "x", skipExisting: true })).toEqual({ command: null, skipped: numbers });
    expect(autoDimensionPlan(showcase, plan.id, plan, numbers, { mode: "chain", idPrefix: "x", skipExisting: true })).toEqual({ command: null, skipped: numbers });
    expect(autoDimensionPlan(showcase, plan.id, plan, letters, { mode: "chain", direction: "vertical", idPrefix: "x", skipExisting: true })).toEqual({ command: null, skipped: letters });
    // The letters carry no overall on S-101, so asking for one adds only that dimension.
    const withOverall = autoDimensionPlan(showcase, plan.id, plan, letters, { mode: "chain", direction: "vertical", overall: true, idPrefix: "x", skipExisting: true });
    expect(withOverall).toMatchObject({ skipped: letters, command: { type: "add_drawing_item", dim: { kind: "linear", direction: "vertical" } } });
    expect(typeof withOverall === "string" ? null : withOverall.command).not.toHaveProperty("dim.chain");
    // Without skipExisting the same call draws the string again.
    const fresh = autoDimensionPlan(showcase, plan.id, plan, numbers, { mode: "chain", idPrefix: "x" });
    expect(typeof fresh === "string" ? fresh : fresh.command).toMatchObject({ type: "add_drawing_item" });
  });
});
