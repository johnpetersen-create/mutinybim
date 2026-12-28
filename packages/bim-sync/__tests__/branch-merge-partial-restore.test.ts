/** @jest-environment node */
import { attach, avery, expectAnswer, settle, startHost, type Attached } from "./support/b8-branch-host";

async function edit(copy: Attached, command: Parameters<Attached["client"]["submit"]>[0]) {
  const index = copy.outcomes.length;
  copy.client.submit(command);
  await settle();
  expect(copy.outcomes[index]?.status).toBe("committed");
}

// Main moves and the source is rebased after the target puts one field back.
it.each([0, 1, 2])("asks before undoing one field the target restored (%i source edits after the rebase)", async (extra) => {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
  await edit(main, { type: "create_level", levelId: "plant", name: "Original", elevationMm: 1000 });
  const sibling = async (name: string) => {
    const { branch } = expectAnswer(await main.client.request({ type: "branch_create", name }), "branch_saved");
    const served = await host.open(branch.modelId);
    if (!served) throw new Error("Branch did not open");
    const copy = attach(served.hub, avery, name, { modelId: branch.modelId });
    await settle();
    return { ...copy, branch, store: served.store };
  };
  const source = await sibling("Study");
  const target = await sibling("Coordination");
  const request = { type: "branch_merge_into", source: source.branch.branchId, target: target.branch.branchId } as const;
  await edit(source, { type: "update_level", levelId: "plant", name: "Plant" });
  await edit(source, { type: "update_level", levelId: "plant", elevationMm: 4000 });
  expect(expectAnswer(await main.client.request(request), "branch_merge_into_result").status).toBe("merged");
  expect((await target.store.head()).elements["plant"]).toMatchObject({ name: "Plant", elevationMm: 4000 });
  await edit(target, { type: "update_level", levelId: "plant", elevationMm: 1000 });
  await edit(main, { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 20000 });
  expect(expectAnswer(await source.client.request({ type: "branch_rebase" }), "branch_rebase_result").status).toBe("rebased");
  await settle();
  for (let i = 0; i < extra; i++) await edit(source, { type: "create_level", levelId: `x${i}`, name: `X${i}`, elevationMm: 30000 + i * 3000 });
  const answer = expectAnswer(await main.client.request(request), "branch_merge_into_result");
  const height = ((await target.store.head()).elements["plant"] as { elevationMm: number }).elevationMm;
  expect(height).toBe(1000);
  expect(answer.status).toBe("conflict");
  expect(answer.conflicts.map((c) => c.elementId)).toEqual(["plant"]);
});
