/**
 * @jest-environment node
 *
 * Independent outline (`lineStyle.colour`) and hatch/fill (`fill.colour`) colours on 2D regions (#525).
 */
import {
  DEFAULT_SETTINGS,
  DRAFTING_REGION_COLOUR_FEATURE,
  buildSheetSceneFor,
  commandSchema,
  gatedRecordFeatures,
  planCommit,
  sceneToSvg,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type SheetScene,
} from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, drafting, runScript, sliceModel, units } from "../src";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

async function apply(script: ReturnType<typeof defineScript>): Promise<ModelState> {
  const start: ModelState = { modelId: "drafting-region-colour", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], features), scriptHash: "sha256:drafting-region-colour", values: {} });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${JSON.stringify(out).slice(0, 600)}`);
  let after: ModelState | null = null;
  const checked = checkScriptOutput(start, out, { features, onAfterEdits: (m) => { after = m; } });
  if (!checked.ok || !after) throw new Error(`script refused: ${JSON.stringify(checked).slice(0, 800)}`);
  return after;
}

type Prim = SheetScene["primitives"][number];
const linesOf = (all: readonly Prim[], color: string) => all.flatMap((p) => (p.kind === "line" && p.color === color ? [p] : []));
const fillsOf = (all: readonly Prim[], color: string) => all.flatMap((p) => (p.kind === "fill" && p.color === color ? [p] : []));

const regionScript = defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0), id: "L1" });
    const plan = documents.planView(ctx, { level, name: "Plan", scale: 100, id: "v-a", crop: { from: xy(0, 0), to: xy(100, 80) } });
    const sheet = documents.sheet(ctx, { number: "C-101", name: "Setbacks", discipline: "civil", id: "s-a" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(220) });

    // 1. Hatched region with independent outline colour (#2563eb) and hatch colour (#dc2626)
    drafting.region(ctx, {
      view: "v-a",
      rect: { corner: xy(10, 10), opposite: xy(35, 35) },
      hatch: "diagonal",
      pattern: "dashed",
      colour: "#2563eb",
      fillColour: "#dc2626",
      id: "setback-hatch",
    });

    // 2. Solid region with independent outline colour (#ea580c) and solid fill colour (#16a34a)
    drafting.region(ctx, {
      view: "v-a",
      rect: { corner: xy(45, 10), opposite: xy(70, 35) },
      hatch: "solid",
      colour: "#ea580c",
      fillColour: "#16a34a",
      id: "solid-zone",
    });

    // 3. Hatched region with halftone tone over colour: tone wins (prints grey)
    drafting.region(ctx, {
      view: "v-a",
      rect: { corner: xy(10, 45), opposite: xy(35, 65) },
      hatch: "solid",
      tone: "halftone",
      fillColour: "#7c3aed",
      boundary: false,
      id: "halftone-solid",
    });

    // 4. Plain uncoloured region stays uncoloured
    drafting.region(ctx, {
      view: "v-a",
      rect: { corner: xy(45, 45), opposite: xy(70, 65) },
      hatch: "crosshatch",
      id: "plain-region",
    });

    // 5. Region directly on the sheet with independent outline and hatch colour
    drafting.region(ctx, {
      view: "s-a",
      rect: { at: { x: units.mm(40), y: units.mm(40) }, width: units.mm(30), height: units.mm(20) },
      hatch: "horizontal",
      colour: "#0e7490",
      fillColour: "#be123c",
      id: "sheet-region",
    });
  },
});

describe("independent region outline and hatch/fill colours (#525)", () => {
  it("keeps outline and hatch/fill colours independent on views and sheets, and honours monochrome print", async () => {
    const stored = JSON.parse(JSON.stringify(await apply(regionScript))) as ModelState;
    expect((stored.elements["setback-hatch"] as { lineStyle?: unknown; fill?: unknown })).toMatchObject({
      lineStyle: { pattern: "dashed", colour: "#2563eb" },
      fill: { pattern: "diagonal", colour: "#dc2626" },
    });
    expect((stored.elements["solid-zone"] as { lineStyle?: unknown; fill?: unknown })).toMatchObject({
      lineStyle: { colour: "#ea580c" },
      fill: { pattern: "solid", colour: "#16a34a" },
    });

    const scene = buildSheetSceneFor(stored, "s-a", { projectName: "Test" });
    const all = scene.primitives;

    // Hatched region: 4 dashed outline segments in blue, hatch lines in red (never blue!)
    const blueOutlines = linesOf(all, "#2563eb");
    const redHatches = linesOf(all, "#dc2626");
    expect(blueOutlines).toHaveLength(4);
    expect(blueOutlines.every((l) => l.dash !== undefined)).toBe(true);
    expect(redHatches.length).toBeGreaterThan(2);
    expect(redHatches.every((l) => l.dash === undefined)).toBe(true);

    // Solid region: 4 outline segments in orange, 1 solid fill polygon in green
    expect(linesOf(all, "#ea580c")).toHaveLength(4);
    expect(fillsOf(all, "#16a34a")).toHaveLength(1);

    // Halftone solid fill: tone wins so colour is omitted
    expect(fillsOf(all, "#7c3aed")).toHaveLength(0);

    // Direct sheet region: 4 teal outlines, multiple crimson horizontal hatches
    expect(linesOf(all, "#0e7490")).toHaveLength(4);
    expect(linesOf(all, "#be123c").length).toBeGreaterThan(1);

    // Colour SVG keeps all authored colours; monochrome (Black-only) SVG strips every colour hex
    const colorSvg = sceneToSvg(scene, { monochrome: false });
    expect(colorSvg).toContain("#2563eb");
    expect(colorSvg).toContain("#dc2626");
    expect(colorSvg).toContain("#ea580c");
    expect(colorSvg).toContain("#16a34a");
    expect(colorSvg).toContain("#0e7490");
    expect(colorSvg).toContain("#be123c");

    const monoSvg = sceneToSvg(scene, { monochrome: true });
    expect(monoSvg).not.toMatch(/#2563eb|#dc2626|#ea580c|#16a34a|#0e7490|#be123c|#7c3aed/i);
  });

  it("refuses fillColour on a masking region or with invalid hex", async () => {
    const masked = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet"] },
      parameters: {},
      run(ctx) {
        const s = documents.sheet(ctx, { number: "A-1", name: "Mask", discipline: "architecture" });
        drafting.region(ctx, { view: s, rect: { at: { x: units.mm(10), y: units.mm(10) }, width: units.mm(20), height: units.mm(20) }, masking: true, fillColour: "#dc2626" });
      },
    });
    const start: ModelState = { modelId: "mask-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    await expect(runScript(masked, { slice: sliceModel(start, masked.manifest.reads, [], features), scriptHash: "sha256:mask", values: {} }))
      .rejects.toThrow(/masking region is always white/i);

    // Also verified directly at kernel command validation
    const base = await apply(regionScript);
    const badCmd = commandSchema.parse({
      type: "add_drawing_item",
      itemId: "bad-mask",
      ownerId: "v-a",
      shape: "region",
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }],
      fill: { pattern: "solid", masking: true, colour: "#dc2626" },
    });
    const res = withUpgradePolicy(() => true, () => planCommit(base, [], {
      idempotencyKey: "bad-mask", baseRevision: base.revision, actor: { id: "a", name: "A", kind: "human" as const }, command: badCmd,
    }, () => "2026-12-29T00:00:00Z"));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toMatch(/masking region is always white/i);
  });

  it("gates fill.colour behind DRAFTING_REGION_COLOUR_FEATURE on older peers and advertises it in sync", async () => {
    expect(CLIENT_FEATURES).toContain(DRAFTING_REGION_COLOUR_FEATURE);
    expect(SERVER_FEATURES).toContain(DRAFTING_REGION_COLOUR_FEATURE);

    const model = await apply(regionScript);
    const onOldPeer = (input: unknown) => withUpgradePolicy((f) => f !== DRAFTING_REGION_COLOUR_FEATURE, () => planCommit(model, [], {
      idempotencyKey: "old-peer", baseRevision: model.revision, actor: { id: "a", name: "A", kind: "human" as const }, command: commandSchema.parse(input),
    }, () => "2026-12-29T00:00:00Z"));

    const deniedAdd = onOldPeer({
      type: "add_drawing_item",
      itemId: "r-new",
      ownerId: "v-a",
      shape: "region",
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }],
      fill: { pattern: "diagonal", colour: "#dc2626" },
    });
    expect(deniedAdd.ok ? "stored" : deniedAdd.error.message).toMatch(/older version/);

    const deniedCopy = onOldPeer({ type: "copy_drawing_items", toOwnerId: "v-a", idPrefix: "cp", offset: { x: 0, y: 20 }, itemIds: ["setback-hatch"] });
    expect(deniedCopy.ok ? "stored" : deniedCopy.error.message).toMatch(/older version/);

    // Plain regions and unrelated edits on an existing coloured region still succeed on older peers.
    expect(onOldPeer({ type: "copy_drawing_items", toOwnerId: "v-a", idPrefix: "cp", offset: { x: 0, y: 20 }, itemIds: ["plain-region"] }).ok).toBe(true);
    expect(onOldPeer({ type: "update_drawing_item", itemId: "setback-hatch", points: [{ x: 100, y: 100 }, { x: 2000, y: 100 }, { x: 2000, y: 2000 }] }).ok).toBe(true);
  });
});
