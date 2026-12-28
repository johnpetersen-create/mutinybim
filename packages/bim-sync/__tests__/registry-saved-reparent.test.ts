/**
 * @jest-environment node
 *
 * A saved registry moves a copy under another parent only once the new
 * history and pin are written: a failed write leaves the old parent, pin and
 * history in place, and the replacement is installed after the write.
 */
import type { Changeset } from "@permitzip/bim-kernel";
import { InMemoryBranchRegistry, type InMemoryRegistrySnapshot } from "../src";

async function chain(persist?: (snapshot: InMemoryRegistrySnapshot, replacement?: { id: string; history: readonly Changeset[] }) => Promise<void>) {
  const setup = new InMemoryBranchRegistry();
  const unified = await setup.create({ baseModelId: "site-1", name: "Unified set", baseRevision: 3, createdBy: "u-avery" });
  const plumbing = await setup.createChild({ parent: unified, name: "Plumbing", baseRevision: 5, createdBy: "u-avery" });
  return { registry: new InMemoryBranchRegistry(undefined, setup.snapshot(), persist), unified, plumbing };
}

it("refuses a saved re-parent without the replacement history", async () => {
  const { registry, plumbing } = await chain(async () => {});
  await expect(registry.reparent(plumbing.modelId, { lineageId: "main", modelId: "site-1" }, 8)).rejects.toThrow("replacement branch history");
});

it("keeps the old parent after a failed write and installs the replacement after a good one", async () => {
  let fail = true;
  const order: string[] = [];
  const written: { id: string; history: readonly Changeset[] }[] = [];
  const { registry, unified, plumbing } = await chain(async (_snapshot, replacement) => {
    order.push("write");
    if (fail) throw new Error("storage offline");
    if (replacement) written.push(replacement);
  });
  const published: string[] = [];
  registry.onChange((ref) => published.push(ref.modelId));
  const replacement = { history: [] as readonly Changeset[], install: async () => { order.push("install"); } };
  const move = () => registry.reparent(plumbing.modelId, { lineageId: "main", modelId: "site-1" }, 8, replacement);

  await expect(move()).rejects.toThrow("storage offline");
  expect(order).toEqual(["write"]);
  expect(published).toEqual([]);
  expect(registry.pinnedRevisions(unified.modelId)).toEqual([5]);
  expect(registry.pinnedRevisions("site-1")).toEqual([3]);
  expect((await registry.get(plumbing.modelId))?.baseRevision).toBe(5);

  fail = false;
  const moved = await move();
  expect(order).toEqual(["write", "write", "install"]);
  expect(written).toEqual([{ id: plumbing.modelId, history: [] }]);
  expect(moved.baseRevision).toBe(8);
  expect(published).toEqual([plumbing.modelId]);
  expect(registry.pinnedRevisions(unified.modelId)).toEqual([]);
  expect(registry.pinnedRevisions("site-1").sort((a, b) => a - b)).toEqual([3, 8]);
});
