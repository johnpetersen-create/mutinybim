/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { twoLevels } from "./a13a-fixtures";
import { ROOM_HEIGHT_MAX_MM } from "../src/spaces/room-body";

const office = {
  roomId: "office", name: "Office", number: "101",
  outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
};

it("keeps the height on the room only when supplied", () => {
  const model = twoLevels();
  model.ok({ type: "add_architecture", levelId: "L1", rooms: [{ ...office, heightMm: 2700 }] });
  expect(model.head.elements.office).toMatchObject({ kind: "room", areaSqM: 12, heightMm: 2700 });
  model.ok({ type: "add_architecture", levelId: "L2", rooms: [{ ...office, roomId: "upper" }] });
  expect(model.head.elements.upper).not.toHaveProperty("heightMm");
});

it.each([-1, 0, NaN, Infinity, ROOM_HEIGHT_MAX_MM + 1])("rejects %s mm without adding either room", (heightMm) => {
  const model = twoLevels();
  const before = model.head;
  model.refused({ type: "add_architecture", levelId: "L1", rooms: [office, { ...office, roomId: "invalid", heightMm }] });
  expect(model.head).toBe(before);
});
