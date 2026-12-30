// SPDX-License-Identifier: Apache-2.0
import { thermal, type ScriptContext } from "../src";

const read = jest.fn();
const ctx = { edit: () => undefined, id: () => "x", report: () => undefined, read } as unknown as ScriptContext;

it("flags diffuser profile and jet typos before looking up a connector", () => {
  const jet = { fraction: 1, effectiveAreaM2: 0.05, localDirection: [1, 0, 0] as const };
  const spec = {
    elementId: "s", connectorId: "neck", typeId: "type", manufacturer: "Test", product: "A", source: "Table",
    minM3s: 0.1, maxM3s: 0.4, jets: [jet],
  };
  const profile = { ...spec, maxM3: 0.5 };
  const nested = { ...spec, jets: [{ ...jet, effectiveAreaM: 0.1 }] };
  expect(() => thermal.diffuserJets(ctx, profile)).toThrow(/"maxM3".*"maxM3s"/);
  expect(() => thermal.diffuserJets(ctx, nested)).toThrow(/"effectiveAreaM".*"effectiveAreaM2"/);
  expect(read).not.toHaveBeenCalled();
});

it("refuses oversized and sparse jet tables before reading the model", () => {
  const lookup = jest.fn();
  const local = { ...ctx, read: lookup } as unknown as ScriptContext;
  const jet = { fraction: 1, effectiveAreaM2: 0.05, localDirection: [1, 0, 0] as const };
  const sparse = new Array<typeof jet>(2);
  sparse[0] = jet;
  for (const jets of [Array.from({ length: 33 }, () => jet), sparse]) {
    const spec = { elementId: "s", connectorId: "neck", typeId: "type", manufacturer: "Test", product: "A",
      source: "Table", minM3s: 0.1, maxM3s: 0.4, jets };
    const result = thermal.diffuserJets(local, spec);
    expect(lookup).not.toHaveBeenCalled();
    expect(result.refused).toMatch(/discharge fractions/);
  }
});
