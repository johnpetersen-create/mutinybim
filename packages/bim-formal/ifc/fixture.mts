import { pathToFileURL } from "node:url";
import { DEFAULT_SETTINGS, commandSchema, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc } from "@permitzip/bim-ifc";

const NOW = () => "2026-11-25T00:00:00.000Z";

/** A wall and a hosted door, created through the kernel and written by the real exporter. */
export function fixtureModel(flag: "false" | "true" | "missing" = "false", door = true): ModelState {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "formal-ifc-fixture", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let step = 0;
  const apply = (input: unknown) => {
    const command = commandSchema.parse(input);
    const result = withUpgradePolicy(() => true, () => planCommit(model, [], {
      idempotencyKey: `formal-fixture-${++step}`,
      baseRevision: model.revision,
      actor: { id: "formal-fixture", name: "Synthetic fixture", kind: "human" },
      command,
    }, NOW));
    if (!result.ok) throw new Error(`Fixture ${command.type} refused: ${result.error.message}`);
    model = result.model;
  };
  apply({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  apply({ type: "create_element", elementId: "wall", levelId: "L1", kind: "wall",
    size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  if (flag !== "missing") apply({ type: "set_element_values", elementIds: ["wall"], values: { "architecture.is_external": flag === "true" } });
  if (door) apply({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", mark: "O-1",
    hostId: "wall", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  return model;
}

export function exportFixture(flag?: "false" | "true" | "missing", door = true) {
  return exportIfc({ model: fixtureModel(flag, door), project: { id: "formal-ifc-fixture", name: "Synthetic verification wall" }, timeStamp: NOW() });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , flag] = process.argv;
  if (process.argv.length !== 3 || (flag !== "false" && flag !== "true" && flag !== "missing")) {
    console.error("Usage: node --import tsx fixture.mts <false|true|missing>");
    process.exitCode = 2;
  } else {
    process.stdout.write(exportFixture(flag).text);
  }
}
