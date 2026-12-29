/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { CEILINGS_FEATURE } from "@permitzip/bim-kernel";
import { PROJECT_ID, TIME_STAMP } from "../../bim-ifc/__tests__/c5i-model";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, ifc, runScript, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

it.each([
  { height: units.m(2.7), stated: 2700, depth: 2700 },
  { height: undefined, stated: null, depth: 4000 },
])("round trips a room with stated height $stated through IFC at $depth mm", async ({ height, stated, depth }) => {
  const model = twoLevels();
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
      const outline = [at(0, 0), at(4, 0), at(4, 3), at(0, 3)];
      // A separate ceiling by itself must not change how the writer measures an unstated height.
      building.ceiling(ctx, { level: "L1", outline, height: units.m(2.7), form: "flat" });
      const roomId = building.room(ctx, {
        level: "L1", number: "101", name: "Office", outline, ...(height !== undefined ? { height } : {}),
      });
      expect(ifc.roomBody(ctx, roomId)).toEqual({ roomId, floorOffsetMm: 0, heightMm: stated });
    },
  });
  const result = await runScript(script, { slice: sliceModel(model.head, script.manifest.reads, [], [CEILINGS_FEATURE]), values: {}, scriptHash: "sha256:room-height" });
  if (result.kind !== "edits") throw new Error("Expected room and ceiling edits");
  for (const batch of result.batches) model.ok(batch);
  const { text } = exportIfc({ model: model.head, project: { id: PROJECT_ID, name: "Room height" }, timeStamp: TIME_STAMP });
  const { records } = importIfc(text, { model: twoLevels().head, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Rooms", disciplines: ["architecture"] });
  expect(records.filter((r) => r.kind === "room")).toMatchObject([{ number: "101", areaSqM: 12, heightMm: depth }]);
});
