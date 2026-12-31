/**
 * @jest-environment node
 *
 * An import landed by the model server: the branch refuses a takeoff too near the end of its duct, and the ducts it
 * joined come in without it. Nobody edited those, so the quantities they kept from the file still describe them.
 *
 * Fails before landing renewed their marks: both ducts read as edited.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { keptQuantitiesHold, planIfcImport, type BimElement } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { takeoffChain } from "../../../../packages/bim-ifc/__tests__/takeoff-chain";
import { landImportOnBranch } from "../import";

beforeAll(() => installFirstPartyAddOns());

const markOf = (el: BimElement | undefined) => (el && "provenance" in el ? el.provenance?.ifcSetsOf : undefined);

it.each([1, 200])("keeps the quantities current of ducts that lose a joint, landing %s at a time", async (chunkSize) => {
  const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
  const main = await host.main.store.head();
  const source = readIfcSource(takeoffChain(1, { alone: 1, walls: 1 }).text(), { sourceId: "ver-1", label: "Ducts", disciplines: ["architecture", "mechanical"] });
  const result = await landImportOnBranch({
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  }, { main, source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal", actor: { id: "user-rao", name: "J. Rao", kind: "human" }, chunkSize });
  if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
  const head = await (await host.open(result.branch.modelId))?.store.head();
  if (!head) throw new Error("no branch");
  const planned = planIfcImport(source, { model: main, referenceId: "ref", sourceKey: "v1" }).records.filter((r) => markOf(r) !== undefined);
  const landed = planned.flatMap((was) => { const el = head.elements[was.id]; return el ? [{ was, el }] : []; });
  // The takeoff alone stayed linked, and what it joined has a new mark.
  expect(landed).toHaveLength(planned.length - 1);
  expect(landed.filter(({ was, el }) => markOf(was) !== markOf(el)).length).toBeGreaterThan(0);
  for (const { el } of landed) expect(keptQuantitiesHold(el, head.elements)).toBe(true);
});
