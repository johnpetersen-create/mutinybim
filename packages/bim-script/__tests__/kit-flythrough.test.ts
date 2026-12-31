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
  ELEMENTS_CREATE_FEATURE,
  VIEW_FLYTHROUGH_FEATURE,
  VIEW_FLYTHROUGH_REVEAL_FEATURE,
  VIEW_FLYTHROUGH_THEME_FEATURE,
  asRevision,
  canonicalJson,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ScriptRunError, building, defineScript, runScript, sliceModel, units, type ScriptOutput } from "../src";
import { rendering, type PresentationTemplateInfo, type SavedFlythroughInfo } from "../src/kit-rendering";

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

  it("saves and reads back presentationTheme and refuses when the server lacks views:flythrough-theme", async () => {
    const themedSave = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        rendering.saveFlythrough(ctx, {
          id: "fly-themed",
          name: "Editorial Dark Tour",
          presentationTheme: {
            preset: "editorial_dark",
            titlePlacement: "bottom_left",
            captionPlacement: "bottom_left",
            safeMarginRatio: 0.08,
            reducedMotion: "prefer_cuts",
          },
          shots: [
            { eye: [m(15), m(-15), m(8)], target: [m(0), m(0), m(2)], caption: "Exterior view" },
            { eye: [m(3), m(-4), m(1.68)], target: [m(0), m(2), m(1.68)], travelSec: 4, caption: "Approach" },
          ],
          titleCards: [{ title: "Editorial Tour", subtitle: "Themed storyboard", durationSec: 2.5 }],
        });
      },
    });

    // Refused without views:flythrough-theme
    await expect(
      runScript(themedSave, {
        slice: sliceModel(emptyModel(), themedSave.manifest.reads, [], [VIEW_FLYTHROUGH_FEATURE]),
        values: {},
        scriptHash: "sha256:fly-theme-old",
      }),
    ).rejects.toThrow(/Presentation themes on flythroughs can't be saved yet/);

    // Accepted with both features and round-trips via rendering.flythroughs
    const both = [VIEW_FLYTHROUGH_FEATURE, VIEW_FLYTHROUGH_THEME_FEATURE];
    const out = await runScript(themedSave, {
      slice: sliceModel(emptyModel(), themedSave.manifest.reads, [], both),
      values: {},
      scriptHash: "sha256:fly-theme-ok",
    });
    const model = applyOutput(emptyModel(), out);
    const back = await runScript(read, {
      slice: sliceModel(model, read.manifest.reads, [], both),
      values: {},
      scriptHash: "sha256:fly-theme-read",
    });
    const list = back.report?.find((r) => r.label === "flythroughs")?.value as SavedFlythroughInfo[];
    expect(list).toHaveLength(1);
    expect(list[0]!.presentationTheme).toEqual({
      preset: "editorial_dark",
      titlePlacement: "bottom_left",
      captionPlacement: "bottom_left",
      safeMarginRatio: 0.08,
      reducedMotion: "prefer_cuts",
    });
  });

  it("rendering.presentationTemplate generates Arrival & Plan-to-Room storyboards without modifying building elements", async () => {
    const both = [ELEMENTS_CREATE_FEATURE, VIEW_FLYTHROUGH_FEATURE, VIEW_FLYTHROUGH_THEME_FEATURE];
    const buildHouse = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const lvl = building.level(ctx, { name: "Ground", elevation: m(0) });
        const rect = [{ x: m(0), y: m(0) }, { x: m(10), y: m(0) }, { x: m(10), y: m(8) }, { x: m(0), y: m(8) }];
        building.walls(ctx, { level: lvl, points: rect, closed: true, thickness: units.mm(250), height: m(3.2) });
        building.room(ctx, { level: lvl, number: "101", name: "Living Room", outline: [{ x: m(0.25), y: m(0.25) }, { x: m(9.75), y: m(0.25) }, { x: m(9.75), y: m(7.75) }, { x: m(0.25), y: m(7.75) }] });
      },
    });
    const houseOut = await runScript(buildHouse, { slice: sliceModel(emptyModel(), { all: true }, [], both), values: {}, scriptHash: "sha256:house" });
    const house = applyOutput(emptyModel(), houseOut);
    const nonViewBefore = canonicalJson(Object.values(house.elements).filter((e) => e.kind !== "view"));

    // 1. Draft mode (save: false) produces zero edits
    const draftScript = defineScript({
      kind: "report",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const draft = rendering.presentationTemplate(ctx, {
          template: "arrival",
          title: "House Preview",
          presentationTheme: { preset: "editorial_light" },
          save: false,
        });
        ctx.report("draft", draft);
      },
    });
    const draftOut = await runScript(draftScript, { slice: sliceModel(house, { all: true }, [], both), values: {}, scriptHash: "sha256:tpl-draft" });
    expect(draftOut.kind === "edits" ? draftOut.batches : []).toHaveLength(0);
    const draft = draftOut.report?.find((r) => r.label === "draft")?.value as PresentationTemplateInfo;
    expect(draft.saved).toBe(false);
    expect(draft.id).toBeUndefined();
    expect(draft.shots).toHaveLength(3);

    // 2. Save both templates without mutating native building elements
    const applyTemplates = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const arrival = rendering.presentationTemplate(ctx, {
          id: "tpl-arrival",
          template: "arrival",
          title: "House Arrival",
          presentationTheme: { preset: "editorial_dark" },
        });
        const plan = rendering.presentationTemplate(ctx, {
          id: "tpl-plan",
          template: "plan_to_room",
          roomName: "Living Room",
          presentationTheme: { preset: "blueprint_minimal" },
        });
        ctx.report("templates", { arrival, plan });
      },
    });
    const tplOut = await runScript(applyTemplates, { slice: sliceModel(house, { all: true }, [], both), values: {}, scriptHash: "sha256:tpl-save" });
    const after = applyOutput(house, tplOut);
    const nonViewAfter = canonicalJson(Object.values(after.elements).filter((e) => e.kind !== "view"));
    expect(nonViewAfter).toBe(nonViewBefore);

    const vArrival = after.elements["tpl-arrival"] as ViewElement;
    const vPlan = after.elements["tpl-plan"] as ViewElement;
    expect(vArrival.props?.flythrough?.presentationTheme).toEqual({ preset: "editorial_dark" });
    expect(vPlan.props?.flythrough?.presentationTheme).toEqual({ preset: "blueprint_minimal" });
    expect(vPlan.props?.flythrough?.shots).toHaveLength(3);

    // 3. Refuses partial slice
    const partialScript = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        rendering.presentationTemplate(ctx, { template: "arrival" });
      },
    });
    await expect(
      runScript(partialScript, { slice: sliceModel(house, partialScript.manifest.reads, [], both), values: {}, scriptHash: "sha256:tpl-partial" }),
    ).rejects.toThrow(/reads: \{ all: true \}/);
  });

  it("supports drawing_to_building and design_alternatives templates, reveal fields in saveFlythrough, and views:flythrough-reveal gating", async () => {
    const allFeatures = [
      ELEMENTS_CREATE_FEATURE,
      VIEW_FLYTHROUGH_FEATURE,
      VIEW_FLYTHROUGH_THEME_FEATURE,
      VIEW_FLYTHROUGH_REVEAL_FEATURE,
    ];
    const buildHouse = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const lvl = building.level(ctx, { name: "Ground", elevation: m(0) });
        const rect = [{ x: m(0), y: m(0) }, { x: m(10), y: m(0) }, { x: m(10), y: m(8) }, { x: m(0), y: m(8) }];
        building.walls(ctx, { level: lvl, points: rect, closed: true, thickness: units.mm(250), height: m(3.2) });
        building.room(ctx, { level: lvl, number: "101", name: "Living Room", outline: [{ x: m(0.25), y: m(0.25) }, { x: m(9.75), y: m(0.25) }, { x: m(9.75), y: m(7.75) }, { x: m(0.25), y: m(7.75) }] });
        rendering.realisticView(ctx, { id: "v-shared", name: "Living Perspective", eye: [m(1.5), m(1.5), m(1.68)], target: [m(8.5), m(6.5), m(1.6)] });
      },
    });
    const houseOut = await runScript(buildHouse, { slice: sliceModel(emptyModel(), { all: true }, [], allFeatures), values: {}, scriptHash: "sha256:house-s2" });
    const house = applyOutput(emptyModel(), houseOut);
    const nonViewBefore = canonicalJson(Object.values(house.elements).filter((e) => e.kind !== "view"));

    const applySlice2 = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const reveal = rendering.presentationTemplate(ctx, {
          id: "tpl-reveal",
          template: "drawing_to_building",
          cutMode: "section",
          title: "Section Reveal",
          presentationTheme: { preset: "blueprint_minimal" },
        });
        const alt = rendering.presentationTemplate(ctx, {
          id: "tpl-alt",
          template: "design_alternatives",
          title: "Partition Study",
          comparison: {
            before: { label: "Before — Open", branchName: "Main", revision: 10 },
            after: { label: "After — Study", branchName: "opt-study", revision: 12 },
            viewpointViewIds: ["v-shared"],
            changeSummary: "Acoustic partition",
          },
          presentationTheme: { preset: "editorial_light" },
        });
        ctx.report("slice2", { reveal, alt });
      },
    });

    // Refused when server lacks views:flythrough-reveal
    await expect(
      runScript(applySlice2, {
        slice: sliceModel(house, { all: true }, [], [ELEMENTS_CREATE_FEATURE, VIEW_FLYTHROUGH_FEATURE, VIEW_FLYTHROUGH_THEME_FEATURE]),
        values: {},
        scriptHash: "sha256:s2-old-server",
      }),
    ).rejects.toThrow(/reveal and state-comparison fields can't be saved yet/);

    // Accepted with views:flythrough-reveal and mutates zero native building elements
    const out = await runScript(applySlice2, { slice: sliceModel(house, { all: true }, [], allFeatures), values: {}, scriptHash: "sha256:s2-ok" });
    const after = applyOutput(house, out);
    expect(canonicalJson(Object.values(after.elements).filter((e) => e.kind !== "view"))).toBe(nonViewBefore);

    // Read back via rendering.flythroughs
    const back = await runScript(read, { slice: sliceModel(after, read.manifest.reads, [], allFeatures), values: {}, scriptHash: "sha256:s2-read" });
    const list = back.report?.find((r) => r.label === "flythroughs")?.value as SavedFlythroughInfo[];
    const revealInfo = list.find((f) => f.id === "tpl-reveal")!;
    const altInfo = list.find((f) => f.id === "tpl-alt")!;
    expect(revealInfo.shots).toHaveLength(4);
    expect(revealInfo.shots[0]!.visualStyle).toBe("hidden_line");
    expect(revealInfo.shots[0]!.cropBox3d).toBeDefined();
    expect(revealInfo.shots[3]!.visualStyle).toBe("realistic");
    expect(revealInfo.shots[3]!.finishReveal).toBe(1);
    expect(altInfo.shots).toHaveLength(2);
    expect(altInfo.shots[0]!.stateBadge).toMatchObject({ role: "before", label: "Before — Open", stateRef: "Main · Rev 10" });
    expect(altInfo.shots[1]!.stateBadge).toMatchObject({ role: "after", label: "After — Study", stateRef: "opt-study · Rev 12" });
    expect(altInfo.shots[0]!.eyeMm).toEqual(altInfo.shots[1]!.eyeMm);

    // Refuses missing comparison metadata & unknown keys in comparison / stateBadge
    const missingCmp = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        rendering.presentationTemplate(ctx, { template: "design_alternatives" });
      },
    });
    await expect(
      runScript(missingCmp, { slice: sliceModel(house, { all: true }, [], allFeatures), values: {}, scriptHash: "sha256:s2-missing-cmp" }),
    ).rejects.toThrow(/comparison\.before and comparison\.after/i);

    const badBadgeKey = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        rendering.saveFlythrough(ctx, {
          name: "Bad Badge",
          shots: [
            { eye: [m(5), m(-5), m(2)], target: [m(0), m(0), m(1)], stateBadge: { role: "before", label: "A", stateRef: "Rev 1", bogus: true } as never },
            { eye: [m(5), m(-5), m(2)], target: [m(0), m(0), m(1)], travelSec: 2 },
          ],
        });
      },
    });
    await expect(
      runScript(badBadgeKey, { slice: sliceModel(house, badBadgeKey.manifest.reads, [], allFeatures), values: {}, scriptHash: "sha256:s2-bad-badge" }),
    ).rejects.toThrow(/Unknown .*"bogus"/);
  });
});
