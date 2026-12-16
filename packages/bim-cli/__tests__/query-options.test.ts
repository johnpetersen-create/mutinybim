import { queryOptions, UsageError } from "../src/options";

test("file and remote queries trim filters and ignore trailing commas", () => {
  expect(queryOptions(new Map([["kind", "wall, door,"], ["ids", " a, b "], ["level", "L1"]]))).toEqual({
    kinds: ["wall", "door"], ids: ["a", "b"], level: "L1", limit: 50,
  });
});

test.each(["0", "-1", "1.5", "abc"])("refuses invalid query limit %s", (limit) => {
  expect(() => queryOptions(new Map([["limit", limit]]))).toThrow(UsageError);
});

test.each([[1, 1], [499, 499], [500, 500], [501, 500]])(
  "file and remote queries normalize --limit %i to %i before I/O",
  (requested, expected) => {
    expect(queryOptions(new Map([["limit", String(requested)]])).limit).toBe(expected);
  },
);
