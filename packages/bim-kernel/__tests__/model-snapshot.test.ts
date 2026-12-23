/** @jest-environment node */
import { DEFAULT_SETTINGS, readModelSnapshot } from "../src";

const snapshot = {
  modelId: "snapshot",
  revision: 1,
  elements: { item: { kind: "future.kind", detail: 5 } },
  connections: [],
  settings: { ...DEFAULT_SETTINGS, futureOption: "keep" },
  futureTopLevel: true,
};

it("preserves newer fields and reads settings encoded twice by older writers", () => {
  expect(readModelSnapshot(JSON.stringify(snapshot), "sample")).toEqual(snapshot);
  const older = { ...snapshot, settings: JSON.stringify(DEFAULT_SETTINGS) };
  expect(readModelSnapshot(JSON.stringify(older), "sample")).toEqual({ ...snapshot, settings: DEFAULT_SETTINGS });
});

it("names the source of unreadable legacy settings", () => {
  for (const settings of ["{", "null", "[]", "{}"]) {
    expect(() => readModelSnapshot(JSON.stringify({ ...snapshot, settings }), "sample")).toThrow(/sample.*settings/i);
  }
});
