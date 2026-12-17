/**
 * @jest-environment node
 *
 * `rendering.saveFlythrough` / `rendering.flythroughs`: a script saves a
 * presentation flythrough (shots from saved realistic views or explicit
 * cameras, holds, captions, title cards, soundtrack) as one 3D view in one
 * batch, replaces it in place by id, reads it back, and is refused in words
 * when the model server doesn't store flythroughs yet.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_FLYTHROUGH_FEATURE,
  asRevision,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ScriptRunError, defineScript, runScript, sliceModel, units, type ScriptOutput } from "../src";
import { rendering, type SavedFlythroughInfo } from "../src/kit-rendering";

const m = units.m;

function emptyModel(): ModelState {
  return { modelId: "flythrough-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function applyOutput(initial: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") throw new Error(`Expected edits, got ${output.kind}`);
  let model = initial;
  withUpgradePolicy(
    () => true,
    () => {
      for (const batch of output.batches) {
        for (const cmd of batch.commands) {
          const res = executeCommand(model, cmd);
          if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
          model = { ...res.model, revision: (model.revision + 1) as Revision };
        }
      }
    },
  );
  return model;
}

const save = defineScript({
  kind: "layout",
  reads: { kinds: ["view"] },
  parameters: {},
  run(ctx) {
    rendering.realisticView(ctx, { id: "v-aerial", name: "Aerial", eye: [m(60), m(-40), m(30)], target: [m(0), m(0), m(6)], lightingPreset: "afternoon" });
    rendering.realisticView(ctx, { id: "v-fitness", name: "Fitness", eye: [m(6), m(1), m(7.6)], target: [m(12), m(6), m(4)] });
    const id = rendering.saveFlythrough(ctx, {
      id: "fly-riverside",
      name: "Riverside Commons — Presentation",
      fps: 24,
      shots: [
        { view: "Aerial", holdSec: 2, caption: "Riverside Commons: 196 homes over shops" },
        { eye: [m(20), m(-12), m(9)], target: [m(4), m(2), m(6)], travelSec: 5, label: "Unit mix", caption: "Unit mix: 1BR 52% / 2BR 40% / 3BR 8%" },
        { view: "v-fitness", travelSec: 6, holdSec: 1, caption: "Fitness overlooks the pool deck" },
      ],
      titleCards: [
        { title: "Riverside Commons", subtitle: "Mixed-use presentation" },
        { title: "Thank you", durationSec: 2, atShot: "end" },
      ],
      soundtrack: { uri: "https://media.example.com/score/riverside-theme.mp3", title: "Riverside theme", volume: 0.6, startOffsetSec: 3, fadeInSec: 0.75, fadeOutSec: 1.5 },
    });
    ctx.report("id", id);
  },
});

const read = defineScript({
  kind: "report",
  reads: { kinds: ["view"] },
  parameters: {},
  run(ctx) {
    ctx.report("flythroughs", rendering.flythroughs(ctx));
  },
});

describe("rendering.saveFlythrough", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("saves one 3D view holding the storyboard, opening on the first shot, in one batch", async () => {
    const base = emptyModel();
    const out = await runScript(save, { slice: sliceModel(base, save.manifest.reads, [], [VIEW_FLYTHROUGH_FEATURE]), values: {}, scriptHash: "sha256:fly-save" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.batches).toHaveLength(1);
    expect(out.report?.find((r) => r.label === "id")?.value).toBe("fly-riverside");
    const model = applyOutput(base, out);
    const view = model.elements["fly-riverside"] as ViewElement;
    expect(view).toMatchObject({ kind: "view", viewType: "three_d", name: "Riverside Commons — Presentation" });
    const f = view.props?.flythrough;
    expect(f?.fps).toBe(24);
    expect(f?.shots.map((s) => s.timeSec)).toEqual([0, 5, 11]);
    expect(f?.shots.map((s) => s.label)).toEqual(["Aerial", "Unit mix", "Fitness"]);
    expect(f?.shots[0]?.eyeMm).toEqual({ x: 60000, y: -40000, z: 30000 });
    expect(f?.shots[0]?.atmosphere).toEqual({ lightingPreset: "afternoon" });
    expect(f?.titleCards).toEqual([
      { title: "Riverside Commons", subtitle: "Mixed-use presentation", durationSec: 3, atShot: 0 },
      { title: "Thank you", durationSec: 2, atShot: 3 },
    ]);
    expect(f?.soundtrack).toEqual({ uri: "https://media.example.com/score/riverside-theme.mp3", title: "Riverside theme", volume: 0.6, startOffsetSec: 3, fadeInSec: 0.75, fadeOutSec: 1.5 });
    expect(view.props?.camera3d?.eye).toEqual({ x: 60000, y: -40000, z: 30000 });
    expect(view.props?.visualStyle).toBe("realistic");

    // Read back with a fresh script.
    const back = await runScript(read, { slice: sliceModel(model, read.manifest.reads, [], [VIEW_FLYTHROUGH_FEATURE]), values: {}, scriptHash: "sha256:fly-read" });
    const list = back.report?.find((r) => r.label === "flythroughs")?.value as SavedFlythroughInfo[];
    expect(list).toHaveLength(1);
    // 3 card + 2 hold + 5 + 6 + 1 hold + 2 card
    expect(list[0]).toMatchObject({ id: "fly-riverside", fps: 24, durationSec: 19 });
    expect(list[0]!.shots).toEqual(f?.shots);
    expect(list[0]!.soundtrack).toEqual(f?.soundtrack);
    expect(list[0]!.shots.map((s) => s.caption)).toEqual([
      "Riverside Commons: 196 homes over shops",
      "Unit mix: 1BR 52% / 2BR 40% / 3BR 8%",
      "Fitness overlooks the pool deck",
    ]);

    // Saving again with the same id replaces it in place (no second view).
    const resave = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        rendering.saveFlythrough(ctx, { id: "fly-riverside", name: "Riverside Commons — Short", shots: [{ view: "Fitness" }, { view: "Aerial", travelSec: 3 }] });
      },
    });
    const out2 = await runScript(resave, { slice: sliceModel(model, resave.manifest.reads, [], [VIEW_FLYTHROUGH_FEATURE]), values: {}, scriptHash: "sha256:fly-resave" });
    const model2 = applyOutput(model, out2);
    const v2 = model2.elements["fly-riverside"] as ViewElement;
    expect(v2.name).toBe("Riverside Commons — Short");
    expect(v2.props?.flythrough?.shots).toHaveLength(2);
    expect(v2.props?.flythrough?.soundtrack).toBeUndefined();
    expect(Object.values(model2.elements).filter((e) => e.kind === "view" && (e as ViewElement).props?.flythrough)).toHaveLength(1);
  });

  it("refuses in words when the model server doesn't store flythroughs yet", async () => {
    await expect(runScript(save, { slice: sliceModel(emptyModel(), save.manifest.reads, [], []), values: {}, scriptHash: "sha256:fly-old" })).rejects.toThrow(/Flythroughs can't be saved yet/);
  });

  it.each([
    ["an unknown view", { shots: [{ view: "Nowhere" }, { eye: [m(1), m(1), m(1)], target: [m(0), m(0), m(0)] }] }, /no saved 3D view "Nowhere"/],
    ["a single shot", { shots: [{ eye: [m(1), m(1), m(1)], target: [m(0), m(0), m(0)] }] }, /at least two shots/],
    ["an unsafe soundtrack", { shots: [{ eye: [m(1), m(1), m(1)], target: [m(0), m(0), m(0)] }, { eye: [m(2), m(1), m(1)], target: [m(0), m(0), m(0)] }], soundtrack: { uri: "javascript:alert(1)" } }, /https:\/\/ address/],
    ["a misspelled option", { shots: [{ eye: [m(1), m(1), m(1)], target: [m(0), m(0), m(0)], captoin: "x" }, { eye: [m(2), m(1), m(1)], target: [m(0), m(0), m(0)] }] }, /Unknown .*"captoin"/],
  ])("refuses %s", async (_label, patch, message) => {
    const bad = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        rendering.saveFlythrough(ctx, { name: "Bad", ...(patch as object) } as Parameters<typeof rendering.saveFlythrough>[1]);
      },
    });
    const run = runScript(bad, { slice: sliceModel(emptyModel(), bad.manifest.reads, [], [VIEW_FLYTHROUGH_FEATURE]), values: {}, scriptHash: "sha256:fly-bad" });
    await expect(run).rejects.toThrow(message);
    if (_label !== "a misspelled option") await expect(run).rejects.toThrow(ScriptRunError);
  });
});
