/**
 * @jest-environment node
 */
import { asElementId, asRevision, DEFAULT_SETTINGS, freezeElements, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checks, defineScript, ONTOLOGY_GRAPH_FORMAT, ONTOLOGY_SCHEMA_VERSION, parseOntologyGraphExport, runScript, sliceModel } from "../src";

function buildMiniModel(): ModelState {
  const elements: Record<string, BimElement> = {
    "lvl-1": { id: asElementId("lvl-1"), kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 },
    "w-1": {
      id: asElementId("w-1"), kind: "wall", version: 1, authoredRev: {},
      start: { x: 0, y: 5000 }, end: { x: 8000, y: 5000 }, thickness: 200, height: 3200, wallType: "W1",
    },
    "op-1": {
      id: asElementId("op-1"), kind: "opening", version: 1, authoredRev: {},
      openingType: "opening", mark: "OP-1", hostId: asElementId("w-1"),
      offset: 4000, width: 800, height: 600, position: { x: 4000, y: 5000 }, values: { "opening.sill_mm": 1800 },
    },
    "sys-1": {
      id: asElementId("sys-1"), kind: "mep_system", version: 1, authoredRev: {},
      name: "Air 1", systemKind: "supply_air", domain: "duct",
    },
    "run-1": {
      id: asElementId("run-1"), kind: "run_segment", version: 1, authoredRev: {},
      domain: "duct", systemId: asElementId("sys-1"), levelId: asElementId("lvl-1"),
      start: { x: 4000, y: 2000, z: 2100 }, end: { x: 4000, y: 8000, z: 2100 },
      size: { shape: "rect", width: 400, height: 300 }, links: {}, branches: [], flow: 300,
    },
    "det-1": {
      id: asElementId("det-1"), kind: "determination", version: 1, authoredRev: {},
      determination: {
        subject: { kind: "element", id: "op-1" },
        key: "opening.basis",
        value: true,
        title: "Opening basis",
        inputs: [],
        reasoning: "Synthetic basis.",
        publicNote: "Public basis note.",
        privateNote: "PRIVATE_SCRIPT_SECRET_404",
        decidedBy: "Tester",
        confidence: "high",
        status: "recorded",
      },
    },
  };
  return {
    modelId: "script-ontology-test",
    revision: asRevision(3),
    elements: freezeElements(elements),
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("bim-script ontology helpers (checks.ontologySchema, checks.ontologyGraph, checks.changeImpact)", () => {
  it("runs read-only bounded ontology graph and change-impact queries with fail-closed private-note protection", async () => {
    const model = buildMiniModel();
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const schema = checks.ontologySchema();
        const graph = checks.ontologyGraph(ctx, { startIds: ["w-1"], direction: "both", maxDepth: 4 });
        const impact = checks.changeImpact(ctx, { targetIds: ["w-1"], maxDepth: 4 });
        ctx.report("schema", { version: schema.schemaVersion, predicates: schema.predicates.length });
        ctx.report("graph", graph);
        ctx.report("impact", impact);
      },
    });

    const slice = sliceModel(model, script.manifest.reads, [], [], {}, {
      branch: { id: "br-1", name: "Test Branch", state: "open", baseRevision: 1 },
      includePrivateNotes: false,
    });
    const out = await runScript(script, { slice, values: {}, scriptHash: "test-hash" });

    // Strictly read-only: zero edit commands.
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    expect(out.steps).toBe(0);
    const impactReport = out.report?.find((r) => r.label === "impact")?.value;
    const parsed = parseOntologyGraphExport(impactReport);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.format).toBe(ONTOLOGY_GRAPH_FORMAT);
      expect(parsed.data.ontologyVersion).toBe(ONTOLOGY_SCHEMA_VERSION);
      expect(parsed.data.model.branchId).toBe("br-1");
      expect(parsed.data.impact?.affectedOpenings.map((i) => i.nativeId)).toContain("op-1");
      expect(parsed.data.impact?.affectedRuns.map((i) => i.nativeId)).toContain("run-1");
      expect(parsed.data.impact?.affectedSystems.map((i) => i.nativeId)).toContain("sys-1");
      expect(parsed.data.impact?.affectedDecisions.map((i) => i.nativeId)).toContain("det-1");
    }
    expect(JSON.stringify(out.report)).not.toContain("PRIVATE_SCRIPT_SECRET_404");
  });

  it("refuses unknown option keys before touching the model", async () => {
    const model = buildMiniModel();
    const badScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        checks.changeImpact(ctx, { targetIds: ["w-1"], maxDept: 3 } as unknown as Parameters<typeof checks.changeImpact>[1]);
      },
    });
    const slice = sliceModel(model, badScript.manifest.reads);
    await expect(runScript(badScript, { slice, values: {}, scriptHash: "typo-hash" })).rejects.toThrow(/"maxDept".*"maxDepth"/);
  });
});
