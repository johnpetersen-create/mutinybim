/** @jest-environment node */
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("the saved Showcase load is reviewed through core tools without writing or substituting a source", async () => {
  const repoRoot = resolve(__dirname, "../../..");
  const base = createShowcaseDemoModel("saved-power-variant-witness");
  const source = KIT_EXAMPLE_SOURCES["power-variant-paths"]!;
  const read = await runScriptThroughCoreTools(base, source, { repoRoot, apply: true, acceptReports: true });
  expect(read.preview?.status).toBe("reported");
  expect(read.preview?.report).toMatchObject([{ value: { loads: [{ before: { status: "path_unresolved" } }] } }]);
  expect(read.model).toEqual(base);

  const landed = withUpgradePolicy(() => true, () => executeCommand(base, { type: "place_underlay", underlayId: "power-scenario-sheet", levelId: "L1",
    source: { format: "pdf", provider: "example.synthetic", ref: "power-mode-table", name: "Synthetic operating mode", page: 1,
      sourceDigest: "sha256:" + "1".repeat(64) } }));
  if (!landed.ok) throw new Error(landed.error.message);
  const saved = { ...landed.model, revision: asRevision(base.revision + 1) };
  const verified = await runScriptThroughCoreTools(saved, source, { repoRoot, apply: true, acceptReports: true });
  expect(verified.preview?.status).toBe("reported");
  expect(verified.preview?.report).toMatchObject([{ value: { snapshot: { modelId: saved.modelId, revision: saved.revision },
    loads: [{ before: { status: "permitted_path_declared", permitted: { sourceId: "grid-source", blocked: [] } },
      after: { status: "prohibited_path_declared", permitted: { sourceId: "backup-source", blocked: [] },
        prohibited: { sourceId: "grid-source", steps: [{ id: "retained-grid-feed" }, { id: "documented-transfer" }, { id: "load-feed" }] } } }] } }]);
  expect(verified.model).toEqual(saved);
  expect(verified.applied).toBeNull();
}, 120_000);
