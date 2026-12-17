import { uniquePlanPicks } from "../src/overlap-picks";

it("keeps the nearest face of each element and resolves exact ties by id", () => {
  const hits = [
    { elementId: "b-wall", distance: 2, face: "near b" },
    { elementId: "a-wall", distance: 3, face: "far a" },
    { elementId: "a-wall", distance: 2, face: "near a" },
    { elementId: "pipe", distance: 1, face: "near pipe" },
  ];
  const order = ["near pipe", "near a", "near b"];
  expect(uniquePlanPicks(hits).map((hit) => hit.face)).toEqual(order);
  expect(uniquePlanPicks([...hits].reverse()).map((hit) => hit.face)).toEqual(order);
});
