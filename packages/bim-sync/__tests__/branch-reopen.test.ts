/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { InMemoryBranchHost, InMemoryBranchRegistry, BranchService, storeHistory } from "../src";
import { attach, expectAnswer, jordan, avery, settle, startHost } from "./support/b8-branch-host";
import { admit, BASE, gc, outsider, sam, startCopies, expectLineage } from "./support/w11-copies";

test("reopening on Main preserves history, restores the original fork pin and reaches connected editors", async () => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main", { modelId: BASE });
  await main.admission;
  expect(main.client.branchReopenAvailable()).toBe(true);
  const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name: "Power study" }), "branch_saved");
  const served = await host.open(branch.modelId);
  if (!served) throw new Error("Missing study");
  const editor = attach(served.hub, jordan, "study", { modelId: branch.modelId });
  await editor.admission;
  expect(editor.client.branchReopenAvailable()).toBe(false);
  editor.client.submit({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 305 });
  await settle();
  const before = await served.store.head();
  expect(before.revision).toBe(branch.baseRevision + 1);
  const { branchId } = branch;
  expectAnswer(await main.client.request({ type: "branch_close", branchId }), "branch_saved");
  expect(host.registry.pinnedRevisions(BASE)).toEqual([]);
  expect(editor.client.branch()?.state).toBe("closed");
  const reopen = { type: "branch_reopen", branchId } as const;
  expectAnswer(await editor.client.request(reopen), "request_refused");
  expect(expectAnswer(await main.client.request(reopen), "branch_saved").branch).toEqual(branch);
  expect(host.registry.pinnedRevisions(BASE)).toEqual([branch.baseRevision]);
  expect(editor.client.branch()?.state).toBe("open");
  expect(await served.store.head()).toEqual(before);
  expectAnswer(await main.client.request(reopen), "request_refused");
  const mainHead = await host.main.store.head();
  const restarted = await InMemoryBranchHost.start(mainHead, {}, null, {}, await host.snapshot());
  expect(await restarted.registry.get(branch.modelId)).toEqual(branch);
  expect(await (await restarted.open(branch.modelId))?.store.head()).toEqual(before);
  editor.client.submit({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 311 });
  await settle();
  expect(editor.outcomes.map(o => o.status)).toEqual(["committed", "committed"]);
  expect(await host.main.store.head()).toEqual(mainHead);
});

test.each(["closed", "merged"])("fork of a %s parent retains the pin on the original parent", async state => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main", { modelId: BASE });
  await main.admission;
  const parent = expectAnswer(await main.client.request({ type: "branch_create", name: "North" }), "branch_saved").branch;
  const child = expectAnswer(await main.client.request({ type: "branch_create", name: "Revision", from: parent.branchId }), "branch_saved").branch;
  await host.registry.close(child.modelId);
  const reopen = (branchId: string) => main.client.request({ type: "branch_reopen", branchId });
  if (state === "merged") {
    await host.registry.markMerged(parent.modelId);
    expectAnswer(await reopen(parent.branchId), "request_refused");
  } else {
    await host.registry.close(parent.modelId);
    expect(expectAnswer(await reopen(child.branchId), "request_refused").reason).toMatch(/parent branch first/);
    expectAnswer(await reopen(parent.branchId), "branch_saved");
  }
  expect(expectAnswer(await reopen(child.branchId), "branch_saved").branch).toEqual(child);
  expect(host.registry.pinnedRevisions(parent.modelId)).toEqual([child.baseRevision]);
  expect(host.registry.stateOf(parent.modelId)).toBe(state === "merged" ? "merged" : "open");
});

test("readers, unrelated users, recycled names, and non-proposal copies cannot reopen", async () => {
  const env = await startCopies();
  const editor = await admit(env, avery, BASE);
  const viewer = await admit(env, sam, BASE);
  await expect(admit(env, outsider, BASE)).rejects.toThrow();
  const made = expectAnswer(await editor.client.request({ type: "branch_create", name: "Revision B" }), "branch_saved").branch;
  const reopen = { type: "branch_reopen", branchId: made.branchId } as const;
  await env.host.registry.close(made.modelId);
  expectAnswer(await viewer.client.request(reopen), "request_refused");
  expectAnswer(await editor.client.request(reopen), "branch_saved");
  await env.host.registry.close(made.modelId);
  expectAnswer(await editor.client.request({ type: "branch_create", name: made.name.toUpperCase() }), "branch_saved");
  expect(expectAnswer(await editor.client.request(reopen), "request_refused").reason).toMatch(/already has this name/);
  expect(env.host.registry.stateOf(made.modelId)).toBe("closed");
  const gcMain = await admit(env, gc, BASE);
  const shop = expectLineage(await gcMain.ask({ type: "lineage_create", role: "shop", name: "Shop" }), "lineage_saved").lineage;
  await env.host.registry.close(BASE + "~" + shop.id);
  expectAnswer(await editor.client.request({ type: "branch_reopen", branchId: shop.id }), "request_refused");
});

test("a failed save or lost edit rights leaves the branch closed and unpinned", async () => {
  const host = await startHost();
  const made = await host.registry.create({ baseModelId: BASE, name: "Pending", baseRevision: 0, createdBy: avery.id });
  await host.registry.close(made.modelId);
  const save = jest.fn(async () => { throw new Error("storage unavailable"); });
  const registry = new InMemoryBranchRegistry(undefined, host.registry.snapshot(), save);
  const changed = jest.fn();
  registry.onChange(changed);
  const service = new BranchService({ modelId: BASE, registry, history: storeHistory(host.main.store) });
  const response = await service.handle({ type: "branch_reopen", requestId: "reopen", branchId: made.branchId }, {
    actorId: avery.id, canWrite: true, current: () => ({ actorId: avery.id, canWrite: false }),
  });
  expect(response.type).toBe("request_refused");
  expect(save).not.toHaveBeenCalled();
  await expect(registry.reopen(made.modelId, () => {})).rejects.toThrow("storage unavailable");
  expect(changed).not.toHaveBeenCalled();
  expect(registry.stateOf(made.modelId)).toBe("closed");
  expect(registry.pinnedRevisions(BASE)).toEqual([]);
});

test("a replaced parent history cannot reopen a child at a recycled revision after restart", async () => {
  const registry = new InMemoryBranchRegistry();
  const project = { baseModelId: BASE, createdBy: avery.id };
  const parent = await registry.create({ ...project, name: "Parent", baseRevision: 2 });
  const child = await registry.createChild({ ...project, parent, name: "Child", baseRevision: 6 });
  await registry.close(child.modelId);
  await registry.rebase(parent.modelId, 6);
  const restarted = new InMemoryBranchRegistry(undefined, registry.snapshot());
  await expect(restarted.reopen(child.modelId, () => {})).rejects.toThrow(/replaced.*fork history/);
  expect(restarted.stateOf(child.modelId)).toBe("closed");
  expect(restarted.pinnedRevisions(parent.modelId)).toEqual([]);
});
