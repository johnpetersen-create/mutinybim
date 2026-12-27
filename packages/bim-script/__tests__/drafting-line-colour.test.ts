/**
 * @jest-environment node
 *
 * A drafted line's own colour (`lineStyle.colour`).
 */
import { DEFAULT_SETTINGS, DRAFTING_LINE_COLOUR_FEATURE, buildSheetSceneFor, commandSchema, gatedRecordFeatures, planCommit, sceneToSvg, withUpgradePolicy, type ModelState, type Revision, type SheetScene } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, CLIENT_FEATURES, SERVER_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, documents, drafting, building, runScript, sliceModel, units } from "../src";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

async function apply(script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const start: ModelState = { modelId: "drafting-line-colour", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), scriptHash: "sha256:drafting-line-colour", values: {} });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(out).slice(0, 600)}`);
  let after: ModelState | null = null;
  const checked = checkScriptOutput(start, out, { features, onAfterEdits: (m) => { after = m; } });
  if (!checked.ok || !after) throw new Error(`script refused: ${JSON.stringify(checked).slice(0, 800)}`);
  return after;
}

const script = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0), id: "L1" });
    const plan = documents.planView(ctx, { level, name: "Plan", scale: 100, id: "v-a", crop: { from: xy(0, 0), to: xy(100, 80) } });
    const sheet = documents.sheet(ctx, { number: "A-101", name: "Plan", discipline: "architecture", id: "s-a" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(220) });
    drafting.line(ctx, { view: "v-a", from: xy(10, 30), to: xy(40, 30), id: "plain" });
    drafting.line(ctx, { view: "v-a", from: xy(10, 40), to: xy(40, 40), colour: "#2563eb", id: "blue" });
    drafting.line(ctx, { view: "v-a", from: xy(10, 50), to: xy(40, 50), colour: "#be123c", tone: "halftone", id: "ghost" });
    drafting.line(ctx, { view: "s-a", from: xy(1, 1), to: xy(2, 1), colour: "#7c2d12", id: "on-sheet" });
    drafting.rect(ctx, { view: "v-a", corner: xy(70, 30), opposite: xy(90, 50), colour: "#4d7c0f" });
    drafting.line(ctx, { view: "v-a", from: xy(10, 55), to: xy(40, 55), colour: "#0e7490", pattern: "dashed", id: "dashed" });
  },
});

type Prim = SheetScene["primitives"][number];
const lines = (all: readonly Prim[], color: string) => all.flatMap((p) => (p.kind === "line" && p.color === color ? [p] : []));

describe("coloured drafted lines", () => {
  it("persist, and ink view lines, rectangles and sheet lines; plain lines stay uncoloured", async () => {
    const stored = JSON.parse(JSON.stringify(await apply(script))) as ModelState;
    expect((stored.elements["blue"] as { lineStyle?: unknown }).lineStyle).toEqual({ colour: "#2563eb" });
    const all = buildSheetSceneFor(stored, "s-a", { projectName: "Test" }).primitives;
    expect(lines(all, "#2563eb")).toHaveLength(1);
    expect(lines(all, "#4d7c0f")).toHaveLength(4);
    expect(lines(all, "#7c2d12")).toHaveLength(1);
    expect(lines(all, "#0e7490")[0]?.dash).toBeDefined();
    expect(lines(all, "#be123c")[0]?.tone).toBe("halftone");
    expect(all.some((p) => p.kind === "line" && !p.color)).toBe(true);
  });

  it("keeps sheet tone ahead of colour on direct lines and native rectangles", async () => {
    const sample = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "G-1", name: "Linework", discipline: "general" });
        drafting.line(ctx, { view: sheet, from: xy(0.1, 0.1), to: xy(1, 0.1), tone: "halftone", colour: "#b91c1c" });
        ctx.edit({ type: "add_drawing_item", itemId: "frame", shape: "rect", ownerId: sheet, points: [{ x: 45, y: 50 }, { x: 70, y: 80 }], lineStyle: { tone: "screened", colour: "#0891b2" } });
      },
    });
    const model = await apply(sample);
    const frame = model.elements.frame;
    if (frame?.kind !== "drawing_item") throw new Error("Missing frame");
    const scene = buildSheetSceneFor(model, frame.ownerId, { projectName: "Test" });
    expect(lines(scene.primitives, "#b91c1c")[0]?.tone).toBe("halftone");
    expect(scene.primitives).toContainEqual(expect.objectContaining({ kind: "rect", tone: "screened", color: "#0891b2" }));
    for (const monochrome of [true, false]) {
      const svg = sceneToSvg(scene, { monochrome });
      expect(svg).not.toMatch(/#b91c1c|#0891b2/);
      expect(svg).toContain('stroke="#808080"');
      expect(svg).toContain('stroke="#adadad"');
    }
  });

  it("leaves coloured drafting lines intact where they cross on a plan", async () => {
    const model = await apply(script);
    const command = commandSchema.parse({ type: "add_drawing_item", itemId: "cross", ownerId: "v-a", shape: "line",
      points: [{ x: 6096, y: 9144 }, { x: 6096, y: 14630 }], lineStyle: { weight: "wide", colour: "#047857" } });
    const result = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: "cross", baseRevision: model.revision, actor: { id: "a", name: "A", kind: "human" as const }, command }, () => "2026-12-24T00:00:00.000Z"));
    if (!result.ok) throw new Error(result.error.message);
    const scene = buildSheetSceneFor(result.model, "s-a", { projectName: "Test" });
    expect(lines(scene.primitives, "#2563eb")).toHaveLength(1);
    expect(lines(scene.primitives, "#047857")).toHaveLength(1);
  });

  it("refuses coloured copies on an older peer while allowing plain copies and moves", async () => {
    const model = await apply(script);
    const onOldPeer = (input: unknown) => withUpgradePolicy((f) => f !== DRAFTING_LINE_COLOUR_FEATURE, () => planCommit(model, [], {
      idempotencyKey: "copy", baseRevision: model.revision, actor: { id: "a", name: "A", kind: "human" as const }, command: commandSchema.parse(input),
    }, () => "2026-12-24T00:00:00.000Z"));
    const copy = { type: "copy_drawing_items", toOwnerId: "v-a", idPrefix: "copy", offset: { x: 0, y: 20 } };
    const denied = onOldPeer({ ...copy, itemIds: ["blue"] });
    expect(denied.ok ? "stored" : denied.error.message).toMatch(/older version/);
    expect(onOldPeer({ ...copy, itemIds: ["plain"] }).ok).toBe(true);
    expect(onOldPeer({ type: "update_drawing_item", itemId: "blue", points: [{ x: 300, y: 200 }, { x: 500, y: 200 }] }).ok).toBe(true);
  });

  it("is refused on a peer that can't read it, and advertised by this release", async () => {
    expect(CLIENT_FEATURES).toContain(DRAFTING_LINE_COLOUR_FEATURE);
    expect(SERVER_FEATURES).toContain(DRAFTING_LINE_COLOUR_FEATURE);
    const model = await apply(script);
    const command = commandSchema.parse({ type: "add_drawing_item", itemId: "x", ownerId: "v-a", shape: "line", points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }], lineStyle: { colour: "#2563eb" } });
    const result = withUpgradePolicy((f) => f !== DRAFTING_LINE_COLOUR_FEATURE, () => planCommit(model, [], { idempotencyKey: "old-peer", baseRevision: model.revision, actor: { id: "a", name: "A", kind: "human" as const }, command }, () => "2026-12-24T00:00:00.000Z"));
    expect(result.ok ? "stored" : result.error.message).toMatch(/older version/);
  });
});
