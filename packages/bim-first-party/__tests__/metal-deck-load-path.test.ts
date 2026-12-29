/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { structuralLoadPath } from "@permitzip/bim-pack-structural";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { to } from "@permitzip/bim-units";
import canopy from "../../bim-script/examples/metal-deck-canopy";

installFirstPartyAddOns();

it("takes a canopy deck's loads through beams, girders and columns to its four footings", async () => {
  const empty: ModelState = { modelId: "canopy", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const output = await withUpgradePolicy(() => true, () => runScript(canopy, { slice: sliceModel(empty, canopy.manifest.reads, [], [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE]), values: {}, scriptHash: "sha256:canopy" }));
  if (output.kind !== "edits") throw new Error("Expected edits");
  const model = withUpgradePolicy(() => true, () => output.batches.reduce((m: ModelState, c: Command) => {
    const result = executeCommand(m, c);
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: (m.revision + 1) as Revision };
  }, empty));
  withModelStatePacks(model, () => {
    const { footings, problems } = structuralLoadPath(model);
    expect(problems).toEqual([]);
    expect(footings).toHaveLength(4);
    // 400 sq ft of deck: 20 psf live, and 7 psf of deck and roofing on top of what the steel weighs.
    expect(footings.reduce((sum, f) => sum + to(f.load.live, "lbf"), 0)).toBeCloseTo(8000, -1);
    expect(footings.reduce((sum, f) => sum + to(f.load.dead, "lbf"), 0)).toBeGreaterThan(2800);
  });
});
