/**
 * @jest-environment node
 *
 * #2353, second slice: the option-review-sheet example draws one design option
 * on a draft review sheet (plan, south elevation, 3D, areas schedule) and ties
 * the sheet to the option's saved version only when the option branch is
 * still at that saved revision. On Main, after a later edit on the branch, or
 * for a version saved on another line, the sheet is still drawn and its note
 * says why it is not tied. Nothing is merged or published.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { branchModelId, buildSheetSceneFor, drawingCaps, sceneToSvg, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runConnectedScript } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "option-review";
const FT = 304.8;
const SAVED = "West layout for review";
const pt = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1)];

let models: LocalModelServer;
let host: ReturnType<typeof createLocalHost>;
let client: Client;
let branchId = "";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const lineOf = (branch: string | undefined) => (branch ? branchModelId(MODEL, branch) : MODEL);

async function onLine<T>(branch: string | undefined, work: (session: AgentSession) => Promise<T>): Promise<T> {
  const session = await AgentSession.open({ url: models.url, token: "local", modelId: lineOf(branch), actor: avery, socketFactory: models.socketFactory });
  try {
    return await work(session);
  } finally {
    session.close();
  }
}

const request = async (branch: string | undefined, message: Parameters<AgentSession["request"]>[0]) =>
  await onLine(branch, async (s) => await s.request(message));

const edit = async (branch: string | undefined, command: Command, key: string) =>
  await onLine(branch, async (s) => {
    const out = await s.edit(command, { idempotencyKey: `option-review-${key}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  });

const source = () => KIT_EXAMPLE_SOURCES["option-review-sheet"] ?? "";

async function draw(modelId: string, { apply = false, number, script = source() }: { apply?: boolean; number?: string; script?: string } = {}) {
  const run = await runConnectedScript(client, { model_id: modelId }, script, { apply, ...(number ? { values: { number } } : {}) });
  if (!run.ok) throw new Error(JSON.stringify(run).slice(0, 3000));
  const preview = run.preview as { report?: { label: string; value: unknown }[]; summary?: unknown };
  return { run, report: Object.fromEntries((preview.report ?? []).map((r) => [r.label, r.value])), text: JSON.stringify(run.preview) };
}

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  const start: ModelState = starterModel(MODEL);
  await models.seed(start);
  host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
  await edit(undefined, { type: "create_level", levelId: "level-2", name: "Level 2", elevationMm: 4000 }, "upper-level");
  await edit(undefined, { type: "create_space", spaces: [
    { spaceId: "up-103", levelId: "level-2", number: "103", name: "UPSTAIRS", outline: rect(14, 0, 34, 28) },
    { spaceId: "sp-101", levelId: "level-1", number: "101", name: "MEP", outline: rect(0, 0, 14, 14) },
    { spaceId: "sp-102", levelId: "level-1", number: "102", name: "RESTROOM", outline: rect(0, 14, 14, 28) },
    { spaceId: "sp-103", levelId: "level-1", number: "103", name: "RECEPTION", outline: rect(14, 0, 34, 28) },
    { spaceId: "sp-104", levelId: "level-1", number: "104", name: "STUDIO", outline: rect(34, 0, 56, 28) },
  ] } as Command, "rooms");
  const saved = await request(undefined, { type: "version_save", name: "Design base" }) as { type: string };
  if (saved.type !== "version_saved") throw new Error(JSON.stringify(saved));
  const made = await request(undefined, { type: "branch_create", name: "West layout" }) as { type: string; branch?: { branchId: string } };
  if (made.type !== "branch_saved" || !made.branch) throw new Error(JSON.stringify(made));
  branchId = made.branch.branchId;
  await edit(branchId, { type: "edit_space", spaceId: "sp-103", name: "RECEIVING & BREAK" } as Command, "west-rename");
  const option = await request(branchId, { type: "version_save", name: SAVED }) as { type: string };
  if (option.type !== "version_saved") throw new Error(JSON.stringify(option));
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  client = new Client({ name: "option-review-test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
}, 180_000);

afterAll(async () => {
  await client?.close();
  host?.dispose();
  await models?.close();
});

it("ties the sheet to the option's saved version while the branch is still at it", async () => {
  const before = await models.head(lineOf(branchId));
  const { run, report, text } = await draw(lineOf(branchId));
  expect(report["Option sheet"]).toMatchObject({ sheet: "G-983", branch: "West layout", savedName: SAVED });
  expect(report["Option sheet"]).not.toHaveProperty("notTied");
  expect((run.preview as { label?: string }).label).toBe("Option West layout on draft review sheet G-983, tied to its saved version");
  expect(text).toContain("create_text_note");
  // The option's own rename is what the areas schedule shows, and only the four reviewed rooms are listed.
  const rows = report["Areas"] as { number: string; name: string }[];
  expect(rows.map((r) => r.number)).toEqual(["101", "102", "103", "104"]);
  expect(rows.find((r) => r.number === "103")?.name).toBe("RECEIVING & BREAK");
  // A preview saves nothing.
  expect(await models.head(lineOf(branchId))).toEqual(before);
}, 180_000);

it("says why it is not tied on Main, where the option's version isn't saved", async () => {
  const { run, report } = await draw(MODEL);
  expect(report["Option sheet"]).toMatchObject({ branch: "Main", notTied: "This run reads Main, not an option branch." });
  expect((run.preview as { label?: string }).label).toBe("Draft review sheet G-983, not tied to a saved option");
}, 180_000);

function printed(model: ModelState, number: string) {
  const elements = Object.values(model.elements);
  const sheet = elements.find((e) => e.kind === "sheet" && e.number === number);
  if (!sheet) throw new Error(`Missing sheet ${number}`);
  const views = elements.flatMap((e) => e.kind === "viewport" && e.sheetId === sheet.id ? [model.elements[e.viewId]] : []);
  expect(views.map((v) => v?.kind === "view" && v.viewType).sort()).toEqual(["elevation", "floor_plan", "schedule", "three_d"]);
  for (const view of views) {
    if (view?.kind === "view" && view.viewType !== "schedule") expect(view.props?.discipline).toBe("architecture");
  }
  const svg = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Options" })).replace(/\u00a0/g, " ");
  return { views, svg };
}

it("applies, reads back, edits, checks the stale save and redraws against the new saved version", async () => {
  const modelId = lineOf(branchId);
  const fresh = () => onLine(branchId, async (session) => session.model());
  const before = await fresh();
  const first = await draw(modelId, { apply: true });
  const firstSave = first.report["Option sheet"] as { savedVersion: string; revision: number };
  expect(firstSave.revision).toBe(before.revision);
  const original = printed(await fresh(), "G-983");
  expect(original.svg).toContain("STUDIO");
  await edit(branchId, { type: "edit_space", spaceId: "sp-104", name: "DISPATCH" } as Command, "west-later");
  const number = "G-984";
  const { report } = await draw(modelId, { number });
  expect(report["Option sheet"]).toMatchObject({ branch: "West layout", notTied: expect.stringContaining("was saved at revision") });

  const unsaved = (await fresh()).revision;
  const numeric = source().replace(JSON.stringify(SAVED), String(unsaved));
  expect(numeric).not.toContain(SAVED);
  const preview = await draw(modelId, { number, script: numeric });
  expect(preview.report["Option sheet"]).toMatchObject({ notTied: expect.stringContaining("no saved version") });
  expect(preview.report["Option sheet"]).not.toHaveProperty("savedVersion");

  const save = await request(branchId, { type: "version_save", name: "West layout revised" });
  if (save.type !== "version_saved") throw new Error(JSON.stringify(save));
  const { versionId, revision, name } = save.version;
  const script = source().replace(SAVED, versionId);
  expect(script).not.toContain(SAVED);
  const redraw = await draw(modelId, { apply: true, number, script });
  expect(redraw.report["Option sheet"]).toMatchObject({ sheet: number, savedName: name, savedVersion: versionId, revision });
  const latest = await fresh();
  const current = printed(latest, number);
  const old = printed(latest, "G-983");
  expect(old.views).toEqual(original.views);
  for (const [sheet, page, saved, rev] of [["G-983", old, firstSave.savedVersion, firstSave.revision], [number, current, versionId, revision]] as const) {
    for (const v of page.views) expect(v?.kind === "view" && v.name).toContain(`${sheet} r${rev}`);
    // A random ID can hold something that reads as a unit, such as the 6m4 in my8mchin3r6m4, and units keep their case.
    expect(page.svg).toContain(drawingCaps(saved));
    expect(page.svg).toContain(`REVISION ${rev}`);
    expect(page.svg).toContain("LIVE VIEWS");
    expect(page.svg).toContain("DISPATCH");
    expect(page.svg).not.toContain("UPSTAIRS");
    expect(page.svg).not.toContain("STUDIO");
  }
}, 180_000);
