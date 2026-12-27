/**
 * @jest-environment node
 *
 * `equipment.changeType` to a type that doesn't take a value the part has: the
 * preview names the value, and says nothing when the new type takes them all.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, equipment, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

async function reportOf(type: string) {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  const model: ModelState = { modelId: "change-type", revision: asRevision(1), elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    parameters: {},
    reads: { all: true },
    run(ctx) {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      const placed = equipment.place(ctx, { level: "L1", type: "builtin:disconnect-fused-60-480@1", at: { x: units.ft(8), y: units.ft(4) }, mark: "P2", values: { panel_name: "P2", serves: "Lighting" } });
      equipment.changeType(ctx, { parts: placed.id, type });
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:change-type" }));
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return (out.report ?? []).filter((r) => /left out/.test(r.label));
}

describe("equipment.changeType", () => {
  it("names in the preview what the new type leaves out", async () => {
    const [line, ...more] = await reportOf("builtin:panelboard-225-mcb@3");
    expect(more).toEqual([]);
    expect(line?.label).toMatch(/^Step \d+ \(set_part_type\): values left out$/);
    expect(line?.value).toMatch(/^Changed P2 to .*Left out, as the new type doesn't take them: Serves$/);
  });

  it("stays quiet when the new type takes every value", async () => {
    expect(await reportOf("builtin:disconnect-fused-100-480@1")).toEqual([]);
  });
});
