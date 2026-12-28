// SPDX-License-Identifier: Apache-2.0
import type { LayoutReview } from "@permitzip/bim-kernel";
import { summarizeLayouts } from "../src/layout-review";

function row(i: number, delta = 0): LayoutReview {
  return {
    decisionId: "d" + i, spaceId: "s" + i, room: String(i),
    message: "Room " + i, expected: 2, actual: 2 + delta,
    state: delta ? "different" : "matches",
  };
}

it("lists later matching rooms before design and ranks large changes in a large issue", () => {
  const rooms = Array.from({ length: 30 }, (_, i) => row(i));
  expect(summarizeLayouts(rooms).additional_scopes).toContainEqual(expect.objectContaining({ room: "29", expected: 2 }));
  const review = summarizeLayouts([...rooms.map((_, i) => row(i, 1)), row(142, 7)]);
  expect(review.warnings).toHaveLength(12);
  expect(review.warnings[0]?.actual).toBe(9);
  expect(review.warning_count).toBe(31);
});

it("shows a newly lost desk ahead of larger outstanding differences on a direct script", () => {
  const rooms = Array.from({ length: 70 }, (_, i) => row(i, 5));
  const prior = new Map(rooms.map((room) => [room.decisionId, room]));
  prior.set("d142", row(142));
  const review = summarizeLayouts([...rooms, { ...row(142), state: "different", missingUses: ["Desk"] }], prior);
  expect(review.changed_warning_count).toBe(1);
  expect(review.warnings[0]).toMatchObject({ room: "142", changed_in_preview: true, missingUses: ["Desk"] });
  expect(review.additional_scopes).toHaveLength(40);
  expect(review.warning_count).toBe(71);
});
