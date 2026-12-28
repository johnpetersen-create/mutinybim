// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, rebuiltElementBase } from "../src";

const id = asElementId("asset");
const defaults = { level: "Upper", zone: "Z1", discipline: "mechanical" } as const;

it("leaves new elements available for normal group and phase defaults", () => {
  expect(rebuiltElementBase(id, undefined)).toStrictEqual({ id, version: 0, authoredRev: {} });
  expect(rebuiltElementBase(id, undefined, defaults)).toMatchObject({ partition: defaults });
});

it("carries authored fields across a level change and drops replaced content", () => {
  const previous = {
    id, version: 9, authoredRev: { "org.groupId": 7 },
    sourceNotice: "Survey 5", groupId: "site", phaseCreated: "existing", phaseDemolished: "demo",
    partition: { level: "Lower", zone: "B", discipline: "electrical" },
  } as const;
  const snapshot = Object.freeze({ ...previous, outline: [1, 2], values: { old: true } });
  expect(rebuiltElementBase(id, snapshot)).toStrictEqual(previous);
  expect(rebuiltElementBase(id, snapshot, defaults)).toStrictEqual({
    ...previous, partition: { ...previous.partition, level: "Upper" },
  });
  expect(previous.partition.level).toBe("Lower");
  expect(() => rebuiltElementBase(asElementId("other"), snapshot)).toThrow(/another element/);
});
