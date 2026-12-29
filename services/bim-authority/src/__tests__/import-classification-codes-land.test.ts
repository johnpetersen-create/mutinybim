/**
 * @jest-environment node
 *
 * Classification codes from an IFC file, landed on a branch (#2145). The import stores the codes the file ties to
 * each converted wall. A branch whose peers can't store codes yet would lose them unread, so the import lands the
 * walls without codes and its report says why each code stays in the linked file.
 *
 * Fails on main: the landed walls have no codes, and the report has no `classification`.
 */
import { QTO_CLASSIFICATION_FEATURE, type Actor, type UpgradePolicy } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { IfcText, hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function codedWalls(): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const walls = [0, 1].map((i) => t.wall("Level 1", `Wall ${i + 1}`, [0, i * 2000], 6000, 200, 3000));
  const list = t.add("IFCCLASSIFICATION", "$,'2018',$,'MasterFormat 2018',$,$,$");
  const code = t.add("IFCCLASSIFICATIONREFERENCE", `$,'09 21 16',$,#${list},$,$`);
  t.add("IFCRELASSOCIATESCLASSIFICATION", `${t.guid()},$,$,$,(${walls.map((w) => `#${w}`).join(",")}),#${code}`);
  return t.text();
}

function depsFor(host: InMemoryBranchHost, upgradePolicy?: UpgradePolicy): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      if (upgradePolicy) served.sequencer.setUpgradePolicy(upgradePolicy);
      return served.sequencer;
    },
  };
}

describe("classification codes from an IFC file, landed on a branch (#2145)", () => {
  it.each([{ peersStoreCodes: true }, { peersStoreCodes: false }])("lands the walls with their codes only where the peers store them (peersStoreCodes=$peersStoreCodes)", async ({ peersStoreCodes }) => {
    const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
    const source = readIfcSource(codedWalls(), { sourceId: "coded", label: "Coded walls", disciplines: ["architecture"] });
    const main = await host.main.store.head();
    const result = await landImportOnBranch(depsFor(host, (feature) => peersStoreCodes || feature !== QTO_CLASSIFICATION_FEATURE), {
      main, source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal", actor: rao,
    });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    const head = await (await host.open(result.branch.modelId))?.store.head();
    const walls = Object.values(head?.elements ?? {}).filter((e) => e.kind === "wall" && e.id.startsWith("imp."));
    expect(walls).toHaveLength(2);
    const codes = walls.map((w) => ("classification" in w ? w.classification : undefined));
    if (peersStoreCodes) {
      expect(codes).toEqual([[{ system: "ifc:masterformat_2018", code: "09 21 16" }], [{ system: "ifc:masterformat_2018", code: "09 21 16" }]]);
      expect(result.report.classification).toMatchObject({ stored: 2, elements: 2, leftOut: 0 });
    } else {
      expect(codes).toEqual([undefined, undefined]);
      expect(result.report.classification).toMatchObject({ stored: 0, elements: 0, leftOut: 2 });
      expect(result.report.classification?.leftOutCodes.map((c) => c.reason)).toEqual([
        "the server can't store classification codes yet. Try again once it is updated",
        "the server can't store classification codes yet. Try again once it is updated",
      ]);
    }
  });
});
