/**
 * @jest-environment node
 *
 * A wall whose opening stops part way comes in with a recess. A branch whose peers can't store one would keep the wall
 * whole, so there the wall stays linked with the reason, and the walls beside it land as they are.
 */
import { WALLS_CUTS_FEATURE, type Actor, type UpgradePolicy } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { IfcText, hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const actor: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function file(plain: boolean): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const wall = t.wall("Level 1", "With a niche", [0, 0], 6000, 200, 3000);
  if (plain) t.wall("Level 1", "Plain", [0, 4000], 6000, 200, 3000);
  const niche = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Niche',$,$,#${t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([2000, 100, 400]))},#${t.body([t.extrude(t.rect(1000, 160), 1500)])},$,.OPENING.`);
  t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${wall},#${niche}`);
  return t.text();
}

function depsFor(host: InMemoryBranchHost, reads: UpgradePolicy): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id)),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      served.sequencer.setUpgradePolicy(reads);
      return served.sequencer;
    },
  };
}

async function land(text: string, storesRecesses: boolean) {
  const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
  const source = readIfcSource(text, { sourceId: "niche", label: "Niche", disciplines: ["architecture"] });
  const result = await landImportOnBranch(depsFor(host, (f) => storesRecesses || f !== WALLS_CUTS_FEATURE), { main: await host.main.store.head(), source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal", actor });
  const head = result.status === "done" ? await (await host.open(result.branch.modelId))?.store.head() : undefined;
  const walls = Object.values(head?.elements ?? {}).flatMap((e) => (e.kind === "wall" && e.id.startsWith("imp.") ? [{ y: e.start.y, recesses: e.cuts?.length ?? 0 }] : []));
  return { result, walls: walls.sort((a, b) => a.y - b.y), linked: result.report.classes.flatMap((c) => c.linked.map((l) => l.reason)) };
}

it("lands with its recess where the peers store one", async () => {
  const { walls, linked } = await land(file(true), true);
  expect(walls).toEqual([{ y: 0, recesses: 1 }, { y: 4000, recesses: 0 }]);
  expect(linked).toEqual([]);
});

it("stays linked where they don't, never landed whole; the plain wall lands", async () => {
  const { walls, linked } = await land(file(true), false);
  expect(walls).toEqual([{ y: 4000, recesses: 0 }]);
  expect(linked).toEqual([expect.stringContaining("the server can't store recesses in walls yet. Try again once it is updated")]);
});

it("leaves no branch behind when that wall was all there was to bring in", async () => {
  const { result } = await land(file(false), false);
  expect(result.status).toBe("nothing");
});
