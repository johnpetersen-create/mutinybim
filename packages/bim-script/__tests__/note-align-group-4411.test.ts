/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  NOTE_ALIGN_GROUP_FEATURE,
  buildViewScene,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, drafting, runScript, searchReference, sliceModel, units } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function emptyModel(): ModelState {
  return { modelId: "align-notes-script-4411", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("drafting.alignNotes & drafting.noteAlignGroups (#4411)", () => {
  it("advertises NOTE_ALIGN_GROUP_FEATURE, passes checkScriptOutput, executes through runScript, and discovers drafting.alignNotes", async () => {
    expect(FEATURES).toContain(NOTE_ALIGN_GROUP_FEATURE);

    const script = defineScript({
      kind: "edits",
      reads: { kinds: ["view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const view = drafting.view(ctx, { name: "Electrical General Notes", scale: 12, discipline: "electrical" });
        const heading = drafting.note(ctx, {
          view,
          at: { x: units.in(0), y: units.in(24) },
          width: units.in(2.2),
          paragraphs: [{ runs: [{ text: "ELECTRICAL GENERAL NOTES", bold: true, underline: true }], align: "center" }],
        });
        const n1 = drafting.note(ctx, {
          view,
          at: { x: units.in(0), y: units.in(20) },
          width: units.in(2.2),
          paragraphs: [{ runs: [{ text: "1.", bold: true }, { text: " Coordinate all equipment clearances and rough-in locations before installation." }] }],
        });
        const n13 = drafting.note(ctx, {
          view,
          at: { x: units.in(0), y: units.in(14) },
          width: units.in(2.2),
          paragraphs: [{ runs: [{ text: "13.", bold: true }, { text: " Verify voltage drop and feeder sizing against the final panelboard schedule." }] }],
        });
        const smith = drafting.note(ctx, {
          view,
          at: { x: units.in(0), y: units.in(8) },
          width: units.in(2.2),
          text: "A. Smith, Project Manager",
        });
        drafting.alignNotes(ctx, { view, notes: [heading, n1, n13], group: "elec-notes" });
        ctx.report("groups", drafting.noteAlignGroups(ctx, view));
        ctx.report("ids", { view, heading, n1, n13, smith });
      },
    });

    const model = emptyModel();
    const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
    const out = await runScript(script, { slice, values: {}, scriptHash: "align-4411" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const checked = checkScriptOutput(model, out, { features: FEATURES });
    expect(checked.ok).toBe(true);

    const featureSet = new Set<string>(FEATURES);
    let state = model;
    for (const batch of out.batches) {
      const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(state, batch as Command));
      expect(res.ok).toBe(true);
      if (res.ok) state = res.model;
    }

    const ids = out.report?.find((r) => r.label === "ids")?.value as { view: string; heading: string; n1: string; n13: string; smith: string };
    const groups = out.report?.find((r) => r.label === "groups")?.value as Array<{ group: string; notes: string[]; columnMm: number | null }>;
    expect(groups).toHaveLength(1);
    expect(groups[0]!.group).toBe("elec-notes");
    expect(groups[0]!.notes).toEqual([ids.heading, ids.n1, ids.n13]);
    expect(groups[0]!.columnMm).toBeGreaterThan(0);

    expect((state.elements[ids.n1] as DrawingItem).alignGroup).toBe("elec-notes");
    expect((state.elements[ids.n13] as DrawingItem).alignGroup).toBe("elec-notes");
    expect((state.elements[ids.smith] as DrawingItem).alignGroup).toBeUndefined();

    const { scene } = buildViewScene(state, ids.view);
    const b1 = scene.textBlocks!.find((b) => b.itemId === ids.n1)!;
    const b13 = scene.textBlocks!.find((b) => b.itemId === ids.n13)!;
    const bSmith = scene.textBlocks!.find((b) => b.itemId === ids.smith)!;
    expect(b1.layout.lines[0]!.left).toBeCloseTo(b13.layout.lines[0]!.left, 6);
    expect(b1.layout.lines[1]!.left).toBeCloseTo(b13.layout.lines[1]!.left, 6);
    expect(bSmith.layout.lines[0]!.left).toBe(0);

    // Discovery via searchReference finds drafting.alignNotes.
    for (const q of ["align general notes", "note alignment group", "alignNotes"]) {
      const hits = searchReference(q);
      expect(hits.slice(0, 3).some((h) => h.name === "drafting.alignNotes")).toBe(true);
    }
  });

  it("refuses cross-view drafting.alignNotes cleanly", async () => {
    const script = defineScript({
      kind: "edits",
      reads: { kinds: ["view", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const v1 = drafting.view(ctx, { name: "View 1", scale: 12 });
        const v2 = drafting.view(ctx, { name: "View 2", scale: 12 });
        const a = drafting.note(ctx, { view: v1, at: { x: units.in(0), y: units.in(0) }, text: "1. First" });
        const b = drafting.note(ctx, { view: v2, at: { x: units.in(0), y: units.in(0) }, text: "13. Second" });
        drafting.alignNotes(ctx, { view: v1, notes: [a, b], group: "illegal" });
      },
    });
    const model = emptyModel();
    const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
    await expect(runScript(script, { slice, values: {}, scriptHash: "cross-4411" })).rejects.toThrow(/same view or sheet/i);
  });
});
