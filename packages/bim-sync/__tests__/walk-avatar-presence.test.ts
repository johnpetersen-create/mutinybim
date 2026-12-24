/** @jest-environment node */
import { presenceSchema, type Presence } from "../src";

const walk = { x: 4, y: 0, z: -8, yaw: 1.6, pitch: -0.2, eyeHeight: 1.65 };
const actor = { id: "u1", name: "Avery", kind: "human" as const };

function heard(more: Record<string, unknown>) {
  const read: Presence = presenceSchema.parse({ actor, activity: { kind: "idle", walk: { ...walk, ...more } } });
  return read.activity.kind === "idle" ? read.activity.walk : undefined;
}

it("carries which part type a walker wears, and whether they crouch or fly", () => {
  expect(heard({ avatar: "example.avatar-dragon", stance: "air" })).toEqual({ ...walk, avatar: "example.avatar-dragon", stance: "air" });
  expect(heard({})).toEqual(walk);
});

it.each([
  ["a stance from a newer version", { stance: "swim" }],
  ["an id too long to be one", { avatar: "x".repeat(201) }],
  ["an empty id", { avatar: "" }],
  ["geometry in place of an id", { avatar: { positions: [0, 1, 2] } }],
])("drops %s and keeps the position", (_what, more) => {
  expect(heard(more)).toEqual(walk);
});
