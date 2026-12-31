/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcasePoster } from "../src/showcase-poster";

function blockWithPaving(distance: number) {
  const commands: Command[] = [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    { type: "create_elements", idPrefix: "walls", kind: "wall", levelId: "ground", closed: true,
      points: [{ x: 0, y: 0 }, { x: 7000, y: 0 }, { x: 7000, y: 5000 }, { x: 0, y: 5000 }],
      size: { thicknessMm: 200, heightMm: 3000 } },
    { type: "create_element", elementId: "paving", kind: "slab", levelId: "ground", size: { thicknessMm: 150 },
      placement: { kind: "area", outline: [{ x: distance, y: 0 }, { x: distance + 2000, y: 0 },
        { x: distance + 2000, y: 2000 }, { x: distance, y: 2000 }] } },
  ];
  let model: ModelState = { modelId: "poster", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of commands) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return { model };
}

test("distant paving does not shrink the building, nearby paving stays in the overview", async () => {
  installFirstPartyAddOns();
  const building = await showcasePoster(blockWithPaving(100_000));
  expect(building).toBeDefined();
  expect(await showcasePoster(blockWithPaving(800_000))).toEqual(building);
  const nearby = await showcasePoster(blockWithPaving(8000));
  expect(nearby).toBeDefined();
  expect(nearby).not.toEqual(building);
});

test("an explicit regeneration can outlast the snapshot deadline but remains bounded", async () => {
  installFirstPartyAddOns();
  const copy = blockWithPaving(8000);
  const clock = jest.spyOn(performance, "now");
  try {
    clock.mockReturnValueOnce(0).mockReturnValue(3000);
    expect(await showcasePoster(copy)).toBeUndefined();
    clock.mockReturnValueOnce(0).mockReturnValue(3000);
    expect(await showcasePoster(copy, "requested")).toBeDefined();
    clock.mockReturnValueOnce(0).mockReturnValue(21000);
    expect(await showcasePoster(copy, "requested")).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});
