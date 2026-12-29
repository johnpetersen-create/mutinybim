/** @jest-environment node */
import { LINEAGE_RIGHTS_WORDS } from "../src/lineages";
import { admit, avery, BASE, editTerminal, expectLineage, riley, startCopies } from "./support/w11-copies";

test("a child grant includes the fork snapshot but does not authorize live parent history", async () => {
  const env = await startCopies();
  const main = await admit(env, avery, BASE);
  const parent = expectLineage(await main.ask({ type: "lineage_create", name: "Study", role: "private_option" }), "lineage_saved").lineage;
  const owner = await admit(env, avery, `${BASE}~${parent.id}`);
  const child = expectLineage(await owner.ask({ type: "lineage_create", name: "Detail", role: "private_option" }), "lineage_saved").lineage;
  env.copies.grant(BASE, child.id, riley.id, "read");
  await expect(admit(env, riley, `${BASE}~${parent.id}`)).rejects.toThrow(LINEAGE_RIGHTS_WORDS.noRead);
  const childModel = `${BASE}~${child.id}`;
  const { client } = await admit(env, riley, childModel);
  expect(await editTerminal(owner, 610)).toEqual({ status: "committed" });
  const head = await (await env.host.line(parent.id)).head();
  const ids = ["sd-1"];
  const fork = { "sd-1": { cfm: 350 } };
  expect(await client.request({ type: "state_at", revision: "head", ids })).toMatchObject({ type: "state_at_result", elements: fork });
  expect(await client.request({ type: "branch_base", ids })).toMatchObject({ type: "branch_base_result", base: { elements: fork } });

  const refused = { type: "request_refused", reason: LINEAGE_RIGHTS_WORDS.noRead };
  const live = { model: "main", revision: "head" } as const;
  const coverage = { type: "coverage_check" as const, personRef: riley.id, responsibilities: [] };
  expect(await client.request({ type: "state_at", ...live, ids })).toMatchObject(refused);
  expect(await client.request({ type: "state_at", model: "main", revision: head.revision, ids })).toMatchObject(refused);
  expect(await client.request({ type: "state_at", model: { branchId: parent.id }, revision: "head", ids })).toMatchObject(refused);
  expect(await client.request({ type: "history_log", includeBranches: false })).toMatchObject(refused);
  expect(await client.request({ type: "changed_between", from: live, to: "head" })).toMatchObject(refused);
  expect(await client.request({ type: "changed_between", from: 0, to: live })).toMatchObject(refused);
  expect(await client.request({ ...coverage, target: { kind: "branch", mainRevision: "head" } })).toMatchObject(refused);
  expect(await client.request({ ...coverage, target: { kind: "version_range", fromRevision: 0, toRevision: 0 } })).toMatchObject({ type: "coverage_result" });

  // Comparing two readable siblings at different fork revisions also needs their parent's history.
  const sibling = expectLineage(await owner.ask({ type: "lineage_create", name: "Later detail", role: "private_option" }), "lineage_saved").lineage;
  env.copies.grant(BASE, sibling.id, riley.id, "read");
  const both = await admit(env, riley, childModel);
  const from = { branchId: sibling.id, revision: "head" } as const;
  expect(await both.client.request({ type: "changed_between", from, to: "head" })).toMatchObject(refused);
  expect(await both.client.request({ type: "changed_between", from, to: { branchId: child.id, revision: "head" } })).toMatchObject(refused);

  env.copies.grant(BASE, parent.id, riley.id, "read");
  const allowed = await admit(env, riley, childModel);
  expect(await allowed.client.request({ type: "state_at", ...live, ids })).toMatchObject({ type: "state_at_result", elements: { "sd-1": head.elements["sd-1"] } });
  expect(await allowed.client.request({ type: "history_log" })).toMatchObject({ type: "history_log_result", mainHead: head.revision });
  expect(await allowed.client.request({ type: "changed_between", from: live, to: "head" })).toMatchObject({ type: "changed_between_result", ids: expect.arrayContaining(ids) });
});
