/**
 * @jest-environment node
 *
 * Picking records into another branch, keeping part of a proposal and accepting records back each try the landing
 * first. They try it as the real one runs: with what the receiving server can store, and with a refusal's own words.
 *
 * Fails on the previous code: a picked plan under a newer discipline was always refused, and every refusal here ended
 * as "The model server couldn't do that just now".
 */
import { DEFAULT_SETTINGS, DISCIPLINE_POINT, installModelSetupHost, partialApplyPlan, withUpgradePolicy, type Command, type DisciplineDef, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { acceptBack, forkLineage, lineageLookup, rootLineageOf } from "@permitzip/bim-kernel/lineages";
import { contribute, definePack } from "@permitzip/bim-kernel/packs";
import { InMemoryBranchHost } from "../src";
import { attach, avery, expectAnswer, settle, type Attached } from "./support/b8-branch-host";

const ELEVATORS: DisciplineDef = { id: "vt.elevators", label: "Elevators", display: { colour: "#0f766e" } };
const LOW_VOLTAGE: DisciplineDef = { id: "firm:low_voltage", label: "Low voltage", parent: "electrical", display: { colour: "#7c3aed" } };
const VT = definePack({ id: "vt", name: "Vertical transportation (test)", version: "1.0.0", kernel: "^1.5.0" }, [contribute(DISCIPLINE_POINT, [ELEVATORS])]);
let uninstall: () => void = () => undefined;
beforeAll(() => {
  uninstall = installModelSetupHost(() => [VT], { resolveSettingsPins: true });
});
afterAll(() => uninstall());

const addon = (on: boolean): Command => ({ type: "set_model_addon", packId: "vt", version: "1.0.0", on });
const plan = (discipline: string): Command => ({ type: "create_view", viewId: "v", name: "Plan v", viewType: "floor_plan", props: { level: "L1", scale: 48, discipline } });

/** Main with a setup in place, and two branches from it. */
async function project(setup: Command) {
  const empty: ModelState = { modelId: "site-1", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(empty);
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  const send = async (to: Attached, ...commands: readonly Command[]) => {
    for (const command of commands) {
      expect(to.client.submit(command)).toMatchObject({ ok: true });
      await settle();
      expect(to.outcomes.at(-1)).toMatchObject({ status: "committed" });
    }
  };
  await send(main, { type: "create_level", levelId: "lvl-1", name: "L1", elevationMm: 0 }, setup);
  const fork = async (name: string) => {
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("branch not served");
    const at = attach(served.hub, avery, name, { modelId: branch.modelId });
    await settle();
    return { id: branch.branchId, at, served };
  };
  const source = await fork("Source");
  const target = await fork("Target");
  const pick = (extra: object) => main.client.request({ type: "branch_merge_into", source: source.id, target: target.id, includeIds: ["v"], ...extra });
  return { main, send, source, target, pick };
}

describe("picking one record into another branch", () => {
  it.each([
    ["an add-on's discipline", addon(true), "vt.elevators"],
    ["a discipline pinned to the model", { type: "pin_firm_discipline", discipline: LOW_VOLTAGE } satisfies Command, "firm:low_voltage"],
  ] as const)("lands a plan filed under %s", async (_what, setup, discipline) => {
    const p = await project(setup);
    await p.send(p.source.at, plan(discipline));
    const preview = expectAnswer(await p.pick({ preview: true }), "branch_merge_into_result");
    expect(preview).toMatchObject({ status: "preview", creates: ["v"] });
    const merged = expectAnswer(await p.pick({ summary: "Plan", expect: { sourceHead: preview.sourceHead, targetHead: preview.targetHead } }), "branch_merge_into_result");
    expect(merged.status).toBe("merged");
    expect((await p.target.served.store.head()).elements.v?.partition?.discipline).toBe(discipline);
  });

  it("says why when the target's server can't store it, as the landing would", async () => {
    const p = await project(addon(true));
    await p.send(p.source.at, plan("vt.elevators"));
    p.target.served.sequencer.setUpgradePolicy(() => false);
    expect(await p.pick({ preview: true })).toMatchObject({ type: "request_refused", reason: expect.stringMatching(/^The selected changes cannot land together\. This can't be saved under Elevators yet: the model server/) });
  });

  it("says why when the target has turned the add-on off", async () => {
    const p = await project(addon(true));
    await p.send(p.source.at, plan("vt.elevators"));
    await p.send(p.target.at, addon(false));
    expect(await p.pick({ preview: true })).toMatchObject({ type: "request_refused", reason: expect.stringContaining("comes from the vt add-on") });
  });
});

describe("keeping part of a proposal, and accepting records back", () => {
  /** A plan drawn on the source, tried on what the target branch holds now. */
  async function tried(targetSwitch?: Command) {
    const p = await project(addon(true));
    const base = await p.target.served.store.head();
    await p.send(p.source.at, plan("vt.elevators"));
    if (targetSwitch) await p.send(p.target.at, targetSwitch);
    const [child, target] = [await p.source.served.store.head(), await p.target.served.store.head()];
    const [sourceChanges, targetChanges] = [await p.source.served.store.changesSince(base.revision), await p.target.served.store.changesSince(base.revision)];
    const drawn = child.elements.v;
    if (!drawn) throw new Error("no plan");
    const created = { createdBy: { provider: "unsigned", subject: avery.id, kind: "person" } as const, createdAt: "2026-01-01T00:00:00Z" };
    const parent = rootLineageOf({ name: "Design", ...created });
    const copy = forkLineage({ id: p.source.id, parent, revision: base.revision, parentHead: target.revision, role: "proposal", name: "Source", ...created });
    const allow = <T,>(fn: () => T): T => withUpgradePolicy(() => true, fn);
    return {
      kept: allow(() => partialApplyPlan({ before: target, after: { ...target, elements: { ...target.elements, v: drawn } }, keep: ["v"] })),
      accepted: allow(() => acceptBack({
        lookup: lineageLookup([parent, copy]),
        child: { lineageId: copy.id, head: child, changes: sourceChanges },
        target: { lineageId: parent.id, head: target, changes: targetChanges },
        recordIds: ["v"],
      })),
    };
  }

  it("read the plan with the add-ons the receiving model has on", async () => {
    const { kept, accepted } = await tried();
    expect(kept).toMatchObject({ ok: true, kept: ["v"] });
    expect(accepted).toMatchObject({ ok: true, landing: { ok: true, changedIds: ["v"] } });
  });

  it("say why when the receiving model has the add-on off", async () => {
    const { kept, accepted } = await tried(addon(false));
    expect(kept).toMatchObject({ ok: false, problem: expect.stringMatching(/^The kept changes can't be applied on their own: .*comes from the vt add-on/) });
    expect(accepted).toMatchObject({ ok: true, landing: { ok: false, error: { message: expect.stringContaining("comes from the vt add-on") } } });
  });
});
