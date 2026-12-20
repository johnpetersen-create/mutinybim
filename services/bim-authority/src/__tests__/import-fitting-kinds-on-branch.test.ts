/**
 * @jest-environment node
 *
 * A branch fitting the branch refuses (a tap too near its run's end) is set aside on its own: the run it sits on
 * lands, as it would with the tap left on the linked model. The model server names both the tap and its run when it
 * refuses the tap.
 *
 * Fails before the fix: the run was set aside with its tap, and both stayed linked.
 */
import type { Actor } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { nearEndTap } from "../../../../packages/bim-ifc/__tests__/fitting-kinds-fixtures";
import { READ } from "../../../../packages/bim-ifc/__tests__/revit-mep-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function depsFor(host: InMemoryBranchHost): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  };
}

describe("a refused tap on a branch", () => {
  it.each([undefined, 1])("lands its run without it (chunk size %s)", async (chunkSize) => {
    const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
    const source = readIfcSource(nearEndTap().text(), { sourceId: READ.sourceId, label: READ.label, disciplines: READ.disciplines });
    const result = await landImportOnBranch(depsFor(host), {
      main: await host.main.store.head(), source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal: taps", actor: rao, ...(chunkSize ? { chunkSize } : {}),
    });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    const head = await (await host.open(result.branch.modelId))?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.filter((e) => e.kind === "run_segment")).toHaveLength(2);
    expect(imported.filter((e) => e.kind === "run_fitting")).toHaveLength(0);
  });
});
