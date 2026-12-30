/**
 * @jest-environment node
 *
 * A branch can pin a discipline or turn on an add-on, and file work under what it brings. A merge lands the setup
 * first, and reads a landing that brings both with the setup on.
 *
 * Fails on the previous code: a branch-to-branch merge with both was always refused, a rebase warned about a problem
 * that wasn't there, and a merge into Main told people to add what the branch was already adding.
 */
import { DEFAULT_SETTINGS, DISCIPLINE_POINT, installModelSetupHost, landMergePart, mergeDependencies, planCommit, withUpgradePolicy, type BimElement, type Command, type DisciplineDef, type MergeApprovalRecord, type ModelSettings, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { bindModelPacks, contribute, definePack, PackSet, unbindModelPacks, type PackPin } from "@permitzip/bim-kernel/packs";
import { applyMerge, InMemoryBranchHost, InMemoryCommitStore, previewMerge, requireInstalledAddOns, Sequencer, sequencerLander, type ApprovalSnapshot, type MergeApprovalSource, type MergeSides, type ModelSetupGate } from "../src";
import { attach, avery, expectAnswer, settle, type Attached } from "./support/b8-branch-host";

const ELEVATORS: DisciplineDef = { id: "vt.elevators", label: "Elevators", display: { colour: "#0f766e" } };
const LOW_VOLTAGE: DisciplineDef = { id: "firm:low_voltage", label: "Low voltage", parent: "electrical", display: { colour: "#7c3aed" } };
const VT = definePack({ id: "vt", name: "Vertical transportation (test)", version: "1.0.0", kernel: "^1.5.0" }, [contribute(DISCIPLINE_POINT, [ELEVATORS])]);
let uninstall: () => void = () => undefined;
beforeAll(() => {
  uninstall = installModelSetupHost(() => [VT], { resolveSettingsPins: true });
});
afterAll(() => uninstall());
const bound: string[] = [];
/** The add-on on for this model without a switch record, as a host opens an older model that holds it in its settings. */
const openWithAddon = (modelId: string) => {
  bindModelPacks(modelId, PackSet.create([VT]));
  bound.push(modelId);
};
afterEach(() => {
  for (const id of bound.splice(0)) unbindModelPacks(id);
});

const LEAD = { ref: avery.id, label: "Avery" };
const who = { userId: avery.id, token: "t", canEdit: true };
const pin: Command = { type: "pin_firm_discipline", discipline: LOW_VOLTAGE };
const switchOn: Command = { type: "set_model_addon", packId: "vt", version: "1.0.0", on: true };
const view = (viewId: string, discipline: string): Command => ({ type: "create_view", viewId, name: `Plan ${viewId}`, viewType: "floor_plan", props: { level: "L1", scale: 48, discipline } });

async function project(branches: number, before: readonly Command[] = [], settings: ModelSettings = DEFAULT_SETTINGS, modelSetupGate?: ModelSetupGate) {
  let sidesNow: (() => Promise<MergeSides>) | undefined;
  const empty: ModelState = { modelId: "site-1", revision: 0 as Revision, elements: {}, connections: [], settings };
  const host = await InMemoryBranchHost.start(empty, {}, (session) => {
    sidesNow = session.sides;
    return async (msg) => ({ type: "merge_refused", requestId: msg.requestId, message: "unused" });
  }, modelSetupGate ? { modelSetupGate } : {});
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  const send = async (to: Attached, ...commands: readonly Command[]) => {
    for (const command of commands) {
      expect(to.client.submit(command)).toMatchObject({ ok: true });
      await settle();
      expect(to.outcomes.at(-1)).toMatchObject({ status: "committed" });
    }
  };
  await send(main, { type: "create_level", levelId: "lvl-1", name: "L1", elevationMm: 0 }, ...before);
  const lines: { readonly id: string; readonly modelId: string; readonly at: Attached }[] = [];
  for (let i = 0; i < branches; i++) {
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: `Option ${i + 1}` }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    lines.push({ id: branch.branchId, modelId: branch.modelId, at: attach(served.hub, avery, `branch-${i}`, { modelId: branch.modelId }) });
    await settle();
  }
  return { host, main, lines, send, sides: async () => {
    if (!sidesNow) throw new Error("no merge session");
    return sidesNow();
  } };
}

async function mergeToMain(edits: readonly Command[], unapproved: readonly string[] = [], before: readonly Command[] = [], branchPacks?: readonly PackPin[], settings?: ModelSettings) {
  const p = await project(1, before, settings);
  const [line] = p.lines;
  if (!line) throw new Error("no branch");
  if (branchPacks) openWithAddon(line.modelId);
  await p.send(line.at, ...edits);
  const read = await p.sides();
  // No command writes add-ons into the settings now; models saved before the switch was a record still hold them there.
  const sides = branchPacks ? { ...read, branchHead: { ...read.branchHead, settings: { ...read.branchHead.settings, packs: branchPacks } } } : read;
  const approvals: MergeApprovalRecord[] = [];
  const snapshot = (): ApprovalSnapshot => ({ responsibilities: [], approvals, leads: [LEAD], rules: {} });
  const source: MergeApprovalSource = {
    responsibilitiesFor: async () => snapshot(),
    proposalFor: async () => ({ ...snapshot(), proposal: { id: "p", baseModelId: "site-1", branchId: line.id, status: "open", proposedBy: avery.id } }),
  };
  const preview = await previewMerge(sides, source, who);
  if (!preview.ok) throw new Error(preview.message);
  for (const part of preview.preview.parts) {
    if (unapproved.includes(part.discipline)) continue;
    approvals.push({ responsibilityId: null, approverRef: LEAD.ref, approverLabel: LEAD.label, decision: "approved", seenBranchHead: preview.preview.branchHead, decidedAt: "2026-11-01T06:00:00Z", deltaDigest: part.deltaDigest });
  }
  const out = await applyMerge(sides, source, sequencerLander({ sequencer: p.host.main.sequencer, actor: avery, branchModelId: line.modelId }), who, "p");
  if (!out.ok) throw new Error(out.message);
  return { parts: preview.preview.parts.map((x) => [x.discipline, x.elementIds]), landed: out.landed.map((x) => x.discipline), waiting: out.waiting, allLanded: out.allLanded, head: await p.host.main.store.head() };
}

describe.each([
  ["a discipline the branch pins", pin, "firm:low_voltage", "Low voltage", "setup-discipline:firm:low_voltage", "Low voltage discipline"],
  ["an add-on the branch turns on", switchOn, "vt.elevators", "Elevators", "setup-addon:vt", "vt add-on"],
] as const)("work filed under %s", (_what, setup, discipline, label, setupId, setupName) => {
  it("waits for the setup's approval, and says so", async () => {
    const out = await mergeToMain([setup, view("v", discipline)], ["architecture"]);
    expect(out.landed).toEqual([]);
    expect(out.waiting.find((w) => w.discipline === discipline)?.words).toBe(`${label} can't land alone: Plan v depends on ${setupName} in Architecture, which is still waiting.`);
  });

  it("lands after the setup, whichever the branch touched first", async () => {
    // The view is on the branch before its discipline is, so its part comes first.
    const move: Command = { type: "set_view_properties", viewId: "v", props: { discipline } };
    const out = await mergeToMain([view("v", "electrical"), setup, move]);
    expect(out.parts.map(([d]) => d)).toEqual([discipline, "architecture"]);
    expect(out).toMatchObject({ allLanded: true, waiting: [], landed: ["architecture", discipline] });
    expect(out.head.elements.v?.partition?.discipline).toBe(discipline);
  });

  it("lands alone when Main already has the setup and the branch only changes it", async () => {
    const change: Command = setup.type === "pin_firm_discipline" ? { ...setup, discipline: { ...LOW_VOLTAGE, label: "Data" } } : { type: "create_level", levelId: "lvl-9", name: "L9", elevationMm: 9000 };
    const out = await mergeToMain([change, view("v", discipline)], ["architecture"], [setup]);
    expect(out.landed).toEqual([discipline]);
  });

  it("merges into another branch, and rebases without a warning", async () => {
    const p = await project(2);
    const [a, b] = p.lines;
    if (!a || !b) throw new Error("no branches");
    await p.send(a.at, setup, view("v", discipline));
    const ask = { type: "branch_merge_into", source: a.id, target: b.id } as const;
    const preview = expectAnswer(await p.main.client.request({ ...ask, preview: true }), "branch_merge_into_result");
    const merged = expectAnswer(await p.main.client.request({ ...ask, summary: "Setup", expect: { sourceHead: preview.sourceHead, targetHead: preview.targetHead } }), "branch_merge_into_result");
    expect([...merged.creates].sort()).toEqual([setupId, "v"]);
    await settle();
    // The target now has the discipline: more work can be filed under it.
    await p.send(b.at, view("v2", discipline));

    await p.send(p.main, { type: "create_level", levelId: "lvl-2", name: "L2", elevationMm: 3000 });
    const rebased = expectAnswer(await a.at.client.request({ type: "branch_rebase", resolutions: [] }), "branch_rebase_result");
    expect(rebased).toMatchObject({ status: "rebased", conflicts: [] });
    expect(rebased.warnings ?? []).toEqual([]);
  });
});

it("a record of an add-on's own kind waits for the switch that turns that add-on on, not for one that turns it off", () => {
  const record = (id: string, fields: object) => ({ id, version: 1, authoredRev: {}, partition: { level: "*", zone: "*", discipline: "architecture" }, ...fields }) as unknown as BimElement;
  const wall = record("cw", { kind: "vt.shaft_wall" });
  const addon = (on: boolean) => record("setup-addon:vt", { kind: "organization", entry: { type: "addon", packId: "vt", version: "1.0.0", on } });
  const needs = (on: boolean, target: BimElement | null) =>
    mergeDependencies(new Map([[wall.id, wall], [addon(on).id, addon(on)]]), { connectionsOf: () => [], targetOf: (id) => (target?.id === id ? target : null) }).get(wall.id);
  expect(needs(true, null)).toEqual(["setup-addon:vt"]);
  expect(needs(true, addon(false))).toEqual(["setup-addon:vt"]);
  expect(needs(true, addon(true))).toBeUndefined();
  expect(needs(false, addon(true))).toBeUndefined();
});

describe("work filed under an add-on the branch's model settings turn on", () => {
  const pins = [{ id: "vt", version: "1.0.0" }];

  const switchOff: Command = { ...switchOn, on: false };
  const legacy = { ...DEFAULT_SETTINGS, packs: pins };

  it("lands a plan under Main's existing settings pin while the redundant switch waits", async () => {
    const out = await mergeToMain([switchOff, switchOn, view("v", "vt.elevators")], ["architecture"], [], undefined, legacy);
    expect(out.landed).toEqual(["vt.elevators"]);
    expect(out.head.elements.v?.partition?.discipline).toBe("vt.elevators");
    expect(out.head.elements["setup-addon:vt"]).toBeUndefined();
    expect(out.waiting.map((w) => w.discipline)).toEqual(["architecture"]);
  });

  it("respects Main's off switch over its older settings pin until approved", async () => {
    const out = await mergeToMain([switchOn, view("v", "vt.elevators")], ["architecture"], [switchOff], undefined, legacy);
    expect(out.landed).toEqual([]);
    expect(out.head.elements.v).toBeUndefined();
    expect(out.waiting.find((w) => w.discipline === "vt.elevators")?.words).toContain("depends on vt add-on");
  });

  it("lands after the settings", async () => {
    const out = await mergeToMain([view("v", "vt.elevators")], [], [], pins);
    expect(out).toMatchObject({ allLanded: true, landed: ["model_settings", "vt.elevators"] });
  });

  it("waits for the settings' approval, and says so", async () => {
    const out = await mergeToMain([view("v", "vt.elevators")], ["model_settings"], [], pins);
    expect(out.landed).toEqual([]);
    expect(out.waiting.find((w) => w.discipline === "vt.elevators")?.words).toBe("Elevators can't land alone: Plan v depends on Model settings in Model settings, which is still waiting.");
  });

  it("lands with the settings in one go, as a branch-to-branch merge does", async () => {
    const p = await project(1);
    const [line] = p.lines;
    if (!line) throw new Error("no branch");
    openWithAddon(line.modelId);
    await p.send(line.at, view("v", "vt.elevators"));
    const main = await p.host.main.store.head();
    const record = (await p.sides()).branchHead.elements.v;
    if (!record) throw new Error("no view");
    const land = (settings?: ModelSettings) => withUpgradePolicy(() => true, () => landMergePart(main, [{ elementId: record.id, record }], undefined, settings));
    const landed = land({ ...main.settings, packs: pins });
    expect(landed.ok ? landed.model.elements.v?.partition?.discipline : landed.error.message).toBe("vt.elevators");
    expect(() => land()).toThrow(/comes from the vt add-on/);
  });
});

it("refuses an undo that would expose an unavailable settings pin before publishing it", async () => {
  const modelId = "restore-add-on";
  const settings = { ...DEFAULT_SETTINGS, packs: [{ id: "vt", version: "1.0.0" }] };
  const empty: ModelState = { modelId, revision: 0 as Revision, elements: {}, connections: [], settings };
  const turnOff = withUpgradePolicy(() => true, () => planCommit(empty, [], {
    idempotencyKey: "vt-switch-off", baseRevision: empty.revision, actor: avery,
    command: { type: "set_model_addon", packId: "vt", version: "1.0.0", on: false },
  }));
  if (!turnOff.ok) throw new Error(turnOff.error.message);
  const edit = { idempotencyKey: "vt-undo", baseRevision: turnOff.model.revision, actor: avery,
    command: { type: "undo" as const, revision: turnOff.model.revision } };
  const serve = async () => {
    const sequencer = await Sequencer.start(new InMemoryCommitStore(turnOff.model, [turnOff.changeset]));
    sequencer.setUpgradePolicy(() => true);
    return sequencer;
  };
  const unavailable = requireInstalledAddOns([]);
  expect(unavailable(turnOff.model)).toBeNull();
  const strict = await serve();
  strict.setModelSetupGate(unavailable);
  const published = jest.fn();
  strict.onCommit(published);
  const undo = await strict.submit(edit);
  expect(undo).toMatchObject({ status: "rejected", error: { code: "undo_refused", message: expect.stringContaining("vt 1.0.0") } });
  expect(published).not.toHaveBeenCalled();
  expect(await strict.head()).toEqual(turnOff.model);
  const installed = await serve();
  installed.setModelSetupGate(requireInstalledAddOns([VT]));
  expect(await installed.submit(edit)).toMatchObject({ status: "committed" });
  const open = await serve();
  expect(await open.submit(edit)).toMatchObject({ status: "committed" });
});

it("leaves a copy on its old base when the parent gained an add-on unavailable to that copy", async () => {
  const requireHere = requireInstalledAddOns([]);
  const p = await project(1, [], DEFAULT_SETTINGS, (model) => model.modelId === "site-1" ? null : requireHere(model));
  const [line] = p.lines;
  if (!line) throw new Error("no branch");
  const copy = await p.host.open(line.modelId);
  if (!copy) throw new Error("branch not served");
  const before = await copy.sequencer.head();
  await p.send(p.main, switchOn);
  const answer = expectAnswer(await line.at.client.request({ type: "branch_rebase", resolutions: [] }), "request_refused");
  expect(answer.reason).toContain("vt 1.0.0");
  expect(await copy.sequencer.head()).toEqual(before);
});
