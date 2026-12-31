/**
 * @jest-environment node
 *
 * import-lands-what-it-can on the model server (#258 item 8): a linked
 * model with several records the branch refuses, each on its own, used up
 * the server's three retries, and the import stopped with its branch closed.
 * The server now sets aside every record the branch would refuse at once and
 * lands the rest; each refused record stays on the linked model with the
 * reason in the report.
 *
 * Fails on main: the import is refused and its branch closed.
 */
import { PARTITION_DISCIPLINES_FEATURE, PARTS_UNIT_CODES_FEATURE, type Actor, type ImportSource, type ModelState, type UpgradePolicy } from "@permitzip/bim-kernel";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { readIfcSource } from "@permitzip/bim-ifc";
import { IfcText, hostModel } from "../../../../packages/bim-ifc/__tests__/i9-fixtures";
import { landImportOnBranch, type ImportLandDeps } from "../import";

const rao: Actor = { id: "user-rao", name: "J. Rao", kind: "human" };

/** Walls, one level duct and six conduits that each rise at an angle routing doesn't take. These are explicit straight sweeps to exercise the lander, not marked flex that the planner now checks for an Axis. */
function runsAndWalls(): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  for (let i = 0; i < 4; i++) t.wall("Level 1", `Wall ${i + 1}`, [0, i * 2000], 6000, 200, 3000);
  const supply = t.system("Supply Air 1", "AIRCONDITIONING");
  const level = t.product("Level 1", "IFCDUCTSEGMENT", "Duct 0", [0, 10_000, 2800], t.body([t.extrude(t.circle(100), 3000, t.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0]))]), ".RIGIDSEGMENT.");
  const sloped = Array.from({ length: 6 }, (_, i) => {
    const rise = 0.15 + i * 0.01;
    const n = Math.hypot(1, rise);
    return t.product("Level 1", "IFCCABLECARRIERSEGMENT", `Misaligned ${i + 1}`, [i * 4000, 14_000, 2800], t.body([t.extrude(t.circle(11.7), 3000, t.axis3([0, 0, 0], [1 / n, 0, rise / n], [0, 1, 0]))]), ".CONDUITSEGMENT.");
  });
  t.assign(supply, [level]);
  // A round shape says nothing of a trade size, so the file states it, as our own export does.
  const size = [t.add("IFCPROPERTYSINGLEVALUE", "'diameter',$,IFCPOSITIVELENGTHMEASURE(19.05),$"), t.add("IFCPROPERTYSINGLEVALUE", "'conduitType',$,IFCLABEL('emt'),$")];
  const stated = t.add("IFCPROPERTYSET", `${t.guid()},$,'MutinyBIM_Run',$,(${size.map((id) => `#${id}`).join(",")})`);
  t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(${sloped.map((id) => `#${id}`).join(",")}),#${stated}`);
  t.assign(t.system("Power 1", "ELECTRICAL"), sloped);
  return t.text();
}

function shortWallWithDoor(): string {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const w = t.wall("Level 1", "Short Wall", [0, 0], 50, 50, 3000);
  t.door("Level 1", w, [0, 0], 25, 40, 2100, "D-1");
  return t.text();
}

function shortWallAndGatedPart(): ImportSource {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.wall("Level 1", "Short Wall", [0, 0], 50, 50, 3000);
  t.product("Level 1", "IFCAIRTERMINAL", "Diffuser 1", [2000, 2000, 0], t.body([t.extrude(t.rect(400, 400), 200)]), ".DIFFUSER.");
  const base = readIfcSource(t.text(), { sourceId: "ver-gated-1", label: "Gated", disciplines: ["architecture", "mechanical"] });
  return {
    ...base,
    products: base.products.map((p) =>
      p.entity === "IfcAirTerminal"
        ? {
            ...p,
            typeValues: {
              values: [{ set: "Pset_AirTerminalTypeCommon", property: "Flow", kind: "number" as const, value: 0.05, unit: "m3/s" as const, parameter: { name: "flow_cfs", kind: "number" as const, unit: "cfs", label: "Flow" } }],
              skipped: 0,
              unnamed: 0,
            },
          }
        : p,
    ),
  };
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

describe("import-lands-what-it-can on the model server", () => {
  it.each([
    { supported: true, wall: true },
    { supported: false, wall: true },
    { supported: false, wall: false },
  ])("checks storage before creating the shared type for two plates (supported=$supported, wall=$wall)", async ({ supported, wall }) => {
    const host = await InMemoryBranchHost.start({ ...hostModel(), modelId: "site-1" });
    const t = IfcText.start("mm");
    t.storey("Level 1", 0);
    for (const x of [0, 2000]) {
      t.product("Level 1", "IFCPLATE", "Plate", [x, 0, 0], t.body([t.extrude(t.rect(500, 400), 100)]), ".SHEET.");
    }
    if (wall) t.wall("Level 1", "Wall", [0, 1000], 6000, 200, 3000);
    const source = readIfcSource(t.text(), { sourceId: "plates", label: "Plates", disciplines: ["architecture"], collectObjectEvidence: true });
    const main = await host.main.store.head();
    const result = await landImportOnBranch(depsFor(host, (feature) => supported || feature !== PARTITION_DISCIPLINES_FEATURE), {
      main, source, referenceId: "ref", sourceKey: "v1", branchName: "Proposal", actor: rao, chunkSize: 1,
    });
    expect(result.status).toBe(wall ? "done" : "nothing");
    expect((await host.registry.list(main.modelId)).map((b) => b.state)).toEqual([wall ? "open" : "closed"]);
    expect(result.report.classes.find((c) => c.classId === "gen.generic_model")?.converted).toBe(supported ? 2 : 0);
    expect(result.report.converted).toBe(Number(wall) + (supported ? 2 : 0));
    expect(result.report.stayLinked).toBe(supported ? 0 : 2);
    if (!supported) {
      expect(result.report.summary).not.toContain("Everything else came in too");
      expect(result.report.notes.join(" ")).not.toContain("came in as generic models");
      expect(result.report.objectEvidence?.rows.filter((r) => r.entity === "IfcPlate" && r.outcome === "linked" && r.reason.includes("General"))).toHaveLength(2);
    }
    expect((await host.main.store.head()).elements).toEqual(main.elements);
    if (result.status !== "done") return;
    const head = await (await host.open(result.branch.modelId))?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.filter((e) => e.kind === "wall")).toHaveLength(1);
    expect(imported.filter((e) => e.kind === "part_type")).toHaveLength(supported ? 1 : 0);
    expect(imported.filter((e) => e.kind === "part")).toHaveLength(supported ? 2 : 0);
  });

  it("sets aside every record the branch refuses, in one more round, and lands the rest", async () => {
    const main: ModelState = { ...hostModel(), modelId: "site-1" };
    const host = await InMemoryBranchHost.start(main);
    const source = readIfcSource(runsAndWalls(), { sourceId: "ver-mech-1", label: "Ducts", disciplines: ["architecture", "mechanical", "electrical"], collectObjectEvidence: true });
    const result = await landImportOnBranch(depsFor(host), { main: await host.main.store.head(), source, referenceId: "ref-mech", sourceKey: "v1", branchName: "Proposal: ducts", actor: rao });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    expect(result.revisions).toBe(1);
    const head = await (await host.open(result.branch.modelId))?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.filter((e) => e.kind === "wall")).toHaveLength(4);
    expect(imported.filter((e) => e.kind === "run_segment")).toHaveLength(1);
    expect(result.landed).toBe(imported.length);
    // The six conduits stay on the linked model, with the branch's own reason.
    expect(result.report.notes).toContainEqual(expect.stringMatching(/^6 converted items didn't fit the model and stay on the linked model \(.*isn't level .*, straight up and down, or at a .* slope/));
    expect(result.report.summary).toMatch(/6 more stay linked because the model refused them\.$/);
    const linked = result.report.objectEvidence?.rows.filter((row) => row.name?.startsWith("Misaligned")) ?? [];
    expect(linked).toHaveLength(6);
    for (const row of linked) {
      expect(row).toMatchObject({ outcome: "linked", reason: expect.stringMatching(/isn't level .*, straight up and down, or at a .* slope/) });
      expect(row).not.toHaveProperty("elementId");
    }
  });

  it("probes refusals under the sequencer's upgrade policy so supported gated records still land", async () => {
    const main: ModelState = { ...hostModel(), modelId: "site-1" };
    const host = await InMemoryBranchHost.start(main);
    const source = shortWallAndGatedPart();
    const result = await landImportOnBranch(
      depsFor(host, (feature) => feature === PARTS_UNIT_CODES_FEATURE),
      { main: await host.main.store.head(), source, referenceId: "ref-gated", sourceKey: "v1", branchName: "Proposal: gated", actor: rao },
    );
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    const head = await (await host.open(result.branch.modelId))?.store.head();
    const imported = Object.values(head?.elements ?? {}).filter((e) => e.id.startsWith("imp."));
    expect(imported.filter((e) => e.kind === "part_type")).toHaveLength(1);
    expect(imported.filter((e) => e.kind === "part")).toHaveLength(1);
    expect(imported.filter((e) => e.kind === "wall")).toHaveLength(0);
    expect(result.landed).toBe(2);
    expect(result.report.converted).toBe(1);
  });

  it("counts dependents dropped at the start of later chunks in the report", async () => {
    const main: ModelState = { ...hostModel(), modelId: "site-1" };
    const host = await InMemoryBranchHost.start(main);
    const source = readIfcSource(shortWallWithDoor(), { sourceId: "ver-chunk-1", label: "Short wall + door", disciplines: ["architecture"] });
    const result = await landImportOnBranch(depsFor(host), {
      main: await host.main.store.head(),
      source,
      referenceId: "ref-chunk",
      sourceKey: "v1",
      branchName: "Proposal: chunked",
      actor: rao,
      chunkSize: 1,
    });
    if (result.status !== "done") throw new Error(`expected done, got ${result.status}`);
    expect(result.landed).toBe(0);
    expect(result.report.converted).toBe(0);
    expect(result.report.notes).toContainEqual(expect.stringMatching(/^2 converted items didn't fit the model and stay on the linked model/));
    expect(result.report.notes).toContainEqual(expect.stringMatching(/^1 of them needs something that didn't fit/));
  });
});
