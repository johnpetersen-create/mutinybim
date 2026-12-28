/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, DEFAULT_SETTINGS, planIfcImport, portInfo, type Actor, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { exportIfc, readIfcSource } from "@permitzip/bim-ifc";
import { InMemoryBranchHost } from "@permitzip/bim-sync";
import { landImportOnBranch } from "../import";

const actor: Actor = { id: "showcase-reviewer", kind: "human", name: "Showcase reviewer" };

it("lands the actual mixed-discipline Showcase on an authority proposal and leaves Main intact", async () => {
  const model = createShowcaseDemoModel("authority-showcase-landing");
  const file = exportIfc({
    model,
    project: { id: "3f6b2d18-9c4e-4a71-8e05-b2d7c9a1e640", name: "Synthetic Showcase" },
    timeStamp: "2026-12-06T00:00:00",
  });
  const source = readIfcSource(file.text, {
    sourceId: "source-showcase", label: "Showcase IFC", disciplines: ["architecture", "structure", "mechanical", "electrical", "plumbing", "civil"],
    collectObjectEvidence: true,
  });
  const target: ModelState = { modelId: "main-showcase", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = await InMemoryBranchHost.start(target);
  const main = await host.main.store.head();
  const inputs = { referenceId: "showcase-ifc", sourceKey: "v1" };
  const planned = planIfcImport(source, { model: main, ...inputs });
  const result = await landImportOnBranch({
    createBranch: (args) => host.registry.create({ baseModelId: main.modelId, ...args }),
    closeBranch: async (id) => void (await host.registry.close(id, actor.id)),
    openBranch: async (id) => {
      const branch = await host.open(id);
      if (!branch) throw new Error("Unserved proposal " + id);
      branch.sequencer.setUpgradePolicy(() => true);
      return branch.sequencer;
    },
  }, {
    main, source, ...inputs, branchName: "Proposal: Showcase IFC", actor, chunkSize: 400,
  });

  if (result.status !== "done") throw new Error("Expected a complete proposal, got " + result.status);
  const branch = await host.open(result.branch.modelId);
  if (!branch) throw new Error("Missing landed proposal");
  const head = await branch.store.head();
  const journal = await branch.store.changesSince(result.branch.baseRevision);

  expect(result.revisions).toBeGreaterThan(1);
  expect(result.landed).toBe(planned.records.length);
  expect(Object.keys(head.elements).sort()).toEqual(planned.records.map((r) => r.id).sort());
  expect(journal).toHaveLength(result.revisions);
  expect(journal.every((c) => c.command.type === "import_elements" && c.actor.id === actor.id)).toBe(true);
  expect(await host.main.store.head()).toEqual(main);

  // The actual flex products that originally exhausted the server's retries
  // are now native curves with their connection endpoints in this branch.
  const sourceFlex = Object.values(model.elements).filter((r): r is RunSegment => r.kind === "run_segment" && !!r.flex);
  expect(sourceFlex.length).toBeGreaterThan(0);
  for (const r of sourceFlex) {
    const sourceId = file.report.globalIds[r.id] ?? "";
    const landed = head.elements[planned.converted.get(sourceId) ?? ""];
    if (landed?.kind !== "run_segment" || !landed.flex) throw new Error("Missing editable flex: " + r.id);
    expect(landed.flex.path).toEqual(r.flex?.path);
    for (const port of ["start", "end"] as const) {
      if (!r.links[port]) {
        expect(landed.links[port]).toBeUndefined();
        continue;
      }
      const mate = landed.links[port];
      expect(mate && portInfo(head.elements, mate)?.link).toEqual({ elementId: landed.id, port });
    }
  }
  expect(result.report.classes.some((c) => c.linked.length > 0)).toBe(true);
}, 120_000);
