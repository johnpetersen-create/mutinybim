/** @jest-environment node */
import { MERGE_INTO_STALE } from "../src";
import { attach, avery, expectAnswer, settle, startHost, type Attached } from "./support/b8-branch-host";

async function edit(copy: Attached, command: Parameters<Attached["client"]["submit"]>[0]) {
  const index = copy.outcomes.length;
  copy.client.submit(command);
  await settle();
  expect(copy.outcomes[index]?.status).toBe("committed");
}

async function rebasedSiblings() {
  const host = await startHost();
  const main = attach(host.main.hub, avery, "main", { modelId: "site-1" });
  await settle();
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
  for (const elevationMm of [4000, 8000, 12000]) {
    await edit(source, { type: "create_level", levelId: "floor-" + elevationMm, name: "Floor " + elevationMm, elevationMm });
  }
  const first = expectAnswer(await main.client.request(request), "branch_merge_into_result");
  expect(first.status).toBe("merged");
  await edit(main, { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 20000 });
  const inherited = expectAnswer(await source.client.request({ type: "version_save", name: "At fork", revision: source.branch.baseRevision }), "version_saved");
  const prior = expectAnswer(await source.client.request({ type: "version_save", name: "Prior history" }), "version_saved");
  const next = expectAnswer(await source.client.request({ type: "branch_rebase" }), "branch_rebase_result");
  expect(next.status).toBe("rebased");
  const after = expectAnswer(await source.client.request({ type: "version_list" }), "versions");
  expect(after.versions).toContainEqual(inherited.version);
  expect(after.versions.map(v => v.versionId)).not.toContain(prior.version.versionId);
  expect(next.branchHead).toBe(first.sourceHead - 1);
  await settle();
  return { main, source, target, request, first };
}

it("previews from the shared fork when rebase shortened the source, then records the new line", async () => {
  const { main, source, target, request, first } = await rebasedSiblings();
  const before = await target.store.head();
  const preview = expectAnswer(await main.client.request({ ...request, preview: true }), "branch_merge_into_result");
  expect(preview).toMatchObject({
    status: "preview", sourceHead: first.sourceHead - 1, targetHead: before.revision,
    base: { kind: "fork", revision: source.branch.baseRevision }, creates: ["roof"], edits: [], deletes: [], conflicts: [],
  });
  expect((await target.store.head()).revision).toBe(before.revision);
  const stale = await main.client.request({ ...request, expect: { sourceHead: first.sourceHead, targetHead: preview.targetHead } });
  expect(expectAnswer(stale, "request_refused").reason).toBe(MERGE_INTO_STALE);
  const applied = await main.client.request({ ...request, expect: { sourceHead: preview.sourceHead, targetHead: preview.targetHead } });
  expect(expectAnswer(applied, "branch_merge_into_result").status).toBe("merged");
  const repeat = expectAnswer(await main.client.request({ ...request, preview: true }), "branch_merge_into_result");
  expect(repeat).toMatchObject({ status: "up_to_date", base: { kind: "last_merge", revision: preview.sourceHead } });
});

it("a reused source revision cannot hide new work or silently restore a floor the target removed", async () => {
  const { main, source, target, request, first } = await rebasedSiblings();
  await edit(target, { type: "delete_elements", ids: ["floor-4000"], policy: "disconnect" });
  await edit(source, { type: "create_level", levelId: "attic", name: "Attic", elevationMm: 16000 });
  const preview = expectAnswer(await main.client.request({ ...request, preview: true }), "branch_merge_into_result");
  expect(preview).toMatchObject({ status: "conflict", sourceHead: first.sourceHead, base: { kind: "fork" } });
  expect(preview.conflicts.map(c => c.elementId)).toContain("floor-4000");
  expect(preview.creates).toEqual(expect.arrayContaining(["attic", "roof"]));
  const resolutions = [{ elementId: "floor-4000", choose: "ours" as const }];
  const resolved = expectAnswer(await main.client.request({ ...request, resolutions, preview: true }), "branch_merge_into_result");
  expect(resolved).toMatchObject({ status: "preview", conflicts: [] });
  expect(resolved.creates).not.toContain("floor-4000");
  expect((await target.store.head()).elements["floor-4000"]).toBeUndefined();
});
