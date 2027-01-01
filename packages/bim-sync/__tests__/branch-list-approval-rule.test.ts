/**
 * @jest-environment node
 *
 * The branch list says whether agents' edits ask first where the reader is, so
 * the branch menu can show it on a branch, where Main's settings aren't loaded.
 * It is only for reading, and says nothing rather than guess.
 */
import { BranchService, InMemoryBranchRegistry, type BranchCaller, type InMemoryBranchHost, type PrincipalLineage } from "../src";
import { attach, avery, expectAnswer, jordan, settle, startHost, type Attached } from "./support/b8-branch-host";

const ruleOn = async (at: Attached) => expectAnswer(await at.client.request({ type: "branch_list" }), "branches").approvals;

async function branchOf(host: InMemoryBranchHost, main: Attached, name: string, from?: string): Promise<{ readonly at: Attached; readonly id: string }> {
  const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name, ...(from ? { from } : {}) }), "branch_saved");
  const served = await host.open(branch.modelId);
  if (!served) throw new Error("branch not served");
  const at = attach(served.hub, jordan, name, { modelId: branch.modelId });
  await settle();
  return { at, id: branch.branchId };
}

it("says Main's rule as it is now on Main, on a branch and on a branch of that branch", async () => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main-avery", { modelId: "site-1" });
  await settle();
  const roof = await branchOf(host, main, "Roof");
  const vents = await branchOf(host, main, "Vents", roof.id);
  const all = () => Promise.all([main, roof.at, vents.at].map(ruleOn));
  expect(await all()).toEqual(["each_step", "each_step", "each_step"]);
  main.client.submit({ type: "set_branch_approvals", approvals: "none", expected: "each_step" });
  await settle();
  // The branches keep the settings they started with. What counts is Main's.
  expect(await all()).toEqual(["none", "none", "none"]);
  main.client.submit({ type: "set_branch_approvals", approvals: "none_including_merges", expected: "none" });
  await settle();
  expect(await all()).toEqual(["none_including_merges", "none_including_merges", "none_including_merges"]);
  main.client.submit({ type: "set_branch_approvals", approvals: "each_step", expected: "none_including_merges" });
  await settle();
  expect(await all()).toEqual(["each_step", "each_step", "each_step"]);
});

describe("where it can't simply repeat the rule", () => {
  const allowed = { settings: { branchApprovals: "none_including_merges" } } as unknown as Awaited<ReturnType<NonNullable<ConstructorParameters<typeof BranchService>[0]["mainHead"]>>>;
  const history = { headRevision: async () => 1, elementsAt: async () => ({}), changesBetween: async () => [] };
  const reads = (readable: (id: string) => boolean): PrincipalLineage => ({ lineageId: "main", rights: new Map(),
    rightsOf: ((chain: readonly { readonly lineage: { readonly id: string } }[]) => new Map(chain.filter((r) => readable(r.lineage.id)).map((r) => [r.lineage.id, new Set(["read"])]))) as PrincipalLineage["rightsOf"] });
  async function rule(mainHead: (() => Promise<typeof allowed>) | undefined, { role = "proposal", lineage }: { readonly role?: "proposal" | "private_option" | "shop"; readonly lineage?: BranchCaller["lineage"] } = {}) {
    const registry = new InMemoryBranchRegistry();
    const [root] = await registry.rows("site-1");
    const row = await registry.createCopy({ baseModelId: "site-1", editScope: "named", lineage: { ...root!.lineage, name: "Copy", role, returnPolicy: "merge", parent: { lineageId: root!.lineage.id, revision: 1 as never }, state: "open" } });
    const branch = await registry.get(`site-1~${row.lineage.id}`);
    const service = new BranchService({ modelId: branch!.modelId, registry, history, branch, ...(mainHead ? { mainHead } : {}) });
    const answer = await service.handle({ type: "branch_list", requestId: "l" }, { actorId: "u", canWrite: false, ...(lineage ? { lineage } : {}) });
    if (answer.type !== "branches") throw new Error(JSON.stringify(answer));
    return answer.approvals;
  }

  it("says the rule to somebody who only reads", async () => {
    expect(await rule(async () => allowed, { lineage: reads(() => true) })).toBe("none_including_merges");
  });

  it.each(["private_option", "shop"] as const)("a %s copy always asks, and says that much without reading Main", async (role) => {
    const main = jest.fn(async () => allowed);
    expect(await rule(main, { role })).toBe("each_step");
    expect(await rule(main, { role, lineage: reads((id) => id !== "main") })).toBe("each_step");
    expect(main).not.toHaveBeenCalled();
  });

  it("says nothing when Main can't be read, when this person may not read it, and on a host that can't tell", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await rule(async () => { throw new Error("down"); })).toBeUndefined();
    expect(quiet).toHaveBeenCalledWith(expect.stringContaining("approval rule failed"), expect.anything());
    quiet.mockRestore();
    expect(await rule(async () => allowed, { lineage: reads((id) => id !== "main") })).toBeUndefined();
    expect(await rule(undefined)).toBeUndefined();
  });
});
