/** @jest-environment node */
import { passK } from "../src/reps";

test("keeps an explicit zero in the plan and counts missing repetitions", () => {
  const report = passK([], () => "example", { first: 0, second: 2 });
  expect(report.requests).toMatchObject([
    { request_id: "first", expected: 0, missing: 0, pass_k: false },
    { request_id: "second", expected: 2, missing: 2, pass_k: false },
  ]);
});

test.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects an invalid planned repetition count of %s", (count) => {
  expect(() => passK([], () => "example", { first: count })).toThrow(/repetition count for first/);
});
