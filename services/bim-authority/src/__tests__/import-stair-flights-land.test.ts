/**
 * @jest-environment node
 *
 * A stair the importer reads from its flights lands on the proposal branch the way the model server lands every
 * import (`landImportOnBranch`, `import_elements` through the branch's sequencer). `architecture.stair` is a kind
 * older peers don't store, so a record of it is refused unless the branch's upgrade policy says its peers read it;
 * the branch's hub sets that policy, and the server checks the records it sets aside under it too. Here the stair
 * shares a chunk with a wall too short to land: the chunk is refused, the wall is set aside, and the stair still
 * lands. (Checking what to set aside without the policy refuses the stair as well: "Stair can't be saved yet".)
 */
import { asStair } from "@permitzip/bim-pack-architecture";
import { readIfcSource } from "@permitzip/bim-ifc";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import type { Actor, ModelState } from "@permitzip/bim-kernel";
import { hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { F1, F2, LANDING, LEVELS, stairFile } from "../../../../packages/bim-ifc/__tests__/stair-flight-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

function depsFor(host: InMemoryBranchHost): ImportLandDeps {
  return {
    createBranch: (input) => host.registry.create({ baseModelId: "site-1", ...input }),
    closeBranch: async (id) => void (await host.registry.close(id, "test")),
    openBranch: async (id) => {
      const served = await host.open(id);
      if (!served) throw new Error(`branch ${id} not served`);
      return served.sequencer;
    },
  };
}

describe("a stair read from its flights lands through the model server's import", () => {
  it("lands on the branch beside a wall the branch refuses in the same chunk", async () => {
    const main: ModelState = { ...hostModel(LEVELS), modelId: "site-1" };
    const host = await InMemoryBranchHost.start(main);
    const text = stairFile("HALF_TURN_STAIR", [F1, F2], LANDING, { more: (t) => void t.wall("Level 1", "Stub", [6000, 0], 80, 50, 3000) });
    const source = readIfcSource(text, { sourceId: "ver-1", label: "Stair", disciplines: ["architecture"] });
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal: stair", actor: rao });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    const branch = await host.open(result.branch.modelId);
    const head = await branch?.store.head();
    const stairs = Object.values(head?.elements ?? {}).filter((e) => e.kind === ("architecture.stair" as string));
    expect(stairs).toHaveLength(1);
    expect(stairs[0] ? asStair(stairs[0]) : null).toMatchObject({ form: "u_shape", risers: 26, flight1Risers: 12, landingDepthMm: 1150 });
    // The stub wall was set aside with the wall's own reason, and only it: the chunk was refused and landed again without it.
    expect(Object.values(head?.elements ?? {}).filter((e) => e.kind === "wall")).toEqual([]);
    expect(result.report.notes).toContainEqual(expect.stringMatching(/^1 converted item didn't fit the model .*shorter than .* minimum wall/));
    expect(result.revisions).toBe(1);
  });
});
