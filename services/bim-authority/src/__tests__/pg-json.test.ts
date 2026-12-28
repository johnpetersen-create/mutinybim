/** @jest-environment node */
import { DEFAULT_SETTINGS, readModelSettings } from "@permitzip/bim-kernel";
import { settingsJson, toJson } from "../pg-json";

test("JSONB writes use the serialized form without mutating the source", () => {
  const value = { date: new Date(0), skipped: undefined, list: [undefined, { count: 0 }], label: { toJSON: () => "kept" } };
  expect(toJson(value)).toEqual({ date: "1970-01-01T00:00:00.000Z", list: [null, { count: 0 }], label: "kept" });
  expect(value.list[0]).toBeUndefined();
  expect(() => toJson({ count: 1n })).toThrow(TypeError);
});

test("settings for JSONB keep newer settings and flat pin fields across saves", () => {
  const stored = {
    ...DEFAULT_SETTINGS,
    futureSetting: { keep: true },
    packs: [{ id: "acme", version: "1.2.0", digest: `sha256:${"a".repeat(64)}`, tier: "data", catalogue: "fixtures" }],
  };
  const first = readModelSettings(stored);
  const saved = settingsJson(first);
  expect(saved).toEqual(stored);
  expect(settingsJson(readModelSettings(saved))).toEqual(stored);
  expect(first).toEqual(readModelSettings(stored));
});
