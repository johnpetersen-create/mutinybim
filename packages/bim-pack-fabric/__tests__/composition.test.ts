/** @jest-environment node */
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { PackSet, installedFirstPartyPacks, withPackSet } from "@permitzip/bim-pack";
import { defineScript, runScript, searchReference, sliceModel } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { addOnPack, FABRIC_PACK_READS, FABRIC_READ, FABRIC_SHOWCASE_SAIL, footingReaction, sailToGround } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks(), addOnPack]);
const model = createAddOnPreviewModel("sail-reads", { optIn: [addOnPack] });
const square = { corners_m: FABRIC_SHOWCASE_SAIL.net.anchors_m, divisions: 6, q_inside_kN_per_m: 1, q_edge_kN_per_m: 6 };

it("discovers both fabric helpers only with the add-on enabled", () => {
  for (const id of [FABRIC_READ.fourCornerNet, FABRIC_READ.footingReaction]) {
    const hits = () => searchReference(id, 10).map((h) => h.name);
    expect(withPackSet(packs, hits)).toContain(id);
    expect(withPackSet(PackSet.create(installedFirstPartyPacks()), hits)).not.toContain(id);
  }
});

it("builds the example in BIMScript and carries a service reaction through without changing the forces", async () => {
  const solved = sailToGround(FABRIC_SHOWCASE_SAIL);
  if (!solved.ok) throw new Error(solved.reason);
  const ground = solved.ground.ground[0];
  if (!ground) throw new Error("Missing ground force");
  const probe = defineScript({
    kind: "layout", reads: {}, parameters: {},
    run(ctx) {
      ctx.report("net", ctx.read("fabric.four_corner_net", square));
      ctx.report("reaction", ctx.read("fabric.footing_reaction", { ground, level: "service" }));
    },
  });
  const output = await runScript(probe, {
    slice: sliceModel(model, probe.manifest.reads, [], SERVER_FEATURES),
    values: {}, scriptHash: "sha256:fabric-compose", packs,
  });
  expect(output.report).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: "net", value: FABRIC_SHOWCASE_SAIL.net }),
    expect.objectContaining({ label: "reaction", value: footingReaction(ground, "service") }),
  ]));
});

it("refuses an invalid mesh, a misspelled force density or an unspecified load level", () => {
  const read = (id: string, arg: unknown) => FABRIC_PACK_READS.find((r) => r.id === id)?.run(model, arg);
  expect(read(FABRIC_READ.fourCornerNet, { ...square, divisions: 25 })).toHaveProperty("refused");
  expect(read(FABRIC_READ.fourCornerNet, { ...square, q_edge: 2 })).toHaveProperty("refused");
  const result = sailToGround(FABRIC_SHOWCASE_SAIL);
  if (!result.ok) throw new Error(result.reason);
  expect(read(FABRIC_READ.footingReaction, { ground: result.ground.ground[0] })).toHaveProperty("refused");
});
